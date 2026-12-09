from __future__ import annotations

import unittest

import numpy as np
import pandas as pd

from ml.discharge_forecasting.features import (
    CATEGORICAL_FEATURES,
    MEASUREMENT_FEATURES,
    NUMERIC_FEATURES,
)
from ml.discharge_forecasting.predict import PredictionArtifacts, predict_frame


class FitGuardPreprocessor:
    def __init__(self) -> None:
        self.fit_calls = 0
        self.transform_calls = 0

    def fit(self, *_args, **_kwargs):
        self.fit_calls += 1
        raise AssertionError("Inference must not fit the preprocessor.")

    def transform(self, frame: pd.DataFrame) -> np.ndarray:
        self.transform_calls += 1
        expected = (*NUMERIC_FEATURES, *CATEGORICAL_FEATURES)
        if tuple(frame.columns) != expected:
            raise AssertionError("Unexpected feature columns or order.")
        return np.zeros((len(frame), 1), dtype=np.float32)


class FixedDischargeModel:
    def __init__(self, value: float = 25.0) -> None:
        self.value = value
        self.predict_calls = 0

    def predict(self, features: np.ndarray) -> np.ndarray:
        self.predict_calls += 1
        return np.full(len(features), self.value, dtype=float)


def _history(
    periods: int = 9,
    station_id: str = "Station 1",
) -> pd.DataFrame:
    rows = []
    for day_index, date in enumerate(
        pd.date_range("2026-01-01", periods=periods, freq="D")
    ):
        rows.append(
            {
                "date": date,
                "station_id": station_id,
                "station_name": "Test Station",
                **{
                    column: float(day_index + feature_index + 1)
                    for feature_index, column in enumerate(MEASUREMENT_FEATURES)
                },
                "target_discharge": 999999.0,
            }
        )
    return pd.DataFrame(rows)


def _artifacts(
    predicted_discharge: float = 25.0,
) -> tuple[PredictionArtifacts, FitGuardPreprocessor, FixedDischargeModel]:
    preprocessor = FitGuardPreprocessor()
    model = FixedDischargeModel(predicted_discharge)
    artifacts = PredictionArtifacts(
        model=model,
        preprocessor=preprocessor,
        metadata={
            "model_version": "discharge-forecast-test-v1",
            "feature_columns": [*NUMERIC_FEATURES, *CATEGORICAL_FEATURES],
            "numeric_feature_columns": list(NUMERIC_FEATURES),
            "categorical_feature_columns": list(CATEGORICAL_FEATURES),
            "supported_station_ids": ["Station 1"],
            "discharge_unit_status": "UNKNOWN",
        },
    )
    return artifacts, preprocessor, model


class DischargePredictionTests(unittest.TestCase):
    def test_forecast_targets_exact_next_day_and_does_not_fit_preprocessor(self) -> None:
        artifacts, preprocessor, model = _artifacts()
        result = predict_frame(_history(), artifacts)
        forecast = result["forecasts"][0]

        self.assertEqual(forecast["prediction_status"], "PREDICTED")
        self.assertEqual(forecast["feature_date"], "2026-01-09")
        self.assertEqual(forecast["target_date"], "2026-01-10")
        self.assertEqual(forecast["predicted_discharge"], 25.0)
        self.assertEqual(forecast["discharge_unit_status"], "UNKNOWN")
        self.assertEqual(preprocessor.fit_calls, 0)
        self.assertEqual(preprocessor.transform_calls, 1)
        self.assertEqual(model.predict_calls, 1)

    def test_missing_calendar_day_returns_insufficient_history(self) -> None:
        artifacts, preprocessor, model = _artifacts()
        history = _history(periods=9).loc[lambda frame: frame["date"] != pd.Timestamp("2026-01-05")]
        result = predict_frame(history, artifacts)

        self.assertEqual(result["forecasts"][0]["prediction_status"], "INSUFFICIENT_HISTORY")
        self.assertEqual(preprocessor.transform_calls, 0)
        self.assertEqual(model.predict_calls, 0)

    def test_future_observations_are_rejected_for_requested_feature_date(self) -> None:
        artifacts, preprocessor, _ = _artifacts()
        result = predict_frame(_history(periods=9), artifacts, "2026-01-08")

        self.assertEqual(result["forecasts"][0]["prediction_status"], "INVALID_INPUT")
        self.assertIn("after the requested feature date", result["forecasts"][0]["status_reason"])
        self.assertEqual(preprocessor.transform_calls, 0)

    def test_unknown_station_is_not_forecast(self) -> None:
        artifacts, preprocessor, model = _artifacts()
        result = predict_frame(_history(station_id="Station 999"), artifacts)

        self.assertEqual(result["forecasts"][0]["prediction_status"], "UNSUPPORTED_STATION")
        self.assertEqual(result["predicted_count"], 0)
        self.assertEqual(preprocessor.transform_calls, 0)
        self.assertEqual(model.predict_calls, 0)

    def test_nonfinite_required_measurement_is_rejected(self) -> None:
        artifacts, preprocessor, _ = _artifacts()
        history = _history()
        history.loc[8, "rain"] = np.inf
        result = predict_frame(history, artifacts)

        self.assertEqual(result["forecasts"][0]["prediction_status"], "INVALID_INPUT")
        self.assertIn("non-finite measurements", result["forecasts"][0]["status_reason"])
        self.assertEqual(preprocessor.transform_calls, 0)

    def test_negative_model_forecast_is_not_clipped(self) -> None:
        artifacts, _, _ = _artifacts(predicted_discharge=-0.5)
        result = predict_frame(_history(), artifacts)
        forecast = result["forecasts"][0]

        self.assertEqual(forecast["prediction_status"], "INVALID_INPUT")
        self.assertIsNone(forecast["predicted_discharge"])
        self.assertIn("no value was clipped", forecast["status_reason"])

    def test_malformed_input_and_duplicate_station_date_are_rejected(self) -> None:
        artifacts, _, _ = _artifacts()
        with self.assertRaisesRegex(ValueError, "rain"):
            predict_frame(_history().drop(columns="rain"), artifacts)

        history = _history()
        duplicated = pd.concat([history, history.iloc[[0]]], ignore_index=True)
        with self.assertRaisesRegex(ValueError, "duplicate station/date"):
            predict_frame(duplicated, artifacts)

    def test_missing_or_changed_optional_station_name_does_not_change_station_identity(self) -> None:
        artifacts, _, _ = _artifacts()
        history = _history()
        history.loc[0, "station_name"] = None
        history.loc[1, "station_name"] = "Older station label"

        result = predict_frame(history, artifacts)

        self.assertEqual(result["forecasts"][0]["prediction_status"], "PREDICTED")
        self.assertEqual(result["forecasts"][0]["station_id"], "Station 1")


if __name__ == "__main__":
    unittest.main()
