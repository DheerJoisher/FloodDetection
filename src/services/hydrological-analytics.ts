import 'server-only';

import { pool } from '@/lib/db';

type ObservationValue = number | string | null;
type Trend = 'RISING' | 'FALLING' | 'STABLE' | 'INSUFFICIENT_DATA';
type ValueStatus = 'AVAILABLE' | 'MISSING_VALUE' | 'INVALID_VALUE';

interface Observation {
  date: string | Date;
  waterlevel: ObservationValue;
  discharge: ObservationValue;
  rain: ObservationValue;
}

interface StationThresholds {
  warning_level: ObservationValue;
  danger_level: ObservationValue;
  hfl: ObservationValue;
}

interface NumericValue {
  value: number | null;
  status: ValueStatus;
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
  trend: Trend;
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

export interface HydrologicalAnalytics {
  station_id: string;
  observation_date: string | null;
  station_metadata_status: 'AVAILABLE' | 'MISSING_STATION_METADATA';
  water_level: HydrologicalMetric;
  discharge: HydrologicalMetric;
  rainfall: {
    daily: number | null;
    daily_status: ValueStatus | 'MISSING_OBSERVATION';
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

interface DatedObservation extends Observation {
  normalized_date: string;
  source_order: number;
}

const numericFields = ['waterlevel', 'discharge', 'rain'] as const;

function normalizedDate(value: string | Date): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
  }
  const date = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
    ? date
    : null;
}

function numericValue(value: unknown): NumericValue {
  if (value === null || value === undefined) {
    return { value: null, status: 'MISSING_VALUE' };
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    return { value: null, status: 'INVALID_VALUE' };
  }
  if (typeof value === 'string' && value.trim() === '') {
    return { value: null, status: 'INVALID_VALUE' };
  }
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number)
    ? { value: number, status: 'AVAILABLE' }
    : { value: null, status: 'INVALID_VALUE' };
}

