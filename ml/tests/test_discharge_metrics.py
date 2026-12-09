from __future__ import annotations

import unittest

import numpy as np

from ml.discharge_forecasting.metrics import calculate_metrics, evaluate_pairs


class DischargeMetricTests(unittest.TestCase):
    def test_perfect_forecast_has_perfect_scores(self) -> None:
        observed = np.array([0.0, 1.0, 2.0, 4.0, 8.0])
        metrics = calculate_metrics(observed, observed.copy())

        self.assertEqual(metrics["valid_pair_count"], 5)
        for name in ("mae", "rmse", "jsd"):
            self.assertEqual(metrics[name]["value"], 0.0)
        for name in ("pearson_r", "bias_ratio", "variability_ratio", "kge_prime", "nse", "jdkge"):
            self.assertAlmostEqual(metrics[name]["value"], 1.0)
        self.assertEqual(metrics["jsd"]["status"], "AVAILABLE")

    def test_non_finite_pairs_are_dropped_consistently(self) -> None:
        metrics = calculate_metrics(
            [1.0, np.nan, 3.0, 4.0],
            [1.0, 2.0, np.inf, 5.0],
        )

        self.assertEqual(metrics["valid_pair_count"], 2)
        self.assertEqual(metrics["excluded_non_finite_pair_count"], 2)
        self.assertAlmostEqual(metrics["mae"]["value"], 0.5)

    def test_jensen_shannon_distance_rejects_negative_flows(self) -> None:
        metrics = calculate_metrics([1.0, 2.0, 3.0], [1.0, -1.0, 3.0])

        self.assertEqual(metrics["excluded_negative_pair_count"], 1)
        self.assertEqual(metrics["valid_pair_count"], 2)
        self.assertEqual(metrics["jsd"]["status"], "AVAILABLE")

    def test_constant_observations_and_zero_only_data_report_unavailable_metrics(self) -> None:
        constant_metrics = calculate_metrics([2.0, 2.0, 2.0], [1.0, 2.0, 3.0])
        self.assertEqual(constant_metrics["pearson_r"]["reason"], "CONSTANT_OBSERVED_SERIES")
        self.assertEqual(constant_metrics["nse"]["reason"], "CONSTANT_OBSERVED_SERIES")
        self.assertEqual(constant_metrics["variability_ratio"]["reason"], "ZERO_OBSERVED_VARIANCE")

        zero_metrics = calculate_metrics([0.0, 0.0], [0.0, 0.0])
        self.assertEqual(zero_metrics["bias_ratio"]["reason"], "ZERO_OBSERVED_MEAN")
        self.assertEqual(zero_metrics["jsd"]["value"], 0.0)

    def test_one_pair_and_no_finite_pairs_are_explicitly_unavailable(self) -> None:
        one_pair = calculate_metrics([1.0], [1.5])
        self.assertEqual(one_pair["mae"]["value"], 0.5)
        self.assertEqual(one_pair["pearson_r"]["reason"], "INSUFFICIENT_VALID_PAIRS")
        self.assertEqual(one_pair["nse"]["reason"], "INSUFFICIENT_VALID_PAIRS")

        no_pairs = calculate_metrics([np.nan], [1.0])
        self.assertEqual(no_pairs["valid_pair_count"], 0)
        self.assertEqual(no_pairs["jdkge"]["reason"], "NO_FINITE_PAIRS")

    def test_array_lengths_must_match(self) -> None:
        with self.assertRaisesRegex(ValueError, "equal lengths"):
            calculate_metrics([1.0, 2.0], [1.0])

    def test_log1p_jensen_shannon_is_small_for_identical_and_large_for_different(self) -> None:
        identical = calculate_metrics(
            np.arange(30, dtype=float),
            np.arange(30, dtype=float),
        )
        different = calculate_metrics(
            np.arange(30, dtype=float),
            np.arange(100, 130, dtype=float),
        )
        self.assertEqual(identical["jsd"]["value"], 0.0)
        self.assertGreater(different["jsd"]["value"], 0.0)

    def test_evaluation_pair_minimum_returns_insufficient_data(self) -> None:
        insufficient = evaluate_pairs(
            np.arange(29, dtype=float),
            np.arange(29, dtype=float),
        )
        self.assertEqual(insufficient["evaluation_status"], "INSUFFICIENT_DATA")
        self.assertEqual(insufficient["mae"]["reason"], "INSUFFICIENT_DATA")


if __name__ == "__main__":
    unittest.main()
