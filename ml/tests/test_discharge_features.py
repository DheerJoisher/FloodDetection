from __future__ import annotations

import unittest

import numpy as np
import pandas as pd

from ml.discharge_forecasting.features import (
    FEATURE_COLUMNS,
    MEASUREMENT_FEATURES,
    engineer_daily_features,
)


def _observations(dates: pd.DatetimeIndex) -> pd.DataFrame:
    rows = []
    for day_index, date in enumerate(dates):
        rows.append(
            {
                "date": date,
                "station_id": "Station 1",
                **{
                    column: float(day_index + feature_index + 1)
                    for feature_index, column in enumerate(MEASUREMENT_FEATURES)
                },
            }
        )
    return pd.DataFrame(rows)


class DischargeFeatureTests(unittest.TestCase):
    def test_features_use_only_observations_on_or_before_feature_date(self) -> None:
        source = _observations(pd.date_range("2020-01-01", periods=12, freq="D"))
        baseline = engineer_daily_features(source)
        changed = source.copy()
        changed.loc[11, "discharge"] = 99999.0
        modified = engineer_daily_features(changed)

        date = pd.Timestamp("2020-01-10")
        pd.testing.assert_series_equal(
            baseline.loc[date, list(FEATURE_COLUMNS)],
            modified.loc[date, list(FEATURE_COLUMNS)],
        )

    def test_calendar_gap_is_not_filled_and_blocks_windows(self) -> None:
        source = _observations(pd.date_range("2020-01-01", periods=12, freq="D"))
        source = source.loc[source["date"] != pd.Timestamp("2020-01-04")]
        features = engineer_daily_features(source)

        self.assertTrue(np.isnan(features.loc[pd.Timestamp("2020-01-04"), "discharge"]))
        self.assertTrue(np.isnan(features.loc[pd.Timestamp("2020-01-07"), "discharge_mean_7d"]))
        self.assertEqual(
            features.loc[pd.Timestamp("2020-01-11"), "discharge_mean_7d"],
            np.mean([6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0]),
        )

    def test_duplicate_dates_are_rejected(self) -> None:
        source = _observations(pd.date_range("2020-01-01", periods=2, freq="D"))
        duplicated = pd.concat([source, source.iloc[[0]]], ignore_index=True)

        with self.assertRaisesRegex(ValueError, "duplicate dates"):
            engineer_daily_features(duplicated)


if __name__ == "__main__":
    unittest.main()