function addDays(date: string, offset: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function daysBetween(earlier: string, later: string): number {
  return (
    Date.parse(`${later}T00:00:00.000Z`) - Date.parse(`${earlier}T00:00:00.000Z`)
  ) / 86400000;
}

function findGaps(dates: string[]): HydrologicalAnalytics['data_quality']['gaps'] {
  const uniqueDates = [...new Set(dates)].sort();
  const gaps: HydrologicalAnalytics['data_quality']['gaps'] = [];
  for (let index = 1; index < uniqueDates.length; index += 1) {
    const fromDate = uniqueDates[index - 1];
    const toDate = uniqueDates[index];
    const missingDays = daysBetween(fromDate, toDate) - 1;
    if (missingDays > 0) {
      gaps.push({
        from_date: fromDate,
        to_date: toDate,
        missing_days: missingDays,
      });
    }
  }
  return gaps;
}

function metricAnalytics(
  observations: DatedObservation[],
  latestDate: string | null,
  field: 'waterlevel' | 'discharge',
): HydrologicalMetric {
  const currentRow = latestDate
    ? observations.find((observation) => observation.normalized_date === latestDate) ?? null
    : null;
  const currentValue = currentRow ? numericValue(currentRow[field]) : null;
  let previousRow: DatedObservation | null = null;
  let previousValue: NumericValue | null = null;

  if (latestDate) {
    const previousRows = observations
      .filter((observation) => observation.normalized_date < latestDate)
      .reverse();
    for (const observation of previousRows) {
      const parsed = numericValue(observation[field]);
      if (parsed.status === 'AVAILABLE') {
        previousRow = observation;
        previousValue = parsed;
        break;
      }
    }
  }

  let currentStatus: HydrologicalMetric['current_status'];
  let trendStatus: HydrologicalMetric['trend_status'];
  let reason: string | null = null;
  if (!latestDate) {
    currentStatus = 'MISSING_OBSERVATION';
    trendStatus = 'INSUFFICIENT_DATA';
    reason = 'NO_OBSERVATIONS_FOR_STATION';
  } else if (currentValue?.status === 'INVALID_VALUE') {
    currentStatus = 'INVALID_VALUE';
    trendStatus = 'MISSING_CURRENT_VALUE';
    reason = 'CURRENT_VALUE_IS_NOT_FINITE_NUMERIC_DATA';
  } else if (currentValue?.status !== 'AVAILABLE') {
    currentStatus = 'MISSING_VALUE';
    trendStatus = 'MISSING_CURRENT_VALUE';
    reason = 'CURRENT_VALUE_MISSING_ON_LATEST_OBSERVATION_DATE';
  } else if (!previousRow || !previousValue) {
    currentStatus = 'AVAILABLE';
    trendStatus = 'MISSING_PREVIOUS_OBSERVATION';
    reason = 'NO_EARLIER_VALID_OBSERVATION_FOR_METRIC';
  } else {
    currentStatus = 'AVAILABLE';
    trendStatus = 'AVAILABLE';
  }

  const current = currentValue?.value ?? null;
  const previous = previousValue?.value ?? null;
  const change = current !== null && previous !== null ? current - previous : null;
  const daysSincePrevious = previousRow && latestDate
    ? daysBetween(previousRow.normalized_date, latestDate)
    : null;
  const trend: Trend = change === null
    ? 'INSUFFICIENT_DATA'
    : change > 0
      ? 'RISING'
      : change < 0
        ? 'FALLING'
        : 'STABLE';
  const changePercentStatus = change === null
    ? 'INSUFFICIENT_DATA'
    : previous === 0
      ? 'ZERO_BASELINE'
      : 'AVAILABLE';

  return {
    current,
    current_date: latestDate,
    previous,
    previous_date: previousRow?.normalized_date ?? null,
    days_since_previous: daysSincePrevious,
    previous_is_consecutive: daysSincePrevious === null ? null : daysSincePrevious === 1,
    change,
    change_percent:
      change === null || previous === null || previous === 0
        ? null
        : (change / previous) * 100,
    change_percent_status: changePercentStatus,
    trend,
    current_status: currentStatus,
    trend_status: trendStatus,
    reason,
  };
}

function rainfallWindow(
  latestDate: string | null,
  observationByDate: Map<string, DatedObservation>,
  length: 3 | 7,
): RainfallWindow {
  if (!latestDate) {
    return {
      value: null,
      status: 'MISSING_OBSERVATION',
      start_date: null,
      end_date: null,
      missing_dates: [],
      missing_values: [],
      reason: 'NO_OBSERVATIONS_FOR_STATION',
    };
  }

  const startDate = addDays(latestDate, -(length - 1));
  const expectedDates = Array.from({ length }, (_, index) => addDays(startDate, index));
  const missingDates: string[] = [];
  const missingValues: string[] = [];
  const invalidValues: string[] = [];
  const rainfallValues: number[] = [];

  for (const date of expectedDates) {
    const observation = observationByDate.get(date);
    if (!observation) {
      missingDates.push(date);
      continue;
    }
    const parsed = numericValue(observation.rain);
    if (parsed.status === 'MISSING_VALUE') missingValues.push(date);
    else if (parsed.status === 'INVALID_VALUE') invalidValues.push(date);
    else if (parsed.value !== null) rainfallValues.push(parsed.value);
  }

  let status: RainfallWindow['status'] = 'AVAILABLE';
  let reason: string | null = null;
  if (invalidValues.length > 0) {
    status = 'INVALID_VALUE';
    reason = 'WINDOW_CONTAINS_NON_FINITE_RAINFALL';
  } else if (missingDates.length > 0) {
    status = 'DATE_GAP';
    reason = 'WINDOW_IS_MISSING_CALENDAR_DATE_OBSERVATIONS';
  } else if (missingValues.length > 0) {
    status = 'MISSING_VALUE';
    reason = 'WINDOW_CONTAINS_MISSING_RAINFALL_VALUES';
  }

  return {
    value: status === 'AVAILABLE'
      ? rainfallValues.reduce((sum, value) => sum + value, 0)
      : null,
    status,
    start_date: startDate,
    end_date: latestDate,
    missing_dates: missingDates,
    missing_values: missingValues,
    reason,
  };
}

function stageAnalytics(
  waterLevel: HydrologicalMetric,
  thresholds: StationThresholds | null,
): HydrologicalAnalytics['stage'] {
  const warning = numericValue(thresholds?.warning_level);
  const danger = numericValue(thresholds?.danger_level);
  const hfl = numericValue(thresholds?.hfl);
  const values = [warning, danger, hfl];
  const thresholdValues = values.map((entry) => entry.value);
  let thresholdStatus: HydrologicalAnalytics['stage']['threshold_status'] = 'AVAILABLE';
  let reason: string | null = null;

  if (!thresholds) {
    thresholdStatus = 'MISSING_STATION_METADATA';
    reason = 'STATION_METADATA_NOT_FOUND';
  } else if (values.some((entry) => entry.status === 'MISSING_VALUE')) {
    thresholdStatus = 'MISSING_THRESHOLDS';
    reason = 'ONE_OR_MORE_STAGE_THRESHOLDS_ARE_UNAVAILABLE';
  } else if (
    values.some((entry) => entry.status === 'INVALID_VALUE')
    || thresholdValues[0] === null
    || thresholdValues[1] === null
    || thresholdValues[2] === null
    || !(thresholdValues[0] < thresholdValues[1] && thresholdValues[1] <= thresholdValues[2])
  ) {
    thresholdStatus = 'INVALID_THRESHOLDS';
    reason = 'STAGE_THRESHOLDS_ARE_NOT_VALID_OR_ORDERED';
  }

  const [warningLevel, dangerLevel, hflLevel] = thresholdValues;
  if (waterLevel.current === null) {
    return {
      status: 'INSUFFICIENT_DATA',
      threshold_status: thresholdStatus,
      warning_level: warningLevel,
      danger_level: dangerLevel,
      hfl: hflLevel,
      distance_to_warning: null,
      distance_to_danger: null,
      distance_to_hfl: null,
      warning_to_danger_interval_percent: null,
      reason: waterLevel.reason ?? 'CURRENT_WATER_LEVEL_UNAVAILABLE',
    };
  }
  if (
    thresholdStatus !== 'AVAILABLE'
    || warningLevel === null
    || dangerLevel === null
    || hflLevel === null
  ) {
    return {
      status: 'INSUFFICIENT_DATA',
      threshold_status: thresholdStatus,
      warning_level: warningLevel,
      danger_level: dangerLevel,
      hfl: hflLevel,
      distance_to_warning: null,
      distance_to_danger: null,
      distance_to_hfl: null,
      warning_to_danger_interval_percent: null,
      reason,
    };
  }

  const current = waterLevel.current;
  return {
    status: current >= hflLevel
      ? 'AT_OR_ABOVE_HFL'
      : current >= dangerLevel
        ? 'ABOVE_DANGER'
        : current >= warningLevel
          ? 'ABOVE_WARNING'
          : 'BELOW_WARNING',
    threshold_status: 'AVAILABLE',
    warning_level: warningLevel,
    danger_level: dangerLevel,
    hfl: hflLevel,
    distance_to_warning: current - warningLevel,
    distance_to_danger: current - dangerLevel,
    distance_to_hfl: current - hflLevel,
    warning_to_danger_interval_percent:
      ((current - warningLevel) / (dangerLevel - warningLevel)) * 100,
    reason: null,
  };
}

export function calculateStationHydrologicalAnalytics(
  stationId: string,
  rawObservations: Observation[],
  thresholds: StationThresholds | null,
): HydrologicalAnalytics {
  let invalidObservationDates = 0;
  const observations: DatedObservation[] = [];
  for (const [sourceOrder, observation] of rawObservations.entries()) {
    const date = normalizedDate(observation.date);
    if (!date) {
      invalidObservationDates += 1;
      continue;
    }
    observations.push({
      ...observation,
      normalized_date: date,
      source_order: sourceOrder,
    });
  }
  observations.sort((left, right) =>
    left.normalized_date.localeCompare(right.normalized_date)
    || left.source_order - right.source_order,
  );

  const observationByDate = new Map<string, DatedObservation>();
  for (const observation of observations) {
    observationByDate.set(observation.normalized_date, observation);
  }
  const uniqueDates = [...observationByDate.keys()].sort();
  const observationDate = uniqueDates[uniqueDates.length - 1] ?? null;
  const waterLevel = metricAnalytics(observations, observationDate, 'waterlevel');
  const discharge = metricAnalytics(observations, observationDate, 'discharge');
  const latestObservation = observationDate
    ? observationByDate.get(observationDate) ?? null
    : null;
  const dailyRainfall = latestObservation
    ? numericValue(latestObservation.rain)
    : null;
  const threeDayRainfall = rainfallWindow(observationDate, observationByDate, 3);
  const sevenDayRainfall = rainfallWindow(observationDate, observationByDate, 7);
  const stage = stageAnalytics(waterLevel, thresholds);
  const invalidNumericValues: HydrologicalAnalytics['data_quality']['invalid_numeric_values'] = [];
  for (const observation of observations) {
    for (const field of numericFields) {
      if (numericValue(observation[field]).status === 'INVALID_VALUE') {
        invalidNumericValues.push({ date: observation.normalized_date, field });
      }
    }
  }
  const gaps = findGaps(uniqueDates);
  const reasons = new Set<string>();

  if (!thresholds) reasons.add('MISSING_STATION_METADATA');
  if (!observationDate) reasons.add('MISSING_OBSERVATION');
  if (invalidObservationDates > 0) reasons.add('INVALID_OBSERVATION_DATE');
  if (invalidNumericValues.length > 0) reasons.add('INVALID_NUMERIC_VALUE');
  if (gaps.length > 0) reasons.add('OBSERVATION_DATE_GAPS');
  if (waterLevel.current_status !== 'AVAILABLE' || waterLevel.trend_status !== 'AVAILABLE') {
    reasons.add(waterLevel.reason ?? waterLevel.current_status);
  }
  if (discharge.current_status !== 'AVAILABLE' || discharge.trend_status !== 'AVAILABLE') {
    reasons.add(discharge.reason ?? discharge.current_status);
  }
  if (dailyRainfall?.status !== 'AVAILABLE') {
    reasons.add(dailyRainfall?.status === 'INVALID_VALUE'
      ? 'LATEST_RAINFALL_INVALID'
      : 'LATEST_RAINFALL_MISSING');
  }
  if (threeDayRainfall.status !== 'AVAILABLE') {
    reasons.add(`THREE_DAY_RAINFALL_${threeDayRainfall.status}`);
  }
  if (sevenDayRainfall.status !== 'AVAILABLE') {
    reasons.add(`SEVEN_DAY_RAINFALL_${sevenDayRainfall.status}`);
  }
  if (stage.threshold_status !== 'AVAILABLE') reasons.add(stage.reason ?? stage.threshold_status);
  if (stage.status === 'INSUFFICIENT_DATA') reasons.add(stage.reason ?? stage.status);

  return {
    station_id: stationId,
    observation_date: observationDate,
    station_metadata_status: thresholds ? 'AVAILABLE' : 'MISSING_STATION_METADATA',
    water_level: waterLevel,
    discharge,
    rainfall: {
      daily: dailyRainfall?.value ?? null,
      daily_status: dailyRainfall?.status ?? 'MISSING_OBSERVATION',
      three_day: threeDayRainfall,
      seven_day: sevenDayRainfall,
    },
    stage,
    data_quality: {
      overall_status: !observationDate
        ? 'INSUFFICIENT_DATA'
        : reasons.size > 0
          ? 'PARTIAL'
          : 'COMPLETE',
      observation_status: observationDate ? 'AVAILABLE' : 'MISSING_OBSERVATION',
      invalid_observation_dates: invalidObservationDates,
      invalid_numeric_values: invalidNumericValues,
      gaps,
      reasons: [...reasons],
    },
  };
}

export async function getStationHydrologicalAnalytics(
  stationId: string,
): Promise<HydrologicalAnalytics> {
  const [observationRows, metadataRows] = await Promise.all([
    pool.execute(
      `SELECT \`date\`, waterlevel, discharge, rain
       FROM flood_data
       WHERE station_id = ?
       ORDER BY \`date\` ASC, id ASC`,
      [stationId],
    ),
    pool.execute(
      `SELECT warning_level, danger_level, hfl
       FROM station_metadata
       WHERE station_id = ?
       LIMIT 1`,
      [stationId],
    ),
  ]);
  const observations = observationRows[0] as Observation[];
  const thresholds = (metadataRows[0] as StationThresholds[])[0] ?? null;
  return calculateStationHydrologicalAnalytics(stationId, observations, thresholds);
}
