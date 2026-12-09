const DAY_MS = 24 * 60 * 60 * 1000;
const MINIMUM_HISTORICAL_DAYS = 365;
const THRESHOLD_METHOD =
  'nearest_rank_p90_p95_historical_max_with_distinct_tie_fallback_v1';

function dateText(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

function nearestRank(sortedValues, probability) {
  return sortedValues[Math.ceil(probability * sortedValues.length) - 1];
}

function mergeThresholdMetadata(existing, derived) {
  const updates = {
    stage_threshold_method: derived.method,
    stage_threshold_observation_count: derived.observation_count,
    stage_threshold_period_start: derived.period_start,
    stage_threshold_period_end: derived.period_end,
  };
  const fields = [
    ['rl_zero_gauge', 'rl_zero_gauge_provenance'],
    ['warning_level', 'warning_level_provenance'],
    ['danger_level', 'danger_level_provenance'],
    ['hfl', 'hfl_provenance'],
    ['hfl_date', 'hfl_date_provenance'],
  ];

  for (const [field, provenanceField] of fields) {
    const currentValue = existing?.[field];
    const currentProvenance = existing?.[provenanceField];
    if (
      currentProvenance === 'VERIFIED_EXISTING'
      || (
        currentValue !== null
        && currentValue !== undefined
        && currentProvenance !== 'PROJECT_DERIVED'
      )
    ) {
      continue;
    }
    updates[field] = derived[field];
    updates[provenanceField] = field === 'rl_zero_gauge'
      ? 'UNAVAILABLE'
      : derived.status;
  }
  return updates;
}

function deriveProjectThresholds(observations) {
  const validObservations = observations
    .filter((observation) =>
      observation.waterlevel !== null
      && observation.waterlevel !== undefined
      && observation.waterlevel !== ''
      && Number.isFinite(Number(observation.waterlevel)),
    )
    .map((observation) => ({
      date: dateText(observation.date),
      waterlevel: Number(observation.waterlevel),
    }))
    .filter((observation) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(observation.date)) return false;
      const parsed = new Date(`${observation.date}T00:00:00.000Z`);
      return Number.isFinite(parsed.getTime())
        && parsed.toISOString().slice(0, 10) === observation.date;
    })
    .sort((left, right) => left.date.localeCompare(right.date));
  const levels = validObservations
    .map((observation) => observation.waterlevel)
    .sort((left, right) => left - right);
  const uniqueLevels = [...new Set(levels)];
  const periodStart = validObservations[0]?.date ?? null;
  const periodEnd = validObservations[validObservations.length - 1]?.date ?? null;
  const spanDays = periodStart && periodEnd
    ? (Date.parse(`${periodEnd}T00:00:00Z`) - Date.parse(`${periodStart}T00:00:00Z`))
      / DAY_MS
    : 0;
  const unavailable = {
    status: 'UNAVAILABLE',
    method: null,
    observation_count: levels.length,
    period_start: periodStart,
    period_end: periodEnd,
    rl_zero_gauge: null,
    warning_level: null,
    danger_level: null,
    hfl: null,
    hfl_date: null,
  };

  if (
    levels.length < MINIMUM_HISTORICAL_DAYS
    || spanDays < MINIMUM_HISTORICAL_DAYS
    || uniqueLevels.length < 2
  ) {
    return unavailable;
  }

  const hfl = levels[levels.length - 1];
  let warningLevel = nearestRank(levels, 0.90);
  let dangerLevel = nearestRank(levels, 0.95);
  if (warningLevel >= dangerLevel) {
    warningLevel = uniqueLevels.filter((value) => value < dangerLevel).at(-1) ?? null;
  }
  if (
    warningLevel === null
    || dangerLevel === null
    || !(warningLevel < dangerLevel && dangerLevel <= hfl)
  ) {
    return unavailable;
  }

  const hflDate = validObservations.find((observation) =>
    observation.waterlevel === hfl,
  )?.date ?? null;

  return {
    status: 'PROJECT_DERIVED',
    method: THRESHOLD_METHOD,
    observation_count: levels.length,
    period_start: periodStart,
    period_end: periodEnd,
    rl_zero_gauge: null,
    warning_level: warningLevel,
    danger_level: dangerLevel,
    hfl,
    hfl_date: hflDate,
  };
}

module.exports = {
  MINIMUM_HISTORICAL_DAYS,
  THRESHOLD_METHOD,
  deriveProjectThresholds,
  mergeThresholdMetadata,
};
