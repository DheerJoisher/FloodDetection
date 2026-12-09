export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: string;
}

export interface DashboardStats {
  total_records: number;
  station_count: number;
  latest_date: string | null;
  latest_waterlevel: number | null;
  latest_discharge: number | null;
  latest_rainfall: number | null;
  latest_risk_level: 'LOW' | 'MODERATE' | 'HIGH' | null;
  latest_station_id: string | null;
  latest_station_name: string | null;
}

export interface Station {
  station_id: string;
  station_name: string | null;
  display_name?: string | null;
  canonical_station_name?: string | null;
  state?: string | null;
  district?: string | null;
  basin?: string | null;
  division?: string | null;
  river?: string | null;
  tributary?: string | null;
  sub_basin?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  catchment_area_km2?: number | null;
  station_type?: string | null;
  cwc_site_code?: string | null;
  observation_start_date?: string | null;
  rl_zero_gauge?: number | null;
  warning_level?: number | null;
  danger_level?: number | null;
  hfl?: number | null;
  hfl_date?: string | null;
}

export interface HydrologicalMetric {
  current: number | null;
  current_date: string | null;
  previous: number | null;
  previous_date: string | null;
  days_since_previous: number | null;
  previous_is_consecutive: boolean | null;
  change: number | null;
  change_percent: number | null;
  change_percent_status: 'AVAILABLE' | 'ZERO_BASELINE' | 'INSUFFICIENT_DATA';
  trend: 'RISING' | 'FALLING' | 'STABLE' | 'INSUFFICIENT_DATA';
  current_status:
    | 'AVAILABLE'
    | 'MISSING_OBSERVATION'
    | 'MISSING_VALUE'
    | 'INVALID_VALUE';
  trend_status:
    | 'AVAILABLE'
    | 'INSUFFICIENT_DATA'
    | 'MISSING_CURRENT_VALUE'
    | 'MISSING_PREVIOUS_OBSERVATION';
  reason: string | null;
}

export interface HydrologicalAnalytics {
  station_id: string;
  observation_date: string | null;
  station_metadata_status: 'AVAILABLE' | 'MISSING_STATION_METADATA';
  water_level: HydrologicalMetric;
  discharge: HydrologicalMetric;
  rainfall: {
    daily: number | null;
    daily_status: 'AVAILABLE' | 'MISSING_VALUE' | 'INVALID_VALUE' | 'MISSING_OBSERVATION';
    three_day: RainfallWindow;
    seven_day: RainfallWindow;
  };
  stage: {
    status:
      | 'BELOW_WARNING'
      | 'ABOVE_WARNING'
      | 'ABOVE_DANGER'
      | 'AT_OR_ABOVE_HFL'
      | 'INSUFFICIENT_DATA';
    threshold_status:
      | 'AVAILABLE'
      | 'MISSING_STATION_METADATA'
      | 'MISSING_THRESHOLDS'
      | 'INVALID_THRESHOLDS';
    warning_level: number | null;
    danger_level: number | null;
    hfl: number | null;
    distance_to_warning: number | null;
    distance_to_danger: number | null;
    distance_to_hfl: number | null;
    warning_to_danger_interval_percent: number | null;
    reason: string | null;
  };
  data_quality: {
    overall_status: 'COMPLETE' | 'PARTIAL' | 'INSUFFICIENT_DATA';
    observation_status: 'AVAILABLE' | 'MISSING_OBSERVATION';
    invalid_observation_dates: number;
    invalid_numeric_values: Array<{ date: string; field: string }>;
    gaps: Array<{ from_date: string; to_date: string; missing_days: number }>;
    reasons: string[];
  };
}

export interface RainfallWindow {
  value: number | null;
  status:
    | 'AVAILABLE'
    | 'MISSING_OBSERVATION'
    | 'DATE_GAP'
    | 'MISSING_VALUE'
    | 'INVALID_VALUE';
  start_date: string | null;
  end_date: string | null;
  missing_dates: string[];
  missing_values: string[];
  reason: string | null;
}

export interface HydrographObservation {
  date: string | null;
  water_level: number | null;
  discharge: number | null;
  rainfall: number | null;
}

export interface StationHydrograph {
  station_id: string;
  window: {
    start_date: string | null;
    end_date: string | null;
    days: number;
  };
  thresholds: {
    warning_level: number | null;
    danger_level: number | null;
    hfl: number | null;
  };
  observations: HydrographObservation[];
}

