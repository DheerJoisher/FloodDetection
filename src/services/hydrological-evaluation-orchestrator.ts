import 'server-only';

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ResultSetHeader } from 'mysql2';

import { pool } from '@/lib/db';

const executeFile = promisify(execFile);

function pythonExecutable(): string {
  const configured = process.env.ML_PYTHON_EXECUTABLE?.trim();
  if (configured) return configured;
  return process.platform === 'win32'
    ? resolve(process.cwd(), 'ml', '.venv', 'Scripts', 'python.exe')
    : resolve(process.cwd(), 'ml', '.venv', 'bin', 'python');
}

function isoDate(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

interface EvaluationResponse {
  metric_definition_version: string;
  minimum_pair_count: number;
  total_forecast_pairs: number;
  valid_sample_count: number;
  excluded_pair_count: number;
  exclusion_counts: Record<string, number>;
  overall_status: string;
  overall_reason: string | null;
  overall: Record<string, number | null>;
  station_count: number;
  stations: Array<{
    station_id: string;
    valid_sample_count: number;
    status: string;
    reason: string | null;
    kge_prime: number | null;
    pearson_r: number | null;
    bias_ratio: number | null;
    variability_ratio: number | null;
    nse: number | null;
    jsd: number | null;
    jdkge: number | null;
    mae: number | null;
    rmse: number | null;
  }>;
}

export interface HydrologicalEvaluationSummary {
  evaluation_id: number;
  model_version: string;
  forecast_horizon: 'T+1';
  evaluation_start_date: string | null;
  evaluation_end_date: string | null;
  metric_definition_version: string;
  status: 'COMPLETED' | 'NO_FORECASTS' | 'COMPLETED_WITH_ERRORS';
  valid_sample_count: number;
  station_count: number;
  total_forecast_pairs: number;
  excluded_pair_count: number;
  exclusion_summary: Record<string, number>;
  overall: Record<string, number | null>;
  stations: EvaluationResponse['stations'];
}

export async function runHydrologicalEvaluation(): Promise<HydrologicalEvaluationSummary> {
  const [forecastRows] = await pool.execute(
    `SELECT df.station_id, df.feature_date, df.target_date,
      df.predicted_discharge, df.model_version, fd.discharge AS observed_discharge
     FROM discharge_forecasts df
     LEFT JOIN flood_data fd
       ON fd.station_id = df.station_id AND fd.\`date\` = df.target_date
     WHERE df.forecast_status = 'PREDICTED'
       AND df.predicted_discharge IS NOT NULL
     ORDER BY df.target_date ASC, df.station_id ASC`,
  );

  const rows = forecastRows as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    throw new Error('No persisted predicted discharge forecasts are available to evaluate.');
  }

  const modelVersions = new Set(rows.map((row) => String(row.model_version)));
  if (modelVersions.size !== 1) {
    throw new Error('Persisted forecast evaluation requires one model version.');
  }
  const modelVersion = [...modelVersions][0];
  const [stationRows] = await pool.execute(
    'SELECT station_id FROM station_metadata ORDER BY station_id',
  );
  const stationIds = (stationRows as Array<{ station_id: string }>).map((row) => row.station_id);
  const pairs = rows.map((row) => ({
    station_id: String(row.station_id),
    target_date: isoDate(row.target_date as string | Date),
    predicted_discharge: typeof row.predicted_discharge === 'number'
      ? row.predicted_discharge
      : null,
    observed_discharge: typeof row.observed_discharge === 'number'
      ? row.observed_discharge
      : null,
  }));
  const dates = pairs.map((pair) => pair.target_date).sort();
  const evaluationStart = dates[0] ?? null;
  const evaluationEnd = dates[dates.length - 1] ?? null;

  const tempDirectory = await fs.mkdtemp(join(tmpdir(), 'godavari-hydrology-eval-'));
  const inputPath = join(tempDirectory, 'pairs.json');
  const outputPath = join(tempDirectory, 'evaluation.json');
  try {
    await fs.writeFile(
      inputPath,
      JSON.stringify({ station_ids: stationIds, pairs }),
      'utf8',
    );
    await executeFile(
      pythonExecutable(),
      [
        '-m',
        'ml.discharge_forecasting.evaluation',
        '--input',
        inputPath,
        '--output',
        outputPath,
      ],
      {
        cwd: process.cwd(),
        timeout: 120_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      },
    );
    const evaluation = JSON.parse(
      await fs.readFile(outputPath, 'utf8'),
    ) as EvaluationResponse;

    const connection = await pool.getConnection();
    let evaluationId = 0;
    try {
      await connection.beginTransaction();
      const [insertResult] = await connection.execute(
        `INSERT INTO hydrological_evaluation_runs (
          model_version, forecast_horizon, evaluation_start_date, evaluation_end_date,
          metric_definition_version, status, started_at, completed_at,
          valid_sample_count, station_count, total_forecast_pairs, excluded_pair_count,
          exclusion_summary, overall_mae, overall_rmse, overall_kge_prime,
          overall_pearson_r, overall_bias_ratio, overall_variability_ratio,
          overall_nse, overall_jsd, overall_jdkge, error_summary
        ) VALUES (?, 'T+1', ?, ?, ?, 'COMPLETED', CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          modelVersion,
          evaluationStart,
          evaluationEnd,
          evaluation.metric_definition_version,
          evaluation.valid_sample_count,
          evaluation.station_count,
          evaluation.total_forecast_pairs,
          evaluation.excluded_pair_count,
          JSON.stringify(evaluation.exclusion_counts),
          evaluation.overall.mae,
          evaluation.overall.rmse,
          evaluation.overall.kge_prime,
          evaluation.overall.pearson_r,
          evaluation.overall.bias_ratio,
          evaluation.overall.variability_ratio,
          evaluation.overall.nse,
          evaluation.overall.jsd,
          evaluation.overall.jdkge,
        ],
      );
      evaluationId = (insertResult as ResultSetHeader).insertId;
      if (!Number.isSafeInteger(evaluationId) || evaluationId <= 0) {
        throw new Error('Database did not return a valid hydrological evaluation ID.');
      }
      await connection.execute(
        'DELETE FROM hydrological_station_metrics WHERE evaluation_id = ?',
        [evaluationId],
      );
      for (const station of evaluation.stations) {
        await connection.execute(
          `INSERT INTO hydrological_station_metrics (
            evaluation_id, station_id, valid_sample_count, kge_prime,
            pearson_r, bias_ratio, variability_ratio, nse, jsd, jdkge,
            mae, rmse, status, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            evaluationId,
            station.station_id,
            station.valid_sample_count,
            station.kge_prime,
            station.pearson_r,
            station.bias_ratio,
            station.variability_ratio,
            station.nse,
            station.jsd,
            station.jdkge,
            station.mae,
            station.rmse,
            station.status,
            station.reason,
          ],
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return {
      evaluation_id: evaluationId,
      model_version: modelVersion,
      forecast_horizon: 'T+1',
      evaluation_start_date: evaluationStart,
      evaluation_end_date: evaluationEnd,
      metric_definition_version: evaluation.metric_definition_version,
      status: evaluation.excluded_pair_count > 0
        ? 'COMPLETED_WITH_ERRORS'
        : 'COMPLETED',
      valid_sample_count: evaluation.valid_sample_count,
      station_count: evaluation.station_count,
      total_forecast_pairs: evaluation.total_forecast_pairs,
      excluded_pair_count: evaluation.excluded_pair_count,
      exclusion_summary: evaluation.exclusion_counts,
      overall: evaluation.overall,
      stations: evaluation.stations,
    };
  } finally {
    await fs.rm(tempDirectory, { recursive: true, force: true });
  }
}
