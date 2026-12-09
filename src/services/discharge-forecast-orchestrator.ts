import 'server-only';

import type { ResultSetHeader } from 'mysql2';

import { pool } from '@/lib/db';
import {
  mlDischargeForecastProvider,
  type DischargeForecastProvider,
  type DischargeForecastResult,
} from './discharge-forecast-provider';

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

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function nextDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

async function beginRun(
  featureDate: string,
  targetDate: string,
  modelVersion: string,
  stationCount: number,
): Promise<number> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [insertResult] = await connection.execute(
      `INSERT INTO discharge_forecast_runs (
        feature_date, target_date, started_at, completed_at, status, model_version,
        configured_station_count, successful_forecast_count,
        insufficient_history_count, failure_count, error_summary
      ) VALUES (?, ?, CURRENT_TIMESTAMP, NULL, 'RUNNING', ?, ?, 0, 0, 0, NULL)
      ON DUPLICATE KEY UPDATE
        run_id = LAST_INSERT_ID(run_id),
        target_date = VALUES(target_date),
        started_at = CURRENT_TIMESTAMP,
        completed_at = NULL,
        status = 'RUNNING',
        configured_station_count = VALUES(configured_station_count),
        successful_forecast_count = 0,
        insufficient_history_count = 0,
        failure_count = 0,
        error_summary = NULL`,
      [featureDate, targetDate, modelVersion, stationCount],
    );
    const runId = (insertResult as ResultSetHeader).insertId;
    if (!Number.isSafeInteger(runId) || runId <= 0) {
      throw new Error('Database did not return a valid discharge forecast run ID.');
    }
    await connection.execute('DELETE FROM discharge_forecasts WHERE run_id = ?', [runId]);
    await connection.commit();
    return runId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function validateProviderResults(
  results: DischargeForecastResult[],
  stationIds: string[],
  featureDate: string,
  targetDate: string,
  modelVersion: string,
): void {
  if (results.length !== stationIds.length) {
    throw new Error('Discharge forecast provider returned an incomplete station set.');
  }
  const expected = new Set(stationIds);
  const actual = new Set<string>();
  for (const result of results) {
    if (
      !expected.has(result.station_id)
      || actual.has(result.station_id)
      || result.feature_date !== featureDate
      || result.target_date !== targetDate
      || result.model_version !== modelVersion
      || result.discharge_unit_status !== 'UNKNOWN'
    ) {
      throw new Error('Discharge forecast provider returned an invalid station/date contract.');
    }
    actual.add(result.station_id);
    if (
      result.forecast_status === 'PREDICTED'
      && (typeof result.predicted_discharge !== 'number'
        || !Number.isFinite(result.predicted_discharge)
        || result.predicted_discharge < 0)
    ) {
      throw new Error(`Discharge forecast for ${result.station_id} contains an invalid value.`);
    }
    if (result.forecast_status !== 'PREDICTED' && result.predicted_discharge !== null) {
      throw new Error(`Unavailable forecast for ${result.station_id} contains a value.`);
    }
  }
}

