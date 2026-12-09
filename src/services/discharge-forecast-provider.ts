import 'server-only';

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { pool } from '@/lib/db';

const executeFile = promisify(execFile);
const projectRoot = process.cwd();
const modelDirectory = resolve(projectRoot, 'ml', 'models', 'discharge_forecasting');
const observationColumns = [
  'date',
  'station_id',
  'station_name',
  'waterlevel',
  'discharge',
  'rain',
  'T2M',
  'RH2M',
  'PS',
  'WS2M',
  'GWETTOP',
  'GWETROOT',
  'GWETPROF',
  'tmin',
  'tmax',
] as const;

export type DischargeForecastStatus =
  | 'PREDICTED'
  | 'INSUFFICIENT_HISTORY'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_STATION';

export interface DischargeForecastRequest {
  station_ids: string[];
  feature_date: string;
}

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

export interface DischargeForecastProviderResult {
  model_version: string;
  forecasts: DischargeForecastResult[];
}

export interface DischargeForecastProvider {
  getModelVersion(): string;
  forecastNextDay(
    request: DischargeForecastRequest,
  ): Promise<DischargeForecastProviderResult>;
}

interface RawObservation {
  date: string | Date;
  station_id: string;
  station_name: string | null;
  waterlevel: number | null;
  discharge: number | null;
  rain: number | null;
  T2M: number | null;
  RH2M: number | null;
  PS: number | null;
  WS2M: number | null;
  GWETTOP: number | null;
  GWETROOT: number | null;
  GWETPROF: number | null;
  tmin: number | null;
  tmax: number | null;
}

interface PythonForecast {
  station_id: string;
  station_name: string | null;
  feature_date: string;
  target_date: string;
  predicted_discharge: number | null;
  discharge_unit_status: string;
  model_version: string;
  prediction_status: string;
  status_reason: string | null;
}

interface PythonResponse {
  model_version: string;
  forecasts: PythonForecast[];
}

function pythonExecutable(): string {
  const configured = process.env.ML_PYTHON_EXECUTABLE?.trim();
  if (configured) return configured;
  return process.platform === 'win32'
    ? resolve(projectRoot, 'ml', '.venv', 'Scripts', 'python.exe')
    : resolve(projectRoot, 'ml', '.venv', 'bin', 'python');
}

