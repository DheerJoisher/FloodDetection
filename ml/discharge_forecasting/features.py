"""Calendar-safe features for next-day continuous discharge forecasts."""

from __future__ import annotations

import numpy as np
import pandas as pd


MEASUREMENT_FEATURES = (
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

CALENDAR_FEATURES = ("doy_sin", "doy_cos")
LAG_FEATURES = tuple(
    f"{column}_lag{lag}"
    for column in ("discharge", "waterlevel", "rain")
    for lag in (1, 2, 3)
)
ROLLING_FEATURES = (
    "discharge_mean_3d",
    "discharge_mean_7d",
    "discharge_std_3d",
    "discharge_std_7d",
    "rain_sum_3d",
    "rain_sum_7d",
    "waterlevel_mean_3d",
    "waterlevel_mean_7d",
)
NUMERIC_FEATURES = (*MEASUREMENT_FEATURES, *CALENDAR_FEATURES, *LAG_FEATURES, *ROLLING_FEATURES)
CATEGORICAL_FEATURES = ("station_id",)
FEATURE_COLUMNS = (*NUMERIC_FEATURES, *CATEGORICAL_FEATURES)
RAW_REQUIRED_COLUMNS = ("date", "station_id", *MEASUREMENT_FEATURES)


def engineer_daily_features(group: pd.DataFrame) -> pd.DataFrame:
    """Create trailing features on a complete calendar index without filling gaps."""
    missing = sorted(set(RAW_REQUIRED_COLUMNS) - set(group.columns))
    if missing:
        raise ValueError(f"Station history is missing required columns: {missing}")
    if group.empty:
        raise ValueError("Station history cannot be empty.")

    ordered = group.loc[:, RAW_REQUIRED_COLUMNS].copy()
    ordered["date"] = pd.to_datetime(ordered["date"], errors="coerce")
    if ordered["date"].isna().any():
        raise ValueError("Station history contains invalid dates.")
    if (ordered["date"] != ordered["date"].dt.normalize()).any():
        raise ValueError("Station history dates must not include a time component.")
    if ordered["station_id"].isna().any():
        raise ValueError("Station history contains a missing station_id.")
    ordered["station_id"] = ordered["station_id"].astype(str)
    if ordered["station_id"].nunique() != 1:
        raise ValueError("Station history must contain exactly one station_id.")
    if ordered["date"].duplicated().any():
        raise ValueError("Station history contains duplicate dates.")

    station_id = ordered["station_id"].iloc[0]
    ordered = ordered.sort_values("date", kind="stable").set_index("date")
    for column in MEASUREMENT_FEATURES:
        values = pd.to_numeric(ordered[column], errors="coerce").astype(float)
        ordered[column] = values.where(np.isfinite(values), np.nan)
    ordered["discharge"] = ordered["discharge"].where(ordered["discharge"] >= 0, np.nan)

    daily_index = pd.date_range(ordered.index.min(), ordered.index.max(), freq="D")
    daily = ordered.reindex(daily_index)
    daily.index.name = "date"
    daily["station_id"] = station_id

    day_of_year = daily.index.day_of_year
    daily["doy_sin"] = np.sin(2 * np.pi * (day_of_year - 1) / 365.25)
    daily["doy_cos"] = np.cos(2 * np.pi * (day_of_year - 1) / 365.25)
    for column in ("discharge", "waterlevel", "rain"):
        for lag in (1, 2, 3):
            daily[f"{column}_lag{lag}"] = daily[column].shift(lag)

    for window in (3, 7):
        daily[f"discharge_mean_{window}d"] = daily["discharge"].rolling(
            window=window,
            min_periods=window,
        ).mean()
        daily[f"discharge_std_{window}d"] = daily["discharge"].rolling(
            window=window,
            min_periods=window,
        ).std(ddof=0)
        daily[f"rain_sum_{window}d"] = daily["rain"].rolling(
            window=window,
            min_periods=window,
        ).sum()
        daily[f"waterlevel_mean_{window}d"] = daily["waterlevel"].rolling(
            window=window,
            min_periods=window,
        ).mean()

    return daily.loc[:, FEATURE_COLUMNS]
