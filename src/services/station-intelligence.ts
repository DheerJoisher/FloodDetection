import 'server-only';

import { pool } from '@/lib/db';
import {
  getStationHydrologicalAnalytics,
  type HydrologicalAnalytics,
} from './hydrological-analytics';

export type IntelligenceAvailabilityStatus =
  | 'AVAILABLE'
  | 'UNAVAILABLE'
  | 'MODEL_MISMATCH';

export interface StationIntelligenceStation {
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
}

export interface FloodRiskIntelligence {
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
}

export interface DischargeForecastIntelligence {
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
}

export interface HydrologicalPerformanceIntelligence {
  availability_status: IntelligenceAvailabilityStatus;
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
}

export interface StationIntelligence {
  contract_version: 'station-intelligence-v1';
  station: StationIntelligenceStation;
  hydrology: HydrologicalAnalytics;
  flood_risk: FloodRiskIntelligence;
  discharge_forecast: DischargeForecastIntelligence;
  hydrological_performance: HydrologicalPerformanceIntelligence;
}

interface StationMetadataRow {
  station_id: string;
  dataset_station_name: string;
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
  observation_start_date: string | Date | null;
  rl_zero_gauge: number | null;
  warning_level: number | null;
  danger_level: number | null;
  hfl: number | null;
  hfl_date: string | Date | null;
}

function isoDate(value: string | Date | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
  }
  return String(value).slice(0, 10);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function resolvePerformanceAlignment(
  evaluationModelVersion: string | null,
  forecastModelVersion: string | null,
): { availability_status: IntelligenceAvailabilityStatus; reason: string | null } {
  if (!evaluationModelVersion) {
    return {
      availability_status: 'UNAVAILABLE',
      reason: 'NO_PERSISTED_HYDROLOGICAL_EVALUATION',
    };
  }
  if (!forecastModelVersion) {
    return {
      availability_status: 'AVAILABLE',
      reason: 'EVALUATION_AVAILABLE_FOR_PERSISTED_FORECAST_MODEL_BUT_NO_CURRENT_FORECAST',
    };
  }
  if (evaluationModelVersion !== forecastModelVersion) {
    return {
      availability_status: 'MODEL_MISMATCH',
      reason: 'EVALUATION_MODEL_VERSION_DIFFERS_FROM_LATEST_PERSISTED_FORECAST',
    };
  }
  return { availability_status: 'AVAILABLE', reason: null };
}