function isoDate(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function nextDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? isoDate(value) : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

async function writeHistoryCsv(path: string, rows: RawObservation[]): Promise<void> {
  const lines = [
    observationColumns.map(csvCell).join(','),
    ...rows.map((row) => observationColumns.map((column) => csvCell(row[column])).join(',')),
  ];
  await fs.writeFile(path, `${lines.join('\n')}\n`, 'utf8');
}

function readModelVersion(): string {
  const metadataPath = join(modelDirectory, 'model_metadata.json');
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as {
    model_version?: unknown;
    discharge_unit_status?: unknown;
  };
  if (
    typeof metadata.model_version !== 'string'
    || !metadata.model_version
    || metadata.discharge_unit_status !== 'UNKNOWN'
  ) {
    throw new Error('Discharge model metadata is invalid or has an unsupported unit status.');
  }
  return metadata.model_version;
}

function emptyForecast(
  stationId: string,
  featureDate: string,
  modelVersion: string,
  status: DischargeForecastStatus,
  reason: string,
  stationName: string | null,
  latestObservationDate: string | null,
  historyObservationCount: number,
): DischargeForecastResult {
  return {
    station_id: stationId,
    station_name: stationName,
    feature_date: featureDate,
    target_date: nextDay(featureDate),
    predicted_discharge: null,
    discharge_unit_status: 'UNKNOWN',
    model_version: modelVersion,
    forecast_status: status,
    input_latest_observation_date: latestObservationDate,
    history_observation_count: historyObservationCount,
    status_reason: reason,
  };
}

function validatePythonForecast(
  row: PythonForecast,
  stationId: string,
  featureDate: string,
  modelVersion: string,
): DischargeForecastResult {
  const allowedStatuses: DischargeForecastStatus[] = [
    'PREDICTED',
    'INSUFFICIENT_HISTORY',
    'INVALID_INPUT',
    'UNSUPPORTED_STATION',
  ];
  if (
    row.station_id !== stationId
    || row.feature_date !== featureDate
    || row.target_date !== nextDay(featureDate)
    || row.model_version !== modelVersion
    || row.discharge_unit_status !== 'UNKNOWN'
    || !allowedStatuses.includes(row.prediction_status as DischargeForecastStatus)
    || (row.station_name !== null && typeof row.station_name !== 'string')
    || (row.status_reason !== null && typeof row.status_reason !== 'string')
  ) {
    throw new Error('Python discharge predictor returned an invalid forecast contract.');
  }
  if (
    row.prediction_status === 'PREDICTED'
    && (typeof row.predicted_discharge !== 'number'
      || !Number.isFinite(row.predicted_discharge)
      || row.predicted_discharge < 0)
  ) {
    throw new Error('Python discharge predictor returned an invalid predicted value.');
  }
  if (row.prediction_status !== 'PREDICTED' && row.predicted_discharge !== null) {
    throw new Error('Python discharge predictor returned a value for an unavailable forecast.');
  }
  return {
    station_id: stationId,
    station_name: row.station_name,
    feature_date: featureDate,
    target_date: row.target_date,
    predicted_discharge: row.predicted_discharge,
    discharge_unit_status: 'UNKNOWN',
    model_version: modelVersion,
    forecast_status: row.prediction_status as DischargeForecastStatus,
    input_latest_observation_date: featureDate,
    history_observation_count: 0,
    status_reason: row.status_reason,
  };
}

export const mlDischargeForecastProvider: DischargeForecastProvider = {
  getModelVersion() {
    return readModelVersion();
  },
  async forecastNextDay(request) {
    const modelVersion = readModelVersion();
    const rowsByStation = new Map<string, RawObservation[]>();
    const forecasts = new Map<string, DischargeForecastResult>();
    const inputRows: RawObservation[] = [];

    for (const stationId of request.station_ids) {
      const [resultRows] = await pool.execute(
        `SELECT ${observationColumns.map((column) => (
          column === 'date' ? '`date`' : `\`${column}\``
        )).join(', ')}
         FROM flood_data
         WHERE station_id = ? AND \`date\` <= ?
         ORDER BY \`date\` DESC, id DESC
         LIMIT 7`,
        [stationId, request.feature_date],
      );
      const descendingRows = (resultRows as RawObservation[]).map((row) => ({
        ...row,
        date: isoDate(row.date),
      }));
      const latest = descendingRows[0] ?? null;
      if (!latest) {
        forecasts.set(
          stationId,
          emptyForecast(
            stationId,
            request.feature_date,
            modelVersion,
            'INSUFFICIENT_HISTORY',
            'No station observations are available through the selected feature date.',
            null,
            null,
            0,
          ),
        );
        continue;
      }
      if (latest.date !== request.feature_date) {
        forecasts.set(
          stationId,
          emptyForecast(
            stationId,
            request.feature_date,
            modelVersion,
            'INVALID_INPUT',
            'No observation exists for the selected station on feature_date.',
            latest.station_name,
            latest.date,
            descendingRows.length,
          ),
        );
        continue;
      }

      const ascendingRows = descendingRows.reverse();
      rowsByStation.set(stationId, ascendingRows);
      inputRows.push(...ascendingRows);
    }

    if (inputRows.length > 0) {
      const temporaryDirectory = await fs.mkdtemp(join(tmpdir(), 'godavari-discharge-'));
      const inputPath = join(temporaryDirectory, 'history.csv');
      const outputPath = join(temporaryDirectory, 'forecasts.json');
      try {
        await writeHistoryCsv(inputPath, inputRows);
        await executeFile(
          pythonExecutable(),
          [
            '-m',
            'ml.discharge_forecasting.predict',
            '--input',
            inputPath,
            '--feature-date',
            request.feature_date,
            '--artifact-dir',
            modelDirectory,
            '--output',
            outputPath,
          ],
          {
            cwd: projectRoot,
            timeout: 120_000,
            maxBuffer: 2 * 1024 * 1024,
            windowsHide: true,
          },
        );
        const response = JSON.parse(await fs.readFile(outputPath, 'utf8')) as PythonResponse;
        if (
          response.model_version !== modelVersion
          || !Array.isArray(response.forecasts)
          || response.forecasts.length !== rowsByStation.size
        ) {
          throw new Error('Python discharge predictor returned an invalid response envelope.');
        }
        for (const stationId of rowsByStation.keys()) {
          const matches = response.forecasts.filter((row) => row.station_id === stationId);
          if (matches.length !== 1) {
            throw new Error(`Python predictor returned ${matches.length} rows for ${stationId}.`);
          }
          const validated = validatePythonForecast(
            matches[0],
            stationId,
            request.feature_date,
            modelVersion,
          );
          const stationRows = rowsByStation.get(stationId) ?? [];
          validated.input_latest_observation_date = isoDate(
            stationRows[stationRows.length - 1].date,
          );
          validated.history_observation_count = stationRows.length;
          forecasts.set(stationId, validated);
        }
      } finally {
        await fs.rm(temporaryDirectory, { recursive: true, force: true });
      }
    }

    const orderedForecasts = request.station_ids.map((stationId) => {
      const forecast = forecasts.get(stationId);
      if (!forecast) {
        throw new Error(`No discharge forecast status was produced for ${stationId}.`);
      }
      return forecast;
    });
    return { model_version: modelVersion, forecasts: orderedForecasts };
  },
};
