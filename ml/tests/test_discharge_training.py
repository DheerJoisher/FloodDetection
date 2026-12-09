from __future__ import annotations

import unittest

import pandas as pd

from ml.discharge_forecasting.features import NUMERIC_FEATURES
from ml.discharge_forecasting.train import chronological_split, select_train_features


class DischargeTrainingTests(unittest.TestCase):
    def test_chronological_split_keeps_all_stations_on_each_date_together(self) -> None:
        rows = []
        for day_index, feature_date in enumerate(
            pd.date_range("2020-01-01", periods=20, freq="D")
        ):
            for station_id in ("Station 1", "Station 2"):
                rows.append(
                    {
                        "station_id": station_id,
                        "feature_date": feature_date,
                        "target_date": feature_date + pd.Timedelta(days=1),
                        "target_discharge": float(day_index + 1),
                    }
                )
        dataset = pd.DataFrame(rows)
        splits, manifest = chronological_split(dataset)

        self.assertEqual(
            [manifest["splits"][name]["unique_dates"] for name in ("train", "validation", "test")],
            [14, 3, 3],
        )
        self.assertEqual([len(splits[name]) for name in ("train", "validation", "test")], [28, 6, 6])
        self.assertLess(
            splits["train"]["feature_date"].max(),
            splits["validation"]["feature_date"].min(),
        )
        self.assertLess(
            splits["validation"]["feature_date"].max(),
            splits["test"]["feature_date"].min(),
        )

    def test_constant_features_are_removed_using_training_data_only(self) -> None:
        train = pd.DataFrame({column: [float(index), float(index + 1)] for index, column in enumerate(NUMERIC_FEATURES)})
        constant_feature = NUMERIC_FEATURES[0]
        train[constant_feature] = 1.0

        numeric_features, categorical_features = select_train_features(train)

        self.assertNotIn(constant_feature, numeric_features)
        self.assertEqual(len(numeric_features), len(NUMERIC_FEATURES) - 1)
        self.assertEqual(categorical_features, ("station_id",))


if __name__ == "__main__":
    unittest.main()