export async function getStationIntelligence(
  stationId: string,
): Promise<StationIntelligence | null> {
  const [metadataResult, hydrology, predictionResult, forecastResult, evaluationResult] =
    await Promise.all([
      pool.execute(
        `SELECT station_id, dataset_station_name, canonical_station_name,
          state, district, basin, river, tributary, sub_basin, division,
          station_type, cwc_site_code, latitude, longitude, catchment_area_km2,
          observation_start_date, rl_zero_gauge, warning_level, danger_level, hfl, hfl_date
         FROM station_metadata
         WHERE station_id = ?
         LIMIT 1`,
        [stationId],
      ),
      getStationHydrologicalAnalytics(stationId),
      pool.execute(
        `SELECT sp.feature_date, sp.target_date, sp.predicted_class,
          sp.probability_low, sp.probability_moderate, sp.probability_high,
          sp.confidence, sp.prediction_status, sp.model_version,
          sp.data_coverage, sp.status_reason
         FROM station_predictions sp
         JOIN prediction_runs pr
           ON pr.feature_date = sp.feature_date
          AND pr.model_version = sp.model_version
         JOIN (
           SELECT feature_date, model_version
           FROM prediction_runs
           WHERE status IN ('COMPLETED', 'PARTIAL')
           ORDER BY run_id DESC
           LIMIT 1
         ) latest_run
           ON latest_run.feature_date = pr.feature_date
          AND latest_run.model_version = pr.model_version
         WHERE sp.station_id = ?
         LIMIT 1`,
        [stationId],
      ),
      pool.execute(
        `SELECT df.feature_date, df.target_date, df.predicted_discharge,
          df.forecast_status, df.model_version,
          df.input_latest_observation_date, df.history_observation_count,
          df.status_reason
         FROM discharge_forecasts df
         JOIN (
           SELECT run_id, feature_date, model_version
           FROM discharge_forecast_runs
           WHERE status IN ('COMPLETED', 'PARTIAL', 'COMPLETED_WITH_ERRORS')
           ORDER BY run_id DESC
           LIMIT 1
         ) latest_run ON latest_run.run_id = df.run_id
         WHERE df.station_id = ?
         LIMIT 1`,
        [stationId],
      ),
      pool.execute(
        `SELECT e.evaluation_id, e.model_version, e.forecast_horizon,
          e.evaluation_start_date, e.evaluation_end_date,
          e.metric_definition_version, e.status, e.valid_sample_count,
          e.station_count, e.overall_mae, e.overall_rmse,
          e.overall_pearson_r, e.overall_bias_ratio,
          e.overall_variability_ratio, e.overall_kge_prime,
          e.overall_nse, e.overall_jsd, e.overall_jdkge,
          hm.valid_sample_count AS station_valid_sample_count,
          hm.kge_prime, hm.pearson_r, hm.bias_ratio,
          hm.variability_ratio, hm.nse, hm.jsd, hm.jdkge,
          hm.mae, hm.rmse, hm.status AS station_status, hm.reason AS station_reason
         FROM hydrological_evaluation_runs e
         LEFT JOIN hydrological_station_metrics hm
           ON hm.evaluation_id = e.evaluation_id
          AND hm.station_id = ?
         WHERE e.status = 'COMPLETED'
         ORDER BY e.evaluation_id DESC
         LIMIT 1`,
        [stationId],
      ),
    ]);

  const metadata =
    (metadataResult[0] as StationMetadataRow[])[0] ?? null;
  if (
    !metadata
    && hydrology.station_metadata_status === 'MISSING_STATION_METADATA'
    && hydrology.data_quality.observation_status === 'MISSING_OBSERVATION'
  ) {
    return null;
  }

  const station: StationIntelligenceStation = metadata
    ? {
        station_id: metadata.station_id,
        dataset_station_name: metadata.dataset_station_name,
        display_name:
          metadata.canonical_station_name ?? metadata.dataset_station_name,
        canonical_station_name: metadata.canonical_station_name,
        state: metadata.state,
        district: metadata.district,
        basin: metadata.basin,
        river: metadata.river,
        tributary: metadata.tributary,
        sub_basin: metadata.sub_basin,
        division: metadata.division,
        station_type: metadata.station_type,
        cwc_site_code: metadata.cwc_site_code,
        latitude: numberOrNull(metadata.latitude),
        longitude: numberOrNull(metadata.longitude),
        catchment_area_km2: numberOrNull(metadata.catchment_area_km2),
        observation_start_date: isoDate(metadata.observation_start_date),
        rl_zero_gauge: numberOrNull(metadata.rl_zero_gauge),
        warning_level: numberOrNull(metadata.warning_level),
        danger_level: numberOrNull(metadata.danger_level),
        hfl: numberOrNull(metadata.hfl),
        hfl_date: isoDate(metadata.hfl_date),
      }
    : {
        station_id: stationId,
        dataset_station_name: stationId,
        display_name: stationId,
        canonical_station_name: null,
        state: null,
        district: null,
        basin: null,
        river: null,
        tributary: null,
        sub_basin: null,
        division: null,
        station_type: null,
        cwc_site_code: null,
        latitude: null,
        longitude: null,
        catchment_area_km2: null,
        observation_start_date: null,
        rl_zero_gauge: null,
        warning_level: null,
        danger_level: null,
        hfl: null,
        hfl_date: null,
      };

  const prediction =
    (predictionResult[0] as Array<Record<string, unknown>>)[0] ?? null;
  const floodRisk: FloodRiskIntelligence = prediction
    ? {
        availability_status: 'AVAILABLE',
        reason: null,
        feature_date: isoDate(prediction.feature_date as string | Date),
        target_date: isoDate(prediction.target_date as string | Date | null),
        predicted_risk:
          typeof prediction.predicted_class === 'string'
            ? prediction.predicted_class as 'LOW' | 'MODERATE' | 'HIGH'
            : null,
        probability_low: numberOrNull(prediction.probability_low),
        probability_moderate: numberOrNull(prediction.probability_moderate),
        probability_high: numberOrNull(prediction.probability_high),
        confidence: numberOrNull(prediction.confidence),
        prediction_status:
          prediction.prediction_status as FloodRiskIntelligence['prediction_status'],
        model_version:
          typeof prediction.model_version === 'string'
            ? prediction.model_version
            : null,
        coverage:
          typeof prediction.data_coverage === 'string'
            ? prediction.data_coverage
            : null,
        status_reason:
          typeof prediction.status_reason === 'string'
            ? prediction.status_reason
            : null,
      }
    : {
        availability_status: 'UNAVAILABLE',
        reason: 'NO_PERSISTED_CLASSIFIER_PREDICTION_FOR_LATEST_COMPLETED_RUN',
        feature_date: null,
        target_date: null,
        predicted_risk: null,
        probability_low: null,
        probability_moderate: null,
        probability_high: null,
        confidence: null,
        prediction_status: null,
        model_version: null,
        coverage: null,
        status_reason: null,
      };

  const forecast =
    (forecastResult[0] as Array<Record<string, unknown>>)[0] ?? null;
  const dischargeForecast: DischargeForecastIntelligence = forecast
    ? {
        availability_status:
          forecast.forecast_status === 'PREDICTED' ? 'AVAILABLE' : 'UNAVAILABLE',
        reason:
          forecast.forecast_status === 'PREDICTED'
            ? null
            : typeof forecast.status_reason === 'string'
              ? forecast.status_reason
              : 'PERSISTED_DISCHARGE_FORECAST_IS_NOT_PREDICTED',
        feature_date: isoDate(forecast.feature_date as string | Date),
        target_date: isoDate(forecast.target_date as string | Date),
        predicted_discharge: numberOrNull(forecast.predicted_discharge),
        forecast_status:
          forecast.forecast_status as DischargeForecastIntelligence['forecast_status'],
        model_version:
          typeof forecast.model_version === 'string'
            ? forecast.model_version
            : null,
        forecast_horizon: 'T+1',
        discharge_unit_status: 'UNKNOWN',
        input_latest_observation_date: isoDate(
          forecast.input_latest_observation_date as string | Date | null,
        ),
        history_observation_count:
          typeof forecast.history_observation_count === 'number'
            ? forecast.history_observation_count
            : null,
        status_reason:
          typeof forecast.status_reason === 'string'
            ? forecast.status_reason
            : null,
      }
    : {
        availability_status: 'UNAVAILABLE',
        reason: 'NO_PERSISTED_DISCHARGE_FORECAST',
        feature_date: null,
        target_date: null,
        predicted_discharge: null,
        forecast_status: null,
        model_version: null,
        forecast_horizon: 'T+1',
        discharge_unit_status: 'UNKNOWN',
        input_latest_observation_date: null,
        history_observation_count: null,
        status_reason: null,
      };

  const evaluation =
    (evaluationResult[0] as Array<Record<string, unknown>>)[0] ?? null;
  const evaluationModelVersion =
    typeof evaluation?.model_version === 'string'
      ? evaluation.model_version
      : null;
  const alignment = resolvePerformanceAlignment(
    evaluationModelVersion,
    dischargeForecast.model_version,
  );
  const hydrologicalPerformance: HydrologicalPerformanceIntelligence = evaluation
    ? {
        availability_status: alignment.availability_status,
        reason: alignment.reason,
        evaluation_id:
          typeof evaluation.evaluation_id === 'number'
            ? evaluation.evaluation_id
            : null,
        model_version: evaluationModelVersion,
        forecast_horizon: 'T+1',
        evaluation_start_date: isoDate(
          evaluation.evaluation_start_date as string | Date | null,
        ),
        evaluation_end_date: isoDate(
          evaluation.evaluation_end_date as string | Date | null,
        ),
        metric_definition_version:
          typeof evaluation.metric_definition_version === 'string'
            ? evaluation.metric_definition_version
            : null,
        valid_sample_count:
          typeof evaluation.valid_sample_count === 'number'
            ? evaluation.valid_sample_count
            : null,
        station_valid_sample_count:
          typeof evaluation.station_valid_sample_count === 'number'
            ? evaluation.station_valid_sample_count
            : null,
        station_count:
          typeof evaluation.station_count === 'number'
            ? evaluation.station_count
            : null,
        evaluation_status:
          typeof evaluation.status === 'string'
            ? evaluation.status
            : null,
        station_status:
          typeof evaluation.station_status === 'string'
            ? evaluation.station_status
            : null,
        station_reason:
          typeof evaluation.station_reason === 'string'
            ? evaluation.station_reason
            : null,
        mae: numberOrNull(evaluation.mae),
        rmse: numberOrNull(evaluation.rmse),
        pearson_r: numberOrNull(evaluation.pearson_r),
        bias_ratio: numberOrNull(evaluation.bias_ratio),
        variability_ratio: numberOrNull(evaluation.variability_ratio),
        kge_prime: numberOrNull(evaluation.kge_prime),
        nse: numberOrNull(evaluation.nse),
        jsd: numberOrNull(evaluation.jsd),
        jdkge: numberOrNull(evaluation.jdkge),
        overall: {
          mae: numberOrNull(evaluation.overall_mae),
          rmse: numberOrNull(evaluation.overall_rmse),
          pearson_r: numberOrNull(evaluation.overall_pearson_r),
          bias_ratio: numberOrNull(evaluation.overall_bias_ratio),
          variability_ratio: numberOrNull(evaluation.overall_variability_ratio),
          kge_prime: numberOrNull(evaluation.overall_kge_prime),
          nse: numberOrNull(evaluation.overall_nse),
          jsd: numberOrNull(evaluation.overall_jsd),
          jdkge: numberOrNull(evaluation.overall_jdkge),
        },
      }
    : {
        availability_status: 'UNAVAILABLE',
        reason: 'NO_PERSISTED_HYDROLOGICAL_EVALUATION',
        evaluation_id: null,
        model_version: null,
        forecast_horizon: 'T+1',
        evaluation_start_date: null,
        evaluation_end_date: null,
        metric_definition_version: null,
        valid_sample_count: null,
        station_valid_sample_count: null,
        station_count: null,
        evaluation_status: null,
        station_status: null,
        station_reason: null,
        mae: null,
        rmse: null,
        pearson_r: null,
        bias_ratio: null,
        variability_ratio: null,
        kge_prime: null,
        nse: null,
        jsd: null,
        jdkge: null,
        overall: {
          mae: null,
          rmse: null,
          pearson_r: null,
          bias_ratio: null,
          variability_ratio: null,
          kge_prime: null,
          nse: null,
          jsd: null,
          jdkge: null,
        },
      };

  return {
    contract_version: 'station-intelligence-v1',
    station,
    hydrology,
    flood_risk: floodRisk,
    discharge_forecast: dischargeForecast,
    hydrological_performance: hydrologicalPerformance,
  };
}