export interface StationIntelligence {
  contract_version: 'station-intelligence-v1';
  station: {
    station_id: string;
    dataset_station_name: string;
    display_name: string;
    canonical_station_name: string | null;
    state: string | null;
    district: string | null;
    basin: string | null;
    river: string | null;
    tributary: string | null;
    sub_basin: string | null;
    division: string | null;
    station_type: string | null;
    cwc_site_code: string | null;
    latitude: number | null;
    longitude: number | null;
    catchment_area_km2: number | null;
    observation_start_date: string | null;
    rl_zero_gauge: number | null;
    warning_level: number | null;
    danger_level: number | null;
    hfl: number | null;
    hfl_date: string | null;
  };
  hydrology: HydrologicalAnalytics;
  flood_risk: {
    availability_status: 'AVAILABLE' | 'UNAVAILABLE';
    reason: string | null;
    feature_date: string | null;
    target_date: string | null;
    predicted_risk: 'LOW' | 'MODERATE' | 'HIGH' | null;
    probability_low: number | null;
    probability_moderate: number | null;
    probability_high: number | null;
    confidence: number | null;
    prediction_status:
      | 'PREDICTED'
      | 'INSUFFICIENT_HISTORY'
      | 'INVALID_INPUT'
      | 'UNSUPPORTED_STATION'
      | null;
    model_version: string | null;
    coverage: string | null;
    status_reason: string | null;
  };
  discharge_forecast: {
    availability_status: 'AVAILABLE' | 'UNAVAILABLE';
    reason: string | null;
    feature_date: string | null;
    target_date: string | null;
    predicted_discharge: number | null;
    forecast_status:
      | 'PREDICTED'
      | 'INSUFFICIENT_HISTORY'
      | 'INVALID_INPUT'
      | 'UNSUPPORTED_STATION'
      | null;
    model_version: string | null;
    forecast_horizon: 'T+1';
    discharge_unit_status: 'UNKNOWN';
    input_latest_observation_date: string | null;
    history_observation_count: number | null;
    status_reason: string | null;
  };
  hydrological_performance: {
    availability_status: 'AVAILABLE' | 'UNAVAILABLE' | 'MODEL_MISMATCH';
    reason: string | null;
    evaluation_id: number | null;
    model_version: string | null;
    forecast_horizon: 'T+1';
    evaluation_start_date: string | null;
    evaluation_end_date: string | null;
    metric_definition_version: string | null;
    valid_sample_count: number | null;
    station_valid_sample_count: number | null;
    station_count: number | null;
    evaluation_status: string | null;
    station_status: string | null;
    station_reason: string | null;
    mae: number | null;
    rmse: number | null;
    pearson_r: number | null;
    bias_ratio: number | null;
    variability_ratio: number | null;
    kge_prime: number | null;
    nse: number | null;
    jsd: number | null;
    jdkge: number | null;
    overall: {
      mae: number | null;
      rmse: number | null;
      pearson_r: number | null;
      bias_ratio: number | null;
      variability_ratio: number | null;
      kge_prime: number | null;
      nse: number | null;
      jsd: number | null;
      jdkge: number | null;
    };
  };
}

export interface FloodRecord {
  id: number;
  date: string;
  station_id: string;
  station_name: string | null;
  waterlevel: number | null;
  discharge: number | null;
  rain: number | null;
  risk_level: 'LOW' | 'MODERATE' | 'HIGH';
}

export interface FloodAlert {
  id: number;
  title: string;
  message: string;
  risk_level: 'LOW' | 'MODERATE' | 'HIGH';
  station_name: string | null;
  created_at: string;
}

export interface NextDayPrediction {
  station_id: string;
  station_name: string | null;
  feature_date: string | null;
  predicted_target_date: string | null;
  predicted_risk: 'LOW' | 'MODERATE' | 'HIGH' | null;
  probability_low: number | null;
  probability_moderate: number | null;
  probability_high: number | null;
  prediction_confidence: number | null;
  prediction_status:
    | 'PREDICTED'
    | 'INSUFFICIENT_HISTORY'
    | 'INVALID_INPUT'
    | 'UNSUPPORTED_STATION';
  status_reason: string;
}

