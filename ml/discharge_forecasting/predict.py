"""Inference for saved continuous-discharge forecasting artifacts."""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd

from .dataset import ROOT, validate_observations
from .features import (
    CATEGORICAL_FEATURES,
    FEATURE_COLUMNS,
    MEASUREMENT_FEATURES,
    NUMERIC_FEATURES,
    engineer_daily_features,
)


DEFAULT_ARTIFACT_DIR = ROOT / "ml" / "models" / "discharge_forecasting"
MINIMUM_HISTORY_DAYS = 7
PREDICTED_STATUS = "PREDICTED"


@dataclass(frozen=True)
class PredictionArtifacts:
    model: Any
    preprocessor: Any
    metadata: dict[str, Any]

    @property
    def supported_station_ids(self) -> tuple[str, ...]:
        values = self.metadata.get("supported_station_ids")
        if not isinstance(values, list) or not values:
            raise ValueError("Saved model metadata has no supported station IDs.")
        return tuple(str(value) for value in values)


def load_artifacts(artifact_dir: Path = DEFAULT_ARTIFACT_DIR) -> PredictionArtifacts:
    metadata_path = artifact_dir / "model_metadata.json"
    if not metadata_path.is_file():
        raise FileNotFoundError(f"Discharge model metadata not found: {metadata_path}")
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    if not isinstance(metadata, dict):
        raise ValueError("Saved model metadata must be a JSON object.")
    model_file = metadata.get("model_file")
    preprocessor_file = metadata.get("preprocessor_file")
    if not isinstance(model_file, str) or Path(model_file).name != model_file:
        raise ValueError("Saved model metadata contains an invalid model filename.")
    if not isinstance(preprocessor_file, str) or Path(preprocessor_file).name != preprocessor_file:
        raise ValueError("Saved model metadata contains an invalid preprocessor filename.")
    feature_columns = metadata.get("feature_columns")
    if not isinstance(feature_columns, list) or not feature_columns:
        raise ValueError("Saved model metadata has no feature contract.")
    numeric_features = metadata.get("numeric_feature_columns")
    categorical_features = metadata.get("categorical_feature_columns")
    supported_station_ids = metadata.get("supported_station_ids")
    if (
        not isinstance(numeric_features, list)
        or not numeric_features
        or not all(isinstance(value, str) for value in feature_columns)
        or not all(isinstance(value, str) for value in numeric_features)
        or not set(numeric_features).issubset(NUMERIC_FEATURES)
        or categorical_features != list(CATEGORICAL_FEATURES)
        or feature_columns != [*numeric_features, *categorical_features]
        or not isinstance(supported_station_ids, list)
        or not supported_station_ids
        or any(not isinstance(value, str) or not value for value in supported_station_ids)
        or len(set(supported_station_ids)) != len(supported_station_ids)
        or not isinstance(metadata.get("model_version"), str)
        or not metadata["model_version"]
    ):
        raise ValueError("Saved model metadata has an invalid feature or station contract.")
    if not set(feature_columns).issubset(FEATURE_COLUMNS):
        raise ValueError("Saved model metadata requests features outside the forecasting contract.")
    if metadata.get("discharge_unit_status") != "UNKNOWN":
        raise ValueError("Saved model metadata has an unsupported discharge-unit status.")
    model_path = artifact_dir / model_file
    preprocessor_path = artifact_dir / preprocessor_file
    if not model_path.is_file() or not preprocessor_path.is_file():
        raise FileNotFoundError("Discharge model or preprocessor artifact is missing.")
    model = joblib.load(model_path)
    preprocessor = joblib.load(preprocessor_path)
    if (
        hasattr(preprocessor, "feature_names_in_")
        and tuple(preprocessor.feature_names_in_) != tuple(feature_columns)
    ):
        raise ValueError("Saved preprocessor does not match the model feature contract.")
    return PredictionArtifacts(model=model, preprocessor=preprocessor, metadata=metadata)


def _result(
    station_id: str,
    station_name: str | None,
    feature_date: pd.Timestamp | None,
    artifacts: PredictionArtifacts,
    status: str,
    reason: str | None = None,
    predicted_discharge: float | None = None,
) -> dict[str, Any]:
    target_date = feature_date + pd.Timedelta(days=1) if feature_date is not None else None
    return {
        "station_id": station_id,
        "station_name": station_name,
        "feature_date": feature_date.date().isoformat() if feature_date is not None else None,
        "target_date": target_date.date().isoformat() if target_date is not None else None,
        "predicted_discharge": predicted_discharge,
        "discharge_unit_status": "UNKNOWN",
        "model_version": artifacts.metadata["model_version"],
        "prediction_status": status,
        "status_reason": reason,
    }


