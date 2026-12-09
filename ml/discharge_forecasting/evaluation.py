"""Pair persisted discharge forecasts with observations and calculate performance."""

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

from ml.discharge_forecasting.metrics import (
    METRIC_DEFINITION_VERSION,
    MINIMUM_EVALUATION_PAIRS,
    evaluate_pairs,
)


def _metric_value(result: dict[str, Any], name: str) -> float | None:
    value = result[name].get("value")
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else None


def evaluate_payload(payload: dict[str, Any]) -> dict[str, Any]:
    pairs = payload.get("pairs")
    if not isinstance(pairs, list):
        raise ValueError("pairs must be a JSON list.")

    observed: list[float] = []
    predicted: list[float] = []
    by_station: dict[str, list[tuple[float, float]]] = defaultdict(list)
    total_pairs = 0
    excluded = 0
    exclusion_counts: dict[str, int] = defaultdict(int)

    for pair in pairs:
        if not isinstance(pair, dict):
            excluded += 1
            exclusion_counts["MALFORMED_PAIR"] += 1
            continue
        total_pairs += 1
        station_id = pair.get("station_id")
        target_date = pair.get("target_date")
        actual = pair.get("observed_discharge")
        forecast = pair.get("predicted_discharge")
        if not isinstance(station_id, str) or not isinstance(target_date, str):
            excluded += 1
            exclusion_counts["MISSING_STATION_OR_DATE"] += 1
            continue
        if actual is None or forecast is None:
            excluded += 1
            exclusion_counts["MISSING_VALUE"] += 1
            continue
        if not isinstance(actual, (int, float)) or not isinstance(forecast, (int, float)):
            excluded += 1
            exclusion_counts["NON_NUMERIC_VALUE"] += 1
            continue
        actual_value = float(actual)
        forecast_value = float(forecast)
        if not math.isfinite(actual_value) or not math.isfinite(forecast_value):
            excluded += 1
            exclusion_counts["NON_FINITE_VALUE"] += 1
            continue
        if actual_value < 0 or forecast_value < 0:
            excluded += 1
            exclusion_counts["NEGATIVE_DISCHARGE"] += 1
            continue
        observed.append(actual_value)
        predicted.append(forecast_value)
        by_station[station_id].append((actual_value, forecast_value))

    all_metrics = evaluate_pairs(observed, predicted)
    station_metrics: list[dict[str, Any]] = []
    configured_stations = payload.get("station_ids")
    station_ids = (
        [station_id for station_id in configured_stations if isinstance(station_id, str)]
        if isinstance(configured_stations, list)
        else []
    )
    for station_id in sorted(set(station_ids) | set(by_station)):
        station_pairs = by_station.get(station_id, [])
        station_observed = [pair[0] for pair in station_pairs]
        station_predicted = [pair[1] for pair in station_pairs]
        result = evaluate_pairs(station_observed, station_predicted)
        station_metrics.append({
            "station_id": station_id,
            "valid_sample_count": int(result["valid_pair_count"]),
            "status": result["evaluation_status"],
            "reason": result["evaluation_reason"],
            **{
                name: _metric_value(result, name)
                for name in (
                    "kge_prime", "pearson_r", "bias_ratio",
                    "variability_ratio", "nse", "jsd", "jdkge", "mae", "rmse",
                )
            },
        })

    return {
        "metric_definition_version": METRIC_DEFINITION_VERSION,
        "minimum_pair_count": MINIMUM_EVALUATION_PAIRS,
        "total_forecast_pairs": total_pairs,
        "valid_sample_count": int(all_metrics["valid_pair_count"]),
        "excluded_pair_count": excluded,
        "exclusion_counts": dict(sorted(exclusion_counts.items())),
        "overall_status": all_metrics["evaluation_status"],
        "overall_reason": all_metrics["evaluation_reason"],
        "overall": {
            name: _metric_value(all_metrics, name)
            for name in (
                "kge_prime", "pearson_r", "bias_ratio",
                "variability_ratio", "nse", "jsd", "jdkge", "mae", "rmse",
            )
        },
        "station_count": len(station_ids) if station_ids else len(set(by_station)),
        "stations": station_metrics,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    result = evaluate_payload(payload)
    Path(args.output).write_text(json.dumps(result, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