export interface PersistedPrediction {
  prediction_id: number;
  station_id: string;
  canonical_station_name: string | null;
  dataset_station_name: string | null;
  feature_date: string;
  target_date: string | null;
  predicted_class: 'LOW' | 'MODERATE' | 'HIGH' | null;
  probability_low: number | null;
  probability_moderate: number | null;
  probability_high: number | null;
  confidence: number | null;
  prediction_status: 'PREDICTED' | 'INSUFFICIENT_HISTORY' | 'INVALID_INPUT' | 'UNSUPPORTED_STATION';
  model_version: string;
  generated_at: string;
  input_latest_observation_date: string | null;
  data_coverage: string;
  status_reason: string | null;
}

export interface FloodPage {
  data: FloodRecord[];
  pagination: {
    total: number;
    limit: number;
    page: number;
    total_pages: number;
  };
}

export interface CumulativeRiskResult {
  feature_date: string;
  target_date: string | null;
  station_count: number;
  predicted_station_count: number;
  coverage: number;
  risk_level: 'LOW' | 'MODERATE' | 'HIGH' | 'INSUFFICIENT_EVIDENCE';
  risk_score: number;
  uncertainty: {
    level: 'LOW' | 'MODERATE' | 'HIGH';
    reasons: string[];
  };
  decision_reason: string;
  supporting_stations: string[];
  contradicting_stations: string[];
}

export interface RegionalDistrictImpact {
  district: string;
  state: string;
  impact_level: string;
  station_count: number;
  predicted_station_count: number;
  coverage: number;
  high_station_count: number;
  moderate_station_count: number;
  low_station_count: number;
  uncertainty: 'LOW' | 'MODERATE' | 'HIGH';
  supporting_stations: string[];
  supporting_river_systems: string[];
}

export interface RegionalStateImpact {
  state: string;
  impact_level: string;
  configured_station_count: number;
  predicted_station_count: number;
  coverage: number;
  high_station_count: number;
  moderate_station_count: number;
  low_station_count: number;
  uncertainty: 'LOW' | 'MODERATE' | 'HIGH';
  supporting_stations: string[];
  supporting_river_systems: string[];
}

export interface RegionalImpactResult {
  feature_date: string;
  target_date: string | null;
  regional_impact_level: string;
  basin_geographic_coverage: {
    represented_states: string[];
    represented_state_count: number;
    unrepresented_basin_states: string[];
    geographic_coverage_status: 'PARTIAL';
  };
  potentially_affected_states: string[];
  potentially_affected_districts: string[];
  supporting_stations: string[];
  supporting_river_systems: string[];
  uncertain_regions: string[];
  state_impact_evidence: RegionalStateImpact[];
  district_impact_evidence: RegionalDistrictImpact[];
  data_quality: {
    missing_stations: string[];
    missing_district_metadata: string[];
    missing_state_metadata: string[];
    coverage: number;
  };
}

export interface ActiveProjectAlert {
  alert_id: number;
  severity: 'WATCH' | 'ADVISORY' | 'WARNING' | 'CRITICAL';
  lifecycle_state: string;
  feature_date: string;
  target_date: string;
  confidence: number | null;
  coverage: number | null;
  uncertainty: 'LOW' | 'MODERATE' | 'HIGH';
  affected_states: string[];
  affected_districts: string[];
  supporting_systems: string[];
  supporting_stations: string[];
  headline: string;
  message: string;
  recommended_action: string | null;
  disclaimer: string;
  created_at: string;
}

export interface LatestPredictionRun {
  run_id: number;
  feature_date: string;
  target_date: string;
  started_at: string;
  completed_at: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  model_version: string;
  configured_station_count: number;
  successful_prediction_count: number;
  insufficient_history_count: number;
  failure_count: number;
}

export type DischargeForecastStatus =
  | 'PREDICTED'
  | 'INSUFFICIENT_HISTORY'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_STATION';

export interface DischargeForecastResult {
  station_id: string;
  station_name: string | null;
  feature_date: string;
  target_date: string;
  predicted_discharge: number | null;
  discharge_unit_status: 'UNKNOWN';
  model_version: string;
  forecast_status: DischargeForecastStatus;
  input_latest_observation_date: string | null;
  history_observation_count: number;
  status_reason: string | null;
}

