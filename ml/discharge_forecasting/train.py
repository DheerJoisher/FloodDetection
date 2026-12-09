"""Train, validation-select, and once evaluate the independent T+1 model."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer, TransformedTargetRegressor
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from .dataset import DEFAULT_SOURCE, ROOT, build_dataset_from_path
from .features import CATEGORICAL_FEATURES, NUMERIC_FEATURES
from .metrics import METRIC_DEFINITION_VERSION, calculate_metrics


DEFAULT_ARTIFACT_DIR = ROOT / "ml" / "models" / "discharge_forecasting"
DEFAULT_OUTPUT_DIR = ROOT / "ml" / "outputs" / "discharge_forecasting"
SEED = 42
TRAIN_FRACTION = 0.70
VALIDATION_FRACTION = 0.15
TARGET_COLUMN = "target_discharge"
MODEL_VERSION = "discharge-forecast-v1"


def chronological_split(
    dataset: pd.DataFrame,
) -> tuple[dict[str, pd.DataFrame], dict[str, Any]]:
    dates = np.array(sorted(dataset["feature_date"].unique()))
    if len(dates) < 3:
        raise ValueError("Not enough unique feature dates for chronological splitting.")

    train_end = int(len(dates) * TRAIN_FRACTION)
    validation_end = int(len(dates) * (TRAIN_FRACTION + VALIDATION_FRACTION))
    if train_end == 0 or validation_end <= train_end or validation_end >= len(dates):
        raise ValueError("Chronological split produced an empty partition.")

    boundaries = {
        "train": (dates[0], dates[train_end - 1]),
        "validation": (dates[train_end], dates[validation_end - 1]),
        "test": (dates[validation_end], dates[-1]),
    }
    splits = {
        name: dataset.loc[dataset["feature_date"].between(start, end)].copy().reset_index(drop=True)
        for name, (start, end) in boundaries.items()
    }
    manifest: dict[str, Any] = {
        "method": "ordered unique feature dates; all station rows on each date stay together",
        "fractions": {
            "train": TRAIN_FRACTION,
            "validation": VALIDATION_FRACTION,
            "test": 1 - TRAIN_FRACTION - VALIDATION_FRACTION,
        },
        "date_count": int(len(dates)),
        "splits": {},
    }
    for name, split in splits.items():
        if split.empty:
            raise ValueError(f"The {name} split is empty.")
        expected_dates = {
            "train": dates[:train_end],
            "validation": dates[train_end:validation_end],
            "test": dates[validation_end:],
        }[name]
        if split["feature_date"].nunique() != len(expected_dates):
            raise AssertionError(f"Station/date boundary inconsistency in {name} split.")
        manifest["splits"][name] = {
            "feature_date_start": split["feature_date"].min().date().isoformat(),
            "feature_date_end": split["feature_date"].max().date().isoformat(),
            "target_date_start": split["target_date"].min().date().isoformat(),
            "target_date_end": split["target_date"].max().date().isoformat(),
            "rows": int(len(split)),
            "unique_dates": int(split["feature_date"].nunique()),
            "rows_per_station": {
                str(station_id): int(count)
                for station_id, count in split["station_id"].value_counts().sort_index().items()
            },
        }

    if not (
        splits["train"]["feature_date"].max()
        < splits["validation"]["feature_date"].min()
        <= splits["validation"]["feature_date"].max()
        < splits["test"]["feature_date"].min()
    ):
        raise AssertionError("Chronological split boundaries overlap or are out of order.")
    return splits, manifest


def select_train_features(
    train: pd.DataFrame,
) -> tuple[tuple[str, ...], tuple[str, ...]]:
    active_numeric = tuple(
        column
        for column in NUMERIC_FEATURES
        if train[column].nunique(dropna=False) > 1
    )
    if not active_numeric:
        raise ValueError("Training data has no non-constant numeric features.")
    return active_numeric, CATEGORICAL_FEATURES


def make_preprocessor(
    numeric_features: tuple[str, ...],
    categorical_features: tuple[str, ...],
) -> ColumnTransformer:
    return ColumnTransformer(
        transformers=[
            ("numeric", StandardScaler(), list(numeric_features)),
            (
                "station",
                OneHotEncoder(
                    handle_unknown="ignore",
                    sparse_output=False,
                    dtype=np.float32,
                ),
                list(categorical_features),
            ),
        ],
        remainder="drop",
        sparse_threshold=0.0,
        verbose_feature_names_out=False,
    )


def make_candidates() -> dict[str, Any]:
    raw_histogram = HistGradientBoostingRegressor(
        learning_rate=0.05,
        max_iter=180,
        max_leaf_nodes=15,
        min_samples_leaf=35,
        l2_regularization=1.0,
        early_stopping=False,
        random_state=SEED,
    )
    log_histogram = HistGradientBoostingRegressor(
        learning_rate=0.05,
        max_iter=180,
        max_leaf_nodes=15,
        min_samples_leaf=35,
        l2_regularization=1.0,
        early_stopping=False,
        random_state=SEED,
    )
    return {
        "ridge_raw": Ridge(alpha=10.0),
        "hist_gradient_boosting_raw": raw_histogram,
        "hist_gradient_boosting_log1p": TransformedTargetRegressor(
            regressor=log_histogram,
            func=np.log1p,
            inverse_func=np.expm1,
            check_inverse=True,
        ),
    }


def _finite_json(value: Any, path: str = "result") -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            _finite_json(child, f"{path}.{key}")
    elif isinstance(value, (list, tuple)):
        for index, child in enumerate(value):
            _finite_json(child, f"{path}[{index}]")
    elif isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, bool):
        if not math.isfinite(float(value)):
            raise ValueError(f"Non-finite value in {path}: {value}")


def _metrics_by_station(
    split: pd.DataFrame,
    predictions: np.ndarray,
) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for station_id, indices in split.groupby("station_id", sort=True).groups.items():
        row_indices = np.asarray(list(indices), dtype=int)
        results[str(station_id)] = calculate_metrics(
            split.loc[row_indices, TARGET_COLUMN].to_numpy(dtype=float),
            predictions[row_indices],
        )
    return results


def _evaluate_predictions(
    split: pd.DataFrame,
    predictions: np.ndarray,
) -> dict[str, Any]:
    return {
        "overall": calculate_metrics(
            split[TARGET_COLUMN].to_numpy(dtype=float),
            predictions,
        ),
        "per_station": _metrics_by_station(split, predictions),
    }


def _train_feature_diagnostics(
    train: pd.DataFrame,
    numeric_features: tuple[str, ...],
) -> dict[str, Any]:
    target = train[TARGET_COLUMN].to_numpy(dtype=float)
    correlations: dict[str, float | None] = {}
    distributions: dict[str, dict[str, float | int]] = {}
    for column in numeric_features:
        values = train[column].to_numpy(dtype=float)
        correlation = float(np.corrcoef(values, target)[0, 1])
        correlations[column] = correlation if math.isfinite(correlation) else None
        series = train[column].astype(float)
        quantiles = series.quantile([0.01, 0.5, 0.99])
        distributions[column] = {
            "count": int(series.count()),
            "mean": float(series.mean()),
            "standard_deviation": float(series.std(ddof=0)),
            "minimum": float(series.min()),
            "p01": float(quantiles.loc[0.01]),
            "median": float(quantiles.loc[0.5]),
            "p99": float(quantiles.loc[0.99]),
            "maximum": float(series.max()),
        }
    absolute_correlations = train.loc[:, list(numeric_features)].corr().abs()
    correlated_pairs: list[dict[str, Any]] = []
    for left_index, left in enumerate(numeric_features):
        for right in numeric_features[left_index + 1 :]:
            value = float(absolute_correlations.loc[left, right])
            if math.isfinite(value):
                correlated_pairs.append(
                    {"feature_a": left, "feature_b": right, "absolute_pearson_r": value}
                )
    correlated_pairs.sort(
        key=lambda item: (-item["absolute_pearson_r"], item["feature_a"], item["feature_b"])
    )
    return {
        "analysis_scope": "training partition only; descriptive, not causal",
        "correlation_method": "Pearson correlation",
        "numeric_feature_target_correlations": correlations,
        "numeric_feature_distributions": distributions,
        "top_numeric_feature_correlations": correlated_pairs[:10],
        "dropped_constant_numeric_features": [
            column for column in NUMERIC_FEATURES if column not in numeric_features
        ],
        "highest_absolute_correlations": [
            {"feature": name, "pearson_r": value}
            for name, value in sorted(
                correlations.items(),
                key=lambda item: (
                    item[1] is None,
                    -(abs(item[1]) if item[1] is not None else 0),
                    item[0],
                ),
            )[:10]
        ],
    }


def _json_write(path: Path, value: Any) -> None:
    _finite_json(value)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, indent=2, allow_nan=False, sort_keys=True),
        encoding="utf-8",
    )


def _markdown_report(evaluation: dict[str, Any]) -> str:
    selected = evaluation["selected_model"]
    lines = [
        "# Continuous discharge forecast evaluation",
        "",
        "This model forecasts continuous discharge at T+1. It is separate from the",
        "LOW/MODERATE/HIGH station-risk classifier. Discharge units were not",
        "specified by the source workbook or project metadata and remain unknown.",
        "",
        f"- Selected candidate: `{selected}` (validation MAE only)",
        "- Candidate scope: fitted regressors; persistence is reported as a benchmark",
        f"- Validation feature dates: {evaluation['splits']['validation']['feature_date_start']} to "
        f"{evaluation['splits']['validation']['feature_date_end']}",
        f"- Test feature dates: {evaluation['splits']['test']['feature_date_start']} to "
        f"{evaluation['splits']['test']['feature_date_end']}",
        f"- Test target dates: {evaluation['splits']['test']['target_date_start']} to "
        f"{evaluation['splits']['test']['target_date_end']}",
        "",
        "## Test metrics",
        "",
        "| Model | MAE | RMSE | KGE' | NSE | JSD | JDKGE |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for model_name, result in evaluation["test_metrics"].items():
        metrics = result["overall"]
        row = [model_name]
        for metric in ("mae", "rmse", "kge_prime", "nse", "jsd", "jdkge"):
            value = metrics[metric]["value"]
            row.append("unavailable" if value is None else f"{value:.6g}")
        lines.append("| " + " | ".join(row) + " |")
    lines.extend(
        [
            "",
            "MAE is the validation-only model-selection metric. Test results are",
            "reported for comparison and were not used to select or tune the model.",
            "The supplied discharge unit is unknown, so MAE and RMSE retain the",
            "source's unlabeled numeric scale.",
            "",
            "## Metric availability",
            "",
            "Every metric includes an availability status and reason. Pairwise",
            "non-finite observations are excluded and counted. KGE' uses Pearson",
            "correlation, mean bias ratio, and population-CV variability ratio;",
            "JDKGE adds the reported log-flow Jensen-Shannon divergence.",
            "",
        ]
    )
    return "\n".join(lines)


def train(
    source_path: Path = DEFAULT_SOURCE,
    artifact_dir: Path = DEFAULT_ARTIFACT_DIR,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
) -> dict[str, Any]:
    dataset, source_audit = build_dataset_from_path(source_path)
    splits, split_manifest = chronological_split(dataset)
    train_split = splits["train"]
    validation_split = splits["validation"]
    test_split = splits["test"]

    numeric_features, categorical_features = select_train_features(train_split)
    feature_columns = (*numeric_features, *categorical_features)
    preprocessor = make_preprocessor(numeric_features, categorical_features)
    train_matrix = preprocessor.fit_transform(train_split.loc[:, feature_columns]).astype(
        np.float32
    )
    validation_matrix = preprocessor.transform(
        validation_split.loc[:, feature_columns]
    ).astype(np.float32)
    test_matrix = preprocessor.transform(test_split.loc[:, feature_columns]).astype(
        np.float32
    )
    y_train = train_split[TARGET_COLUMN].to_numpy(dtype=float)
    y_validation = validation_split[TARGET_COLUMN].to_numpy(dtype=float)

    candidates = make_candidates()
    fitted_models: dict[str, Any] = {}
    validation_predictions: dict[str, np.ndarray] = {}
    candidate_validation: dict[str, Any] = {}
    for name, candidate in candidates.items():
        candidate.fit(train_matrix, y_train)
        predictions = np.asarray(candidate.predict(validation_matrix), dtype=float).reshape(-1)
        if predictions.shape != y_validation.shape or not np.isfinite(predictions).all():
            raise ValueError(f"Candidate {name} returned invalid validation predictions.")
        fitted_models[name] = candidate
        validation_predictions[name] = predictions
        candidate_validation[name] = _evaluate_predictions(validation_split, predictions)

    validation_baseline_predictions = validation_split["discharge"].to_numpy(dtype=float)
    validation_baseline = _evaluate_predictions(
        validation_split,
        validation_baseline_predictions,
    )
    selected_model = min(
        candidates,
        key=lambda name: (
            candidate_validation[name]["overall"]["mae"]["value"],
            candidate_validation[name]["overall"]["rmse"]["value"],
            name,
        ),
    )
    model = fitted_models[selected_model]

    test_predictions: dict[str, np.ndarray] = {
        name: np.asarray(candidate.predict(test_matrix), dtype=float).reshape(-1)
        for name, candidate in fitted_models.items()
    }
    test_predictions["persistence"] = test_split["discharge"].to_numpy(dtype=float)
    for name, predictions in test_predictions.items():
        if predictions.shape != (len(test_split),) or not np.isfinite(predictions).all():
            raise ValueError(f"Candidate {name} returned invalid test predictions.")

    test_metrics = {
        name: _evaluate_predictions(test_split, predictions)
        for name, predictions in test_predictions.items()
    }
    validation_metrics = {
        **candidate_validation,
        "persistence": validation_baseline,
    }

    source_hash = hashlib.sha256(source_path.read_bytes()).hexdigest()
    metadata = {
        "model_version": MODEL_VERSION,
        "model_kind": "continuous_discharge_regression",
        "model_file": "model.joblib",
        "preprocessor_file": "preprocessor.joblib",
        "selected_candidate": selected_model,
        "selection_metric": "validation overall MAE, then validation RMSE, then candidate name",
        "selection_basis": "training and validation partitions only; test partition excluded",
        "selection_scope": "fitted regression candidates; persistence is a benchmark, not a selection candidate",
        "target": "same station discharge at feature_date + 1 calendar day",
        "target_transform": "log1p/expm1" if selected_model.endswith("log1p") else "none",
        "discharge_unit_status": "UNKNOWN",
        "feature_columns": list(feature_columns),
        "numeric_feature_columns": list(numeric_features),
        "categorical_feature_columns": list(categorical_features),
        "supported_station_ids": sorted(dataset["station_id"].unique().tolist()),
        "transformed_feature_count": int(train_matrix.shape[1]),
        "random_seed": SEED,
        "training_sample_count": int(len(train_split)),
        "training_source_sha256": source_hash,
        "metric_definition_version": METRIC_DEFINITION_VERSION,
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
        "artifact_scope": "dedicated discharge forecasting only; classifier artifacts are untouched",
    }
    artifact_dir.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, artifact_dir / metadata["model_file"], compress=3)
    joblib.dump(preprocessor, artifact_dir / metadata["preprocessor_file"], compress=3)
    _json_write(artifact_dir / "model_metadata.json", metadata)

    evaluation: dict[str, Any] = {
        "model_version": MODEL_VERSION,
        "selected_model": selected_model,
        "selection_metric": metadata["selection_metric"],
        "selection_scope": metadata["selection_scope"],
        "target_definition": metadata["target"],
        "discharge_unit_status": metadata["discharge_unit_status"],
        "metric_definition_version": METRIC_DEFINITION_VERSION,
        "source_sha256": source_hash,
        "source_audit": source_audit,
        "splits": split_manifest["splits"],
        "candidate_validation_metrics": validation_metrics,
        "test_metrics": test_metrics,
        "test_evaluation_policy": (
            "All fixed candidates and persistence were evaluated once after validation-only selection; "
            "test metrics did not affect candidate or hyperparameter selection."
        ),
        "training_feature_diagnostics": _train_feature_diagnostics(
            train_split,
            numeric_features,
        ),
        "metric_definitions": {
            "mae": "mean(abs(predicted - observed))",
            "rmse": "sqrt(mean((predicted - observed)^2))",
            "pearson_r": "Pearson correlation coefficient",
            "bias_ratio": "mean(predicted) / mean(observed)",
            "variability_ratio": "CV(predicted) / CV(observed), population standard deviations",
            "kge_prime": "1 - sqrt((r-1)^2 + (beta-1)^2 + (gamma-1)^2)",
            "nse": "1 - sum((predicted-observed)^2) / sum((observed-mean(observed))^2)",
            "jsd": (
                "Base-2 Jensen-Shannon divergence of log-flow histograms; zero replacement, "
                "Freedman-Diaconis width, bounded 25-100 bins, and epsilon smoothing are "
                "recorded per result."
            ),
            "jdkge": "1 - sqrt((r-1)^2 + (beta-1)^2 + (gamma-1)^2 + JSD^2)",
        },
    }
    _json_write(output_dir / "evaluation.json", evaluation)
    _json_write(output_dir / "training_manifest.json", split_manifest)
    (output_dir / "evaluation.md").parent.mkdir(parents=True, exist_ok=True)
    (output_dir / "evaluation.md").write_text(_markdown_report(evaluation), encoding="utf-8")
    return evaluation


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--artifact-dir", type=Path, default=DEFAULT_ARTIFACT_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    result = train(args.source, args.artifact_dir, args.output_dir)
    print(
        json.dumps(
            {
                "model_version": result["model_version"],
                "selected_model": result["selected_model"],
                "test_rows": result["splits"]["test"]["rows"],
                "artifact_dir": str(args.artifact_dir),
                "output_dir": str(args.output_dir),
            },
            indent=2,
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
