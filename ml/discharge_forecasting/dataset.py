"""Source validation and exact-calendar T+1 dataset construction."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .features import (
    MEASUREMENT_FEATURES,
    NUMERIC_FEATURES,
    RAW_REQUIRED_COLUMNS,
    engineer_daily_features,
)


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = ROOT / "data" / "raw" / "godavari_dataset_fyp.xlsx"
STATION_METADATA_PATH = ROOT / "src" / "data" / "station-metadata.json"


def load_expected_station_ids(path: Path = STATION_METADATA_PATH) -> tuple[str, ...]:
    if not path.is_file():
        raise FileNotFoundError(f"Existing station metadata not found: {path}")
    records = json.loads(path.read_text(encoding="utf-8"))
    station_ids = tuple(str(record["station_id"]) for record in records)
    if not station_ids or len(set(station_ids)) != len(station_ids):
        raise ValueError("Existing station metadata must contain unique station IDs.")
    return station_ids


def read_observations(source_path: Path) -> pd.DataFrame:
    if not source_path.is_file():
        raise FileNotFoundError(f"Observation source not found: {source_path}")
    suffix = source_path.suffix.lower()
    if suffix == ".xlsx":
        frame = pd.read_excel(source_path)
    elif suffix == ".csv":
        frame = pd.read_csv(source_path)
    else:
        raise ValueError("Observation source must be an .xlsx or .csv file.")
    return validate_observations(frame)


def validate_observations(
    source: pd.DataFrame,
    expected_station_ids: tuple[str, ...] | None = None,
) -> pd.DataFrame:
    missing = sorted(set(RAW_REQUIRED_COLUMNS) - set(source.columns))
    if missing:
        raise ValueError(f"Observation source is missing required columns: {missing}")
    if source.empty:
        raise ValueError("Observation source cannot be empty.")

    frame = source.copy()
    frame["date"] = pd.to_datetime(frame["date"], errors="coerce")
    if frame["date"].isna().any():
        raise ValueError("Observation source contains invalid dates.")
    if (frame["date"] != frame["date"].dt.normalize()).any():
        raise ValueError("Observation dates must not include a time component.")
    if frame["station_id"].isna().any():
        raise ValueError("Observation source contains a missing station_id.")
    frame["station_id"] = frame["station_id"].astype(str).str.strip()
    if (frame["station_id"] == "").any():
        raise ValueError("Observation source contains a blank station_id.")
    if frame.duplicated(["station_id", "date"]).any():
        raise ValueError("Observation source contains duplicate station/date rows.")

    station_ids = set(frame["station_id"])
    if expected_station_ids is not None:
        expected = set(expected_station_ids)
        if station_ids != expected:
            raise ValueError(
                "Observation station IDs do not match existing station metadata; "
                f"missing={sorted(expected - station_ids)}, "
                f"unexpected={sorted(station_ids - expected)}"
            )

    if "station_name" not in frame.columns:
        frame["station_name"] = frame["station_id"]
    else:
        frame["station_name"] = frame["station_name"].astype("string").str.strip()
        missing_names = frame["station_name"].isna() | (frame["station_name"] == "")
        frame.loc[missing_names, "station_name"] = frame.loc[missing_names, "station_id"]

    for column in MEASUREMENT_FEATURES:
        values = pd.to_numeric(frame[column], errors="coerce").astype(float)
        frame[column] = values.where(np.isfinite(values), np.nan)
    frame["discharge"] = frame["discharge"].where(frame["discharge"] >= 0, np.nan)
    return frame.sort_values(["station_id", "date"], kind="stable").reset_index(drop=True)


def _date_gap_report(frame: pd.DataFrame) -> list[dict[str, Any]]:
    gaps: list[dict[str, Any]] = []
    for station_id, group in frame.groupby("station_id", sort=True):
        dates = pd.DatetimeIndex(group["date"])
        expected = pd.date_range(dates.min(), dates.max(), freq="D")
        observed_dates = set(dates)
        missing_dates = [date for date in expected if date not in observed_dates]
        if missing_dates:
            gaps.append(
                {
                    "station_id": str(station_id),
                    "missing_date_count": len(missing_dates),
                    "missing_dates": [date.date().isoformat() for date in missing_dates],
                }
            )
    return gaps


def build_supervised_dataset(
    source: pd.DataFrame,
    expected_station_ids: tuple[str, ...] | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    observations = validate_observations(source, expected_station_ids)
    station_names = (
        observations.groupby("station_id", sort=True)["station_name"].first().to_dict()
    )
    usable_groups: list[pd.DataFrame] = []
    total_observation_count = int(len(observations))
    rows_without_next_day_target = 0
    rows_with_incomplete_features = 0
    rows_with_usable_target = 0

    for station_id, group in observations.groupby("station_id", sort=True):
        features = engineer_daily_features(group)
        actual_dates = pd.DatetimeIndex(group["date"])
        next_dates = actual_dates + pd.Timedelta(days=1)
        target_present = next_dates.isin(actual_dates)
        target_values = features["discharge"].reindex(next_dates).to_numpy(dtype=float)
        target_valid = target_present & np.isfinite(target_values) & (target_values >= 0)

        source_features = features.reindex(actual_dates)
        numeric_values = source_features.loc[:, NUMERIC_FEATURES].to_numpy(dtype=float)
        complete_features = np.isfinite(numeric_values).all(axis=1)
        rows_without_next_day_target += int((~target_valid).sum())
        rows_with_usable_target += int(target_valid.sum())
        rows_with_incomplete_features += int((target_valid & ~complete_features).sum())
        keep = target_valid & complete_features
        if not keep.any():
            continue

        selected = source_features.loc[keep].copy()
        selected.insert(0, "station_name", str(station_names[station_id]))
        selected.insert(1, "feature_date", selected.index)
        selected.insert(
            2,
            "target_date",
            selected.index + pd.Timedelta(days=1),
        )
        selected["target_discharge"] = target_values[keep]
        usable_groups.append(
            selected.loc[
                :,
                (
                    "station_id",
                    "station_name",
                    "feature_date",
                    "target_date",
                    *NUMERIC_FEATURES,
                    "target_discharge",
                ),
            ]
        )

    if not usable_groups:
        raise ValueError("No complete feature rows with exact next-day targets were found.")
    dataset = pd.concat(usable_groups, ignore_index=True)
    dataset["feature_date"] = pd.to_datetime(dataset["feature_date"])
    dataset["target_date"] = pd.to_datetime(dataset["target_date"])
    if not (
        dataset["target_date"] - dataset["feature_date"] == pd.Timedelta(days=1)
    ).all():
        raise AssertionError("Dataset contains a target other than the exact next calendar day.")
    if dataset.duplicated(["station_id", "feature_date"]).any():
        raise AssertionError("Dataset contains duplicate station/feature-date rows.")

    audit = {
        "observation_rows": total_observation_count,
        "usable_rows": int(len(dataset)),
        "station_count": int(observations["station_id"].nunique()),
        "station_ids": sorted(observations["station_id"].unique().tolist()),
        "observation_date_range": [
            observations["date"].min().date().isoformat(),
            observations["date"].max().date().isoformat(),
        ],
        "rows_without_valid_next_day_target": rows_without_next_day_target,
        "rows_with_valid_target": rows_with_usable_target,
        "rows_with_incomplete_features_and_valid_target": rows_with_incomplete_features,
        "date_gaps": _date_gap_report(observations),
        "non_finite_measurement_counts": {
            column: int(observations[column].isna().sum())
            for column in MEASUREMENT_FEATURES
        },
        "negative_discharge_rows": int(
            pd.to_numeric(source["discharge"], errors="coerce").lt(0).sum()
        ),
    }
    return dataset.reset_index(drop=True), audit


def build_dataset_from_path(
    source_path: Path = DEFAULT_SOURCE,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    expected_station_ids = load_expected_station_ids()
    observations = read_observations(source_path)
    return build_supervised_dataset(observations, expected_station_ids)
