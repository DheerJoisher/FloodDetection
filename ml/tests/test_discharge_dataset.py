from __future__ import annotations

import unittest

import numpy as np
import pandas as pd

from ml.discharge_forecasting.dataset import build_supervised_dataset
from ml.discharge_forecasting.features import FEATURE_COLUMNS


def _observations(
    station_id: str = "Station 1",
    periods: int = 12,
    start_date: str = "2020-01-01",
) -> pd.DataFrame:
    dates = pd.date_range(start_date, periods=periods, freq="D")
    return pd.DataFrame(
        [
            {
                "date": date,
                "station_id": station_id,
                "station_name": station_id,
                **{
                    column: float(day_index + feature_index + 1)
                    for feature_index, column in enumerate(
                        (
                            "waterlevel",
                            "discharge",
                            "rain",
                            "T2M",
                            "RH2M",
                            "PS",
                            "WS2M",
                            "GWETTOP",
                            "GWETROOT",
                            "GWETPROF",
                            "tmin",
                            "tmax",
                        )
                    )
                },
            }
            for day_index, date in enumerate(dates)
        ]
    )


class DischargeDatasetTests(unittest.TestCase):
    def test_targets_are_exact_next_calendar_day_and_features_exclude_target(self) -> None:
        source = _observations(periods=12)
        dataset, audit = build_supervised_dataset(source, ("Station 1",))

        self.assertEqual(audit["observation_rows"], 12)
        self.assertEqual(audit["usable_rows"], 5)
        self.assertTrue(
            ((dataset["target_date"] - dataset["feature_date"]) == pd.Timedelta(days=1)).all()
        )
        first = dataset.iloc[0]
        self.assertEqual(first["feature_date"], pd.Timestamp("2020-01-07"))
        self.assertEqual(first["target_date"], pd.Timestamp("2020-01-08"))
        self.assertEqual(first["target_discharge"], source.loc[7, "discharge"])
        self.assertEqual(tuple(dataset.loc[:, FEATURE_COLUMNS].columns), FEATURE_COLUMNS)
        self.assertNotIn("target_discharge", FEATURE_COLUMNS)
        self.assertNotIn("target_date", FEATURE_COLUMNS)

    def test_missing_calendar_day_is_not_treated_as_next_observation(self) -> None:
        source = _observations(periods=20)
        source = source.loc[source["date"] != pd.Timestamp("2020-01-08")]
        dataset, audit = build_supervised_dataset(source, ("Station 1",))

        self.assertEqual(audit["date_gaps"][0]["missing_dates"], ["2020-01-08"])
        self.assertFalse(
            (
                (dataset["feature_date"] == pd.Timestamp("2020-01-07"))
                & (dataset["target_date"] == pd.Timestamp("2020-01-09"))
            ).any()
        )

    def test_station_identity_mismatch_and_duplicate_observations_are_rejected(self) -> None:
        source = _observations(periods=10)
        with self.assertRaisesRegex(ValueError, "station IDs do not match"):
            build_supervised_dataset(source, ("Station 1", "Station 2"))

        duplicated = pd.concat([source, source.iloc[[0]]], ignore_index=True)
        with self.assertRaisesRegex(ValueError, "duplicate station/date"):
            build_supervised_dataset(duplicated, ("Station 1",))

    def test_invalid_discharge_is_never_used_as_a_target(self) -> None:
        source = _observations(periods=20)
        source.loc[7, "discharge"] = -1.0
        dataset, audit = build_supervised_dataset(source, ("Station 1",))

        self.assertEqual(audit["negative_discharge_rows"], 1)
        self.assertFalse(
            (dataset["target_discharge"] == -1.0).any()
        )
        self.assertTrue(np.all(dataset["target_discharge"] >= 0))


if __name__ == "__main__":
    unittest.main()