async function persistResults(
  runId: number,
  featureDate: string,
  targetDate: string,
  modelVersion: string,
  stationCount: number,
  results: DischargeForecastResult[],
): Promise<Omit<DischargeForecastRunSummary, 'results'>> {
  const successfulCount = results.filter(
    (result) => result.forecast_status === 'PREDICTED',
  ).length;
  const insufficientCount = results.filter(
    (result) => result.forecast_status === 'INSUFFICIENT_HISTORY',
  ).length;
  const failureCount = results.filter(
    (result) => result.forecast_status === 'INVALID_INPUT'
      || result.forecast_status === 'UNSUPPORTED_STATION',
  ).length;
  const status = failureCount > 0
    ? 'COMPLETED_WITH_ERRORS'
    : insufficientCount > 0
      ? 'PARTIAL'
      : 'COMPLETED';
  const errorSummary = failureCount > 0
    ? `${failureCount} station forecast(s) returned an invalid or unsupported status.`
    : null;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const result of results) {
      await connection.execute(
        `INSERT INTO discharge_forecasts (
          station_id, feature_date, target_date, predicted_discharge,
          discharge_unit_status, forecast_status, model_version,
          input_latest_observation_date, history_observation_count,
          status_reason, run_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          target_date = VALUES(target_date),
          predicted_discharge = VALUES(predicted_discharge),
          discharge_unit_status = VALUES(discharge_unit_status),
          forecast_status = VALUES(forecast_status),
          input_latest_observation_date = VALUES(input_latest_observation_date),
          history_observation_count = VALUES(history_observation_count),
          status_reason = VALUES(status_reason),
          run_id = VALUES(run_id),
          generated_at = CURRENT_TIMESTAMP`,
        [
          result.station_id,
          featureDate,
          targetDate,
          result.predicted_discharge,
          result.discharge_unit_status,
          result.forecast_status,
          modelVersion,
          result.input_latest_observation_date,
          result.history_observation_count,
          result.status_reason,
          runId,
        ],
      );
    }
    await connection.execute(
      `UPDATE discharge_forecast_runs
       SET target_date = ?, status = ?, configured_station_count = ?,
           successful_forecast_count = ?, insufficient_history_count = ?,
           failure_count = ?, error_summary = ?, completed_at = CURRENT_TIMESTAMP
       WHERE run_id = ?`,
      [
        targetDate,
        status,
        stationCount,
        successfulCount,
        insufficientCount,
        failureCount,
        errorSummary,
        runId,
      ],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  return {
    run_id: runId,
    feature_date: featureDate,
    target_date: targetDate,
    status,
    model_version: modelVersion,
    configured_station_count: stationCount,
    successful_forecast_count: successfulCount,
    insufficient_history_count: insufficientCount,
    failure_count: failureCount,
  };
}

export async function runDischargeForecastOrchestration(
  requestedFeatureDate?: string,
  provider: DischargeForecastProvider = mlDischargeForecastProvider,
): Promise<DischargeForecastRunSummary> {
  const [latestRows] = await pool.execute(
    'SELECT MAX(`date`) AS latest_date FROM flood_data',
  );
  const latestDateValue = (latestRows as Array<{ latest_date: string | Date | null }>)[0]
    ?.latest_date;
  if (!latestDateValue) {
    throw new Error('No observation data exists; discharge forecasting cannot run.');
  }
  const latestDate = latestDateValue instanceof Date
    ? latestDateValue.toISOString().slice(0, 10)
    : String(latestDateValue).slice(0, 10);
  const featureDate = requestedFeatureDate ?? latestDate;
  if (!isValidDate(featureDate) || featureDate > latestDate) {
    throw new Error('Requested feature_date must be a valid date no later than the latest observation.');
  }

  const [dateRows] = await pool.execute(
    'SELECT COUNT(*) AS observation_count FROM flood_data WHERE `date` = ?',
    [featureDate],
  );
  if (Number((dateRows as Array<{ observation_count: number }>)[0]?.observation_count ?? 0) === 0) {
    throw new Error('No observations exist for the requested feature_date.');
  }

  const [stationRows] = await pool.execute(
    `SELECT station_id
     FROM station_metadata
     ORDER BY station_id ASC`,
  );
  const stationIds = (stationRows as Array<{ station_id: string }>).map(
    (row) => String(row.station_id),
  );
  if (stationIds.length === 0 || new Set(stationIds).size !== stationIds.length) {
    throw new Error('Configured station metadata is empty or contains duplicate station IDs.');
  }

  const targetDate = nextDay(featureDate);
  const modelVersion = provider.getModelVersion();
  const runId = await beginRun(featureDate, targetDate, modelVersion, stationIds.length);
  try {
    const providerResult = await provider.forecastNextDay({
      station_ids: stationIds,
      feature_date: featureDate,
    });
    if (providerResult.model_version !== modelVersion) {
      throw new Error('Discharge model version changed while the forecast run was executing.');
    }
    validateProviderResults(
      providerResult.forecasts,
      stationIds,
      featureDate,
      targetDate,
      modelVersion,
    );
    const summary = await persistResults(
      runId,
      featureDate,
      targetDate,
      modelVersion,
      stationIds.length,
      providerResult.forecasts,
    );
    return { ...summary, results: providerResult.forecasts };
  } catch (error) {
    try {
      await pool.execute(
        `UPDATE discharge_forecast_runs
         SET status = 'FAILED', completed_at = CURRENT_TIMESTAMP,
             error_summary = 'Discharge forecast execution failed.'
         WHERE run_id = ?`,
        [runId],
      );
    } catch (statusError) {
      throw new AggregateError(
        [error, statusError],
        'Forecast execution failed and its run status could not be recorded.',
      );
    }
    throw error;
  }
}
