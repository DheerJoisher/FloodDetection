"""Evaluate saved discharge artifacts without fitting or refitting anything."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np

from .dataset import DEFAULT_SOURCE, build_dataset_from_path
from .features import FEATURE_COLUMNS
from .predict import load_artifacts
from .train import (
    DEFAULT_ARTIFACT_DIR,
    DEFAULT_OUTPUT_DIR,
    TARGET_COLUMN,
    _evaluate_predictions,
    _json_write,
    chronological_split,
)


def evaluate_saved_model(
    split_name: str = "validation",
    source_path: Path = DEFAULT_SOURCE,
    artifact_dir: Path = DEFAULT_ARTIFACT_DIR,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
) -> dict[str, Any]:
    if split_name not in {"validation", "test"}:
        raise ValueError("Split must be 'validation' or 'test'.")
    artifacts = load_artifacts(artifact_dir)
    source_hash = hashlib.sha256(source_path.read_bytes()).hexdigest()
    if source_hash != artifacts.metadata.get("training_source_sha256"):
        raise ValueError("Source workbook differs from the saved model's training source.")

    evaluation_path = output_dir / "evaluation.json"
    manifest_path = output_dir / "training_manifest.json"
    if not evaluation_path.is_file() or not manifest_path.is_file():
        raise FileNotFoundError("Saved evaluation or training manifest is missing.")
    saved_evaluation = json.loads(evaluation_path.read_text(encoding="utf-8"))
    saved_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    dataset, _ = build_dataset_from_path(source_path)
    splits, regenerated_manifest = chronological_split(dataset)
    if saved_manifest != regenerated_manifest:
        raise ValueError("Dataset split changed since the model was trained.")

    if split_name == "test":
        test_metrics = saved_evaluation.get("test_metrics")
        if not isinstance(test_metrics, dict) or not test_metrics:
            raise ValueError("A one-time test evaluation is not present in the saved report.")
        return {
            "evaluation": "cached one-time test result; no test prediction was rerun",
            "split": "test",
            "model_version": artifacts.metadata["model_version"],
            "metrics": test_metrics,
            "source_sha256": source_hash,
        }

    split = splits["validation"]
    feature_columns = artifacts.metadata.get("feature_columns")
    if (
        not isinstance(feature_columns, list)
        or not feature_columns
        or not set(feature_columns).issubset(FEATURE_COLUMNS)
    ):
        raise ValueError("Saved model feature contract is invalid.")
    matrix = artifacts.preprocessor.transform(split.loc[:, feature_columns]).astype(np.float32)
    predictions = np.asarray(artifacts.model.predict(matrix), dtype=float).reshape(-1)
    if predictions.shape != (len(split),) or not np.isfinite(predictions).all():
        raise ValueError("Saved model returned invalid validation predictions.")
    metrics = _evaluate_predictions(split, predictions)
    result = {
        "evaluation": "saved-model validation evaluation; no fitting or test-set access",
        "split": "validation",
        "model_version": artifacts.metadata["model_version"],
        "rows": int(len(split)),
        "feature_date_range": [
            split["feature_date"].min().date().isoformat(),
            split["feature_date"].max().date().isoformat(),
        ],
        "target_date_range": [
            split["target_date"].min().date().isoformat(),
            split["target_date"].max().date().isoformat(),
        ],
        "metrics": metrics,
        "source_sha256": source_hash,
        "target_column": TARGET_COLUMN,
    }
    _json_write(output_dir / "validation_evaluation.json", result)
    return result


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split", choices=("validation", "test"), default="validation")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--artifact-dir", type=Path, default=DEFAULT_ARTIFACT_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    result = evaluate_saved_model(
        split_name=args.split,
        source_path=args.source,
        artifact_dir=args.artifact_dir,
        output_dir=args.output_dir,
    )
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