export interface DischargeForecastRunSummary {
  run_id: number;
  feature_date: string;
  target_date: string;
  status: 'COMPLETED' | 'PARTIAL' | 'COMPLETED_WITH_ERRORS';
  model_version: string;
  configured_station_count: number;
  successful_forecast_count: number;
  insufficient_history_count: number;
  failure_count: number;
  results: DischargeForecastResult[];
}

export interface PersistedDischargeForecastRun {
  run_id: number;
  feature_date: string;
  target_date: string;
  started_at: string;
  completed_at: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'COMPLETED_WITH_ERRORS' | 'FAILED';
  model_version: string;
  configured_station_count: number;
  successful_forecast_count: number;
  insufficient_history_count: number;
  failure_count: number;
  error_summary: string | null;
}

export interface PersistedDischargeForecast extends DischargeForecastResult {
  forecast_id: number;
  canonical_station_name: string | null;
  dataset_station_name: string | null;
  generated_at: string;
}

const apiBaseUrl = (process.env.NEXT_PUBLIC_API_BASE_URL || '/api').replace(/\/+$/, '');

export class ApiError extends Error {}

async function request<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('Could not reach the backend. Check that the server is running.');
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ApiError('The API returned an invalid response.');
  }
  if (!response.ok) {
    const message = typeof data === 'object' && data !== null
      && 'message' in data && typeof data.message === 'string'
      ? data.message
      : 'The request could not be completed.';
    throw new ApiError(message);
  }
  return data as T;
}

export const api = {
  login(email: string, password: string) {
    return request<{ token: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  },
  dashboard() {
    return request<DashboardStats>('/dashboard/stats');
  },
  stations() {
    return request<{ data: Station[] }>('/stations');
  },
  stationHydrologicalAnalytics(stationId: string) {
    return request<HydrologicalAnalytics>(
      `/stations/${encodeURIComponent(stationId)}/hydrological-analytics`,
    );
  },
  stationIntelligence(stationId: string) {
    return request<StationIntelligence>(
      `/stations/${encodeURIComponent(stationId)}/intelligence`,
    );
  },
  stationHydrograph(stationId: string, days = 60) {
    return request<StationHydrograph>(
      `/stations/${encodeURIComponent(stationId)}/hydrograph?days=${encodeURIComponent(days)}`,
    );
  },
  floodData(filters: {
    station_id?: string;
    start_date?: string;
    end_date?: string;
    page: number;
    limit: number;
  }) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== '') query.set(key, String(value));
    }
    return request<FloodPage>(`/flood-data?${query.toString()}`);
  },
  predictNextDay(input: { station_id: string; feature_date?: string }) {
    return request<NextDayPrediction>('/predictions/next-day', {
      method: 'POST',
      body: input,
    });
  },
  persistedPredictions(stationId?: string) {
    const query = stationId
      ? `?station_id=${encodeURIComponent(stationId)}`
      : '';
    return request<{ data: PersistedPrediction[] }>(`/predictions/latest${query}`);
  },
  cumulativeRisk() {
    return request<CumulativeRiskResult>('/predictions/cumulative-evidence');
  },
  regionalImpact() {
    return request<RegionalImpactResult>('/predictions/regional-impact');
  },
  activeAlerts() {
    return request<{ data: ActiveProjectAlert[] }>('/alerts/active');
  },
  latestPredictionRun() {
    return request<{ data: LatestPredictionRun | null }>('/predictions/runs/latest');
  },
  latestDischargeForecasts(stationId?: string) {
    const query = stationId ? `?station_id=${encodeURIComponent(stationId)}` : '';
    return request<{
      data: PersistedDischargeForecastRun | null;
      forecasts: PersistedDischargeForecast[];
    }>(`/discharge-forecasts/latest${query}`);
  },
  runDischargeForecasts(token: string, featureDate?: string) {
    return request<DischargeForecastRunSummary>('/discharge-forecasts/run', {
      method: 'POST',
      token,
      body: featureDate ? { feature_date: featureDate } : {},
    });
  },
  alerts() {
    return request<{ data: FloodAlert[] }>('/alerts');
  },
  createAlert(
    token: string,
    alert: { title: string; message: string; risk_level: string; station_name: string | null },
  ) {
    return request<FloodAlert>('/alerts', { method: 'POST', token, body: alert });
  },
  deleteAlert(token: string, id: number) {
    return request<{ message: string }>(`/alerts/${id}`, { method: 'DELETE', token });
  },
};