def _parse_feature_date(value: str | pd.Timestamp | None) -> pd.Timestamp | None:
    if value is None:
        return None
    parsed = pd.to_datetime(value, errors="coerce")
    if pd.isna(parsed):
        raise ValueError("Requested feature date is invalid.")
    timestamp = pd.Timestamp(parsed)
    if timestamp != timestamp.normalize():
        raise ValueError("Requested feature date must not include a time component.")
    return timestamp


def predict_frame(
    history: pd.DataFrame,
    artifacts: PredictionArtifacts,
    feature_date: str | pd.Timestamp | None = None,
) -> dict[str, Any]:
    source = validate_observations(history)
    requested_date = _parse_feature_date(feature_date)
    supported_station_ids = set(artifacts.supported_station_ids)
    forecasts: list[dict[str, Any]] = []

    for station_id, group in source.groupby("station_id", sort=True):
        station_name = str(group["station_name"].iloc[-1]) if "station_name" in group else None
        latest_date = pd.Timestamp(group["date"].max())
        forecast_date = requested_date or latest_date

        if station_id not in supported_station_ids:
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "UNSUPPORTED_STATION",
                    "Station ID is not supported by the saved model.",
                )
            )
            continue
        if (group["date"] > forecast_date).any():
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INVALID_INPUT",
                    "History includes observations after the requested feature date.",
                )
            )
            continue
        if not (group["date"] == forecast_date).any():
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INVALID_INPUT",
                    "No observation exists for the requested feature date.",
                )
            )
            continue

        required_dates = pd.date_range(
            forecast_date - pd.Timedelta(days=MINIMUM_HISTORY_DAYS - 1),
            forecast_date,
            freq="D",
        )
        observed_dates = set(pd.DatetimeIndex(group["date"]))
        missing_dates = [date for date in required_dates if date not in observed_dates]
        if missing_dates:
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INSUFFICIENT_HISTORY",
                    "A complete seven-day calendar history is required.",
                )
            )
            continue

        required_rows = group.loc[group["date"].isin(required_dates)]
        raw_values = required_rows.loc[:, MEASUREMENT_FEATURES].to_numpy(dtype=float)
        if not np.isfinite(raw_values).all():
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INVALID_INPUT",
                    "The required seven-day history contains missing or non-finite measurements.",
                )
            )
            continue

        engineered = engineer_daily_features(group)
        feature_row = engineered.loc[forecast_date]
        if not np.isfinite(
            feature_row.loc[list(artifacts.metadata["numeric_feature_columns"])].to_numpy(
                dtype=float
            )
        ).all():
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INSUFFICIENT_HISTORY",
                    "Required trailing features could not be calculated from the supplied history.",
                )
            )
            continue

        feature_columns = artifacts.metadata["feature_columns"]
        model_input = pd.DataFrame(
            [feature_row.loc[feature_columns].to_dict()],
            columns=feature_columns,
        )
        transformed = artifacts.preprocessor.transform(model_input)
        prediction = np.asarray(artifacts.model.predict(transformed), dtype=float).reshape(-1)
        if prediction.size != 1 or not math.isfinite(float(prediction[0])):
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INVALID_INPUT",
                    "Saved model returned a non-finite or malformed forecast.",
                )
            )
            continue
        predicted_discharge = float(prediction[0])
        if predicted_discharge < 0:
            forecasts.append(
                _result(
                    str(station_id),
                    station_name,
                    forecast_date,
                    artifacts,
                    "INVALID_INPUT",
                    "Saved model returned a negative discharge; no value was clipped.",
                )
            )
            continue
        forecasts.append(
            _result(
                str(station_id),
                station_name,
                forecast_date,
                artifacts,
                PREDICTED_STATUS,
                predicted_discharge=predicted_discharge,
            )
        )

    return {
        "model_version": artifacts.metadata["model_version"],
        "discharge_unit_status": "UNKNOWN",
        "forecast_count": len(forecasts),
        "predicted_count": sum(
            forecast["prediction_status"] == PREDICTED_STATUS for forecast in forecasts
        ),
        "forecasts": forecasts,
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="CSV file with station observations.")
    parser.add_argument("--feature-date", help="Forecast from this date; defaults to each station's latest date.")
    parser.add_argument("--artifact-dir", type=Path, default=DEFAULT_ARTIFACT_DIR)
    parser.add_argument("--output", type=Path, help="Write JSON output to this path instead of stdout.")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    history = pd.read_csv(args.input, dtype={"station_id": str, "station_name": str})
    artifacts = load_artifacts(args.artifact_dir)
    result = predict_frame(history, artifacts, args.feature_date)
    output = json.dumps(result, indent=2, allow_nan=False)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(output + "\n", encoding="utf-8")
    else:
        print(output)


if __name__ == "__main__":
    main()
