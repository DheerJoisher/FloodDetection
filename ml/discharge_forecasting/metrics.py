"""Explicit hydrological regression metrics for discharge forecasts.

KGE-prime follows the modified Kling-Gupta form used by the LISFLOOD
calibration documentation. JDKGE uses its documented log-flow histogram JSD
variant; it is an evaluation metric here, not a training objective.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np


METRIC_DEFINITION_VERSION = "glofas-aligned-hydrology-v2"
MINIMUM_CORRELATION_PAIRS = 2
MINIMUM_EVALUATION_PAIRS = 30
JSD_BIN_COUNT = 20
JSD_SMOOTHING_EPSILON = 1e-12
DAILY_TIMESTEP_SECONDS = 86400


def _available(value: float, **diagnostics: Any) -> dict[str, Any]:
    if not math.isfinite(value):
        return _unavailable("NON_FINITE_RESULT", **diagnostics)
    return {
        "value": float(value),
        "status": "AVAILABLE",
        "reason": None,
        **diagnostics,
    }


def _unavailable(reason: str, **diagnostics: Any) -> dict[str, Any]:
    return {
        "value": None,
        "status": "UNAVAILABLE",
        "reason": reason,
        **diagnostics,
    }


def _jsd_log1p_histogram(
    observed: np.ndarray,
    predicted: np.ndarray,
) -> dict[str, Any]:
    if observed.size < MINIMUM_CORRELATION_PAIRS:
        return _unavailable("INSUFFICIENT_VALID_PAIRS", bin_count=None, epsilon=None)
    if np.any(observed < 0) or np.any(predicted < 0):
        return _unavailable("NEGATIVE_DISCHARGE_NOT_SUPPORTED", bin_count=None, epsilon=None)
    epsilon = JSD_SMOOTHING_EPSILON
    log_observed = np.log1p(observed)
    log_predicted = np.log1p(predicted)
    lower = float(min(np.min(log_observed), np.min(log_predicted)))
    upper = float(max(np.max(log_observed), np.max(log_predicted)))

    if np.array_equal(log_observed, log_predicted):
        return _available(
            0.0,
            bin_count=JSD_BIN_COUNT,
            epsilon=epsilon,
            log_support=[lower, upper],
            binning="LOG1P_COMMON_20_BINS_NATURAL_LOG",
        )

    span = upper - lower
    if not math.isfinite(span) or span <= 0:
        return _unavailable(
            "DEGENERATE_LOG_FLOW_SUPPORT",
            bin_count=None,
            epsilon=epsilon,
        )
    bin_count = JSD_BIN_COUNT
    edges = np.linspace(lower, upper, bin_count + 1)
    observed_counts = np.histogram(log_observed, bins=edges)[0].astype(float)
    predicted_counts = np.histogram(log_predicted, bins=edges)[0].astype(float)
    observed_probability = observed_counts / observed.size + epsilon
    predicted_probability = predicted_counts / predicted.size + epsilon
    observed_probability /= observed_probability.sum()
    predicted_probability /= predicted_probability.sum()
    midpoint = 0.5 * (observed_probability + predicted_probability)
    divergence = 0.5 * np.sum(
        observed_probability * np.log(observed_probability / midpoint)
    ) + 0.5 * np.sum(
        predicted_probability * np.log(predicted_probability / midpoint)
    )
    if not math.isfinite(float(divergence)):
        return _unavailable(
            "NON_FINITE_JSD",
            bin_count=bin_count,
            epsilon=epsilon,
        )
    return _available(
        float(np.clip(divergence, 0.0, 1.0)),
        bin_count=bin_count,
        epsilon=epsilon,
        log_support=[lower, upper],
        binning="LOG1P_COMMON_20_BINS_NATURAL_LOG",
    )


def calculate_metrics(
    observed_values: Any,
    predicted_values: Any,
    timestep_seconds: float = DAILY_TIMESTEP_SECONDS,
) -> dict[str, Any]:
    observed_raw = np.asarray(observed_values, dtype=float).reshape(-1)
    predicted_raw = np.asarray(predicted_values, dtype=float).reshape(-1)
    if observed_raw.shape != predicted_raw.shape:
        raise ValueError("Observed and predicted arrays must have equal lengths.")

    finite_pairs = np.isfinite(observed_raw) & np.isfinite(predicted_raw)
    finite_observed = observed_raw[finite_pairs]
    finite_predicted = predicted_raw[finite_pairs]
    valid_pairs = (finite_observed >= 0) & (finite_predicted >= 0)
    observed = finite_observed[valid_pairs]
    predicted = finite_predicted[valid_pairs]
    pair_count = int(observed.size)
    pair_diagnostics = {
        "valid_pair_count": pair_count,
        "excluded_non_finite_pair_count": int(observed_raw.size - finite_pairs.sum()),
        "excluded_negative_pair_count": int(finite_pairs.sum() - valid_pairs.sum()),
    }
    if pair_count == 0:
        no_pairs = _unavailable("NO_FINITE_PAIRS")
        return {
            **pair_diagnostics,
            "mae": no_pairs.copy(),
            "rmse": no_pairs.copy(),
            "pearson_r": no_pairs.copy(),
            "bias_ratio": no_pairs.copy(),
            "variability_ratio": no_pairs.copy(),
            "kge_prime": no_pairs.copy(),
            "nse": no_pairs.copy(),
            "jsd": _unavailable("NO_FINITE_PAIRS", bin_count=None, epsilon=None),
            "jdkge": no_pairs.copy(),
        }

    errors = predicted - observed
    mae = _available(float(np.mean(np.abs(errors))))
    rmse = _available(float(np.sqrt(np.mean(np.square(errors)))))

    if pair_count < MINIMUM_CORRELATION_PAIRS:
        pearson_r = _unavailable("INSUFFICIENT_VALID_PAIRS")
    elif np.ptp(observed) == 0:
        pearson_r = _unavailable("CONSTANT_OBSERVED_SERIES")
    elif np.ptp(predicted) == 0:
        pearson_r = _unavailable("CONSTANT_PREDICTED_SERIES")
    else:
        pearson_r = _available(float(np.corrcoef(observed, predicted)[0, 1]))

    mean_observed = float(np.mean(observed))
    mean_predicted = float(np.mean(predicted))
    if mean_observed == 0:
        bias_ratio = _unavailable("ZERO_OBSERVED_MEAN")
    else:
        bias_ratio = _available(mean_predicted / mean_observed)

    if pair_count < MINIMUM_CORRELATION_PAIRS:
        variability_ratio = _unavailable("INSUFFICIENT_VALID_PAIRS")
    elif mean_observed == 0:
        variability_ratio = _unavailable("ZERO_OBSERVED_MEAN")
    elif mean_predicted == 0:
        variability_ratio = _unavailable("ZERO_PREDICTED_MEAN")
    else:
        observed_cv = float(np.std(observed, ddof=0) / mean_observed)
        predicted_cv = float(np.std(predicted, ddof=0) / mean_predicted)
        if observed_cv == 0:
            variability_ratio = _unavailable("ZERO_OBSERVED_VARIANCE")
        else:
            variability_ratio = _available(predicted_cv / observed_cv)

    if pair_count < MINIMUM_CORRELATION_PAIRS:
        nse = _unavailable("INSUFFICIENT_VALID_PAIRS")
    else:
        observed_sum_squares = float(np.sum(np.square(observed - mean_observed)))
        if observed_sum_squares == 0:
            nse = _unavailable("CONSTANT_OBSERVED_SERIES")
        else:
            nse = _available(1 - float(np.sum(np.square(errors))) / observed_sum_squares)

    jsd = _jsd_log1p_histogram(observed, predicted)
    kge_components = (pearson_r, bias_ratio, variability_ratio)
    if any(component["status"] != "AVAILABLE" for component in kge_components):
        reason = next(
            component["reason"]
            for component in kge_components
            if component["status"] != "AVAILABLE"
        )
        kge_prime = _unavailable(reason)
    else:
        kge_value = 1 - math.sqrt(
            (pearson_r["value"] - 1) ** 2
            + (bias_ratio["value"] - 1) ** 2
            + (variability_ratio["value"] - 1) ** 2
        )
        kge_prime = _available(
            kge_value,
            correlation=pearson_r["value"],
            bias_ratio=bias_ratio["value"],
            variability_ratio=variability_ratio["value"],
        )

    if any(component["status"] != "AVAILABLE" for component in kge_components):
        jdkge = _unavailable(kge_prime["reason"])
    elif jsd["status"] != "AVAILABLE":
        jdkge = _unavailable(jsd["reason"])
    else:
        jdkge_value = 1 - math.sqrt(
            (pearson_r["value"] - 1) ** 2
            + (bias_ratio["value"] - 1) ** 2
            + (variability_ratio["value"] - 1) ** 2
            + jsd["value"] ** 2
        )
        jdkge = _available(
            jdkge_value,
            correlation=pearson_r["value"],
            bias_ratio=bias_ratio["value"],
            variability_ratio=variability_ratio["value"],
            jsd=jsd["value"],
        )

    return {
        **pair_diagnostics,
        "mae": mae,
        "rmse": rmse,
        "pearson_r": pearson_r,
        "bias_ratio": bias_ratio,
        "variability_ratio": variability_ratio,
        "kge_prime": kge_prime,
        "nse": nse,
        "jsd": jsd,
        "jdkge": jdkge,
    }


def evaluate_pairs(
    observed_values: Any,
    predicted_values: Any,
    minimum_pairs: int = MINIMUM_EVALUATION_PAIRS,
) -> dict[str, Any]:
    """Apply station/aggregate minimum-sample rules to a pairwise metric calculation."""
    metrics = calculate_metrics(observed_values, predicted_values)
    valid_pairs = int(metrics["valid_pair_count"])
    if valid_pairs < minimum_pairs:
        insufficient = _unavailable(
            "INSUFFICIENT_DATA",
            valid_pair_count=valid_pairs,
            minimum_pair_count=minimum_pairs,
        )
        for name in (
            "mae",
            "rmse",
            "pearson_r",
            "bias_ratio",
            "variability_ratio",
            "kge_prime",
            "nse",
            "jdkge",
        ):
            metrics[name] = insufficient.copy()
        metrics["jsd"] = _unavailable(
            "INSUFFICIENT_DATA",
            valid_pair_count=valid_pairs,
            minimum_pair_count=minimum_pairs,
            bin_count=None,
            epsilon=None,
        )
        metrics["evaluation_status"] = "INSUFFICIENT_DATA"
        metrics["evaluation_reason"] = (
            f"{valid_pairs} valid paired samples is below the "
            f"minimum of {minimum_pairs}."
        )
    else:
        metrics["evaluation_status"] = "AVAILABLE"
        metrics["evaluation_reason"] = None
    metrics["minimum_pair_count"] = minimum_pairs
    metrics["metric_definition_version"] = METRIC_DEFINITION_VERSION
    return metrics
