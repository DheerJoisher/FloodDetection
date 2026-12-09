const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const sourceRoot = path.resolve(__dirname, '..');
let databaseObservations = [];
let databaseThresholds = null;
const databaseQueries = [];

function loadTypeScript(relativePath, replacements = {}) {
  const filename = path.join(sourceRoot, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = (name) => Object.hasOwn(replacements, name)
    ? replacements[name]
    : originalRequire(name);
  loaded._compile(compiled, filename);
  return loaded.exports;
}

const pool = {
  async execute(statement, parameters) {
    databaseQueries.push({ statement, parameters });
    if (statement.includes('FROM flood_data')) return [databaseObservations, []];
    if (statement.includes('FROM station_metadata')) {
      return [databaseThresholds ? [databaseThresholds] : [], []];
    }
    throw new Error(`Unexpected SQL in analytics service: ${statement}`);
  },
};

const {
  calculateStationHydrologicalAnalytics,
  getStationHydrologicalAnalytics,
} = loadTypeScript('src/services/hydrological-analytics.ts', {
  'server-only': {},
  '@/lib/db': { pool },
});

function observation(date, overrides = {}) {
  return {
    date,
    waterlevel: 10,
    discharge: 100,
    rain: 1,
    ...overrides,
  };
}

function dailyObservations(startDate, count) {
  const firstDate = new Date(`${startDate}T00:00:00.000Z`);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(firstDate);
    date.setUTCDate(date.getUTCDate() + index);
    return observation(date.toISOString().slice(0, 10), {
      waterlevel: 10 + index,
      discharge: 100 + index,
      rain: index + 1,
    });
  });
}

function thresholds(overrides = {}) {
  return {
    warning_level: 12,
    danger_level: 14,
    hfl: 20,
    ...overrides,
  };
}

function calculate(observations, stageThresholds = thresholds()) {
  return calculateStationHydrologicalAnalytics('Station 1', observations, stageThresholds);
}

test('latest stored observation drives metrics and rainfall windows', () => {
  const result = calculate(dailyObservations('2024-01-01', 10));

  assert.equal(result.observation_date, '2024-01-10');
  assert.equal(result.water_level.current, 19);
  assert.equal(result.water_level.previous, 18);
  assert.equal(result.water_level.change, 1);
  assert.equal(result.water_level.trend, 'RISING');
  assert.equal(result.discharge.current, 109);
  assert.equal(result.rainfall.daily, 10);
  assert.equal(result.rainfall.three_day.value, 27);
  assert.equal(result.rainfall.three_day.start_date, '2024-01-08');
  assert.equal(result.rainfall.seven_day.value, 49);
  assert.equal(result.rainfall.seven_day.start_date, '2024-01-04');
});

test('a later-dated inserted observation supersedes the prior latest date', async () => {
  databaseQueries.length = 0;
  databaseObservations = dailyObservations('2024-02-01', 2);
  databaseThresholds = thresholds();
  const firstResult = await getStationHydrologicalAnalytics('Station 1');
  databaseObservations.push(observation('2030-01-01', {
    waterlevel: 33,
    discharge: 440,
    rain: 5,
  }));
  const laterResult = await getStationHydrologicalAnalytics('Station 1');

  assert.equal(firstResult.observation_date, '2024-02-02');
  assert.equal(laterResult.observation_date, '2030-01-01');
  assert.equal(laterResult.water_level.current, 33);
  assert.equal(laterResult.water_level.previous_date, '2024-02-02');
  assert.equal(laterResult.water_level.days_since_previous, 2160);
  assert.equal(laterResult.water_level.previous_is_consecutive, false);
  assert.ok(databaseQueries.every(({ statement }) => /^\s*SELECT/i.test(statement)));
  assert.ok(databaseQueries.every(({ parameters }) => parameters[0] === 'Station 1'));
});

test('trend compares actual previous valid observations and reports date gaps', () => {
  const result = calculate([
    observation('2024-03-01', { waterlevel: 8, discharge: 5 }),
    observation('2024-03-03', { waterlevel: 9, discharge: null }),
    observation('2024-03-04', { waterlevel: 7, discharge: 8 }),
  ]);

  assert.equal(result.water_level.previous_date, '2024-03-03');
  assert.equal(result.water_level.days_since_previous, 1);
  assert.equal(result.water_level.previous_is_consecutive, true);
  assert.equal(result.water_level.trend, 'FALLING');
  assert.equal(result.discharge.previous_date, '2024-03-01');
  assert.equal(result.discharge.days_since_previous, 3);
  assert.equal(result.discharge.previous_is_consecutive, false);
  assert.equal(result.discharge.change, 3);
  assert.deepEqual(result.data_quality.gaps, [{
    from_date: '2024-03-01',
    to_date: '2024-03-03',
    missing_days: 1,
  }]);
});

test('stable metrics and zero-baseline percentage changes are represented explicitly', () => {
  const stable = calculate([
    observation('2024-04-01', { waterlevel: 4, discharge: 2 }),
    observation('2024-04-02', { waterlevel: 4, discharge: 3 }),
  ]);

  assert.equal(stable.water_level.trend, 'STABLE');
  assert.equal(stable.water_level.change_percent, 0);
  assert.equal(stable.discharge.change_percent, 50);
  assert.equal(stable.discharge.change_percent_status, 'AVAILABLE');

  const zeroBaseline = calculate([
    observation('2024-04-01', { discharge: 0 }),
    observation('2024-04-02', { discharge: 3 }),
  ]);
  assert.equal(zeroBaseline.discharge.change_percent, null);
  assert.equal(zeroBaseline.discharge.change_percent_status, 'ZERO_BASELINE');
});

test('rainfall windows identify missing dates and missing daily values without summing partial data', () => {
  const missingDate = calculate([
    observation('2024-05-01', { rain: 1 }),
    observation('2024-05-02', { rain: 2 }),
    observation('2024-05-04', { rain: 4 }),
  ]);
  assert.equal(missingDate.rainfall.three_day.status, 'DATE_GAP');
  assert.equal(missingDate.rainfall.three_day.value, null);
  assert.deepEqual(missingDate.rainfall.three_day.missing_dates, ['2024-05-03']);

  const missingValue = calculate([
    observation('2024-06-01', { rain: 1 }),
    observation('2024-06-02', { rain: null }),
    observation('2024-06-03', { rain: 3 }),
  ]);
  assert.equal(missingValue.rainfall.three_day.status, 'MISSING_VALUE');
  assert.equal(missingValue.rainfall.three_day.value, null);
  assert.deepEqual(missingValue.rainfall.three_day.missing_values, ['2024-06-02']);
});

test('stage thresholds use inclusive warning, danger, and HFL boundaries in precedence order', () => {
  const cases = [
    { level: 11, expected: 'BELOW_WARNING' },
    { level: 12, expected: 'ABOVE_WARNING' },
    { level: 14, expected: 'ABOVE_DANGER' },
    { level: 20, expected: 'AT_OR_ABOVE_HFL' },
    { level: 21, expected: 'AT_OR_ABOVE_HFL' },
  ];

  for (const { level, expected } of cases) {
    const result = calculate([observation('2024-07-01', { waterlevel: level })]);
    assert.equal(result.stage.status, expected);
  }
});

test('stage distances and interval position use stage metadata without implying probability', () => {
  const result = calculate(
    [observation('2024-08-01', { waterlevel: 13 })],
    thresholds({ warning_level: 10, danger_level: 20, hfl: 30 }),
  );

  assert.equal(result.stage.distance_to_warning, 3);
  assert.equal(result.stage.distance_to_danger, -7);
  assert.equal(result.stage.distance_to_hfl, -17);
  assert.equal(result.stage.warning_to_danger_interval_percent, 30);
});

test('missing current discharge remains metric-specific and does not erase water level', () => {
  const result = calculate([
    observation('2024-09-01', { waterlevel: 7, discharge: 100 }),
    observation('2024-09-02', { waterlevel: 8, discharge: null }),
  ]);

  assert.equal(result.water_level.current_status, 'AVAILABLE');
  assert.equal(result.water_level.current, 8);
  assert.equal(result.discharge.current_status, 'MISSING_VALUE');
  assert.equal(result.discharge.trend_status, 'MISSING_CURRENT_VALUE');
  assert.equal(result.discharge.current, null);
  assert.equal(result.discharge.previous, 100);
});

test('missing or invalid stage metadata yields no stage classification', () => {
  const missing = calculate([observation('2024-10-01', { waterlevel: 50 })], null);
  assert.equal(missing.water_level.current, 50);
  assert.equal(missing.stage.status, 'INSUFFICIENT_DATA');
  assert.equal(missing.stage.threshold_status, 'MISSING_STATION_METADATA');

  const invalid = calculate(
    [observation('2024-10-01', { waterlevel: 50 })],
    thresholds({ danger_level: 12 }),
  );
  assert.equal(invalid.stage.status, 'INSUFFICIENT_DATA');
  assert.equal(invalid.stage.threshold_status, 'INVALID_THRESHOLDS');
});

test('invalid numeric values are reported and not used as current metrics', () => {
  const result = calculate([
    observation('2024-11-01', { waterlevel: 7 }),
    observation('2024-11-02', { waterlevel: 'NaN', discharge: Infinity, rain: 'bad' }),
  ]);

  assert.equal(result.water_level.current, null);
  assert.equal(result.water_level.current_status, 'INVALID_VALUE');
  assert.equal(result.water_level.trend_status, 'MISSING_CURRENT_VALUE');
  assert.equal(result.rainfall.daily, null);
  assert.equal(result.rainfall.daily_status, 'INVALID_VALUE');
  assert.deepEqual(result.data_quality.invalid_numeric_values, [
    { date: '2024-11-02', field: 'waterlevel' },
    { date: '2024-11-02', field: 'discharge' },
    { date: '2024-11-02', field: 'rain' },
  ]);
});

test('empty observation history returns explicit unavailable values without fabricated readings', () => {
  const result = calculate([], thresholds());

  assert.equal(result.observation_date, null);
  assert.equal(result.data_quality.overall_status, 'INSUFFICIENT_DATA');
  assert.equal(result.water_level.current, null);
  assert.equal(result.discharge.current, null);
  assert.equal(result.rainfall.daily, null);
  assert.equal(result.rainfall.three_day.value, null);
  assert.equal(result.stage.status, 'INSUFFICIENT_DATA');
});

test('latest metrics without an earlier valid observation have no fabricated trend', () => {
  const result = calculate([
    observation('2024-12-01', { waterlevel: 4, discharge: null }),
  ]);

  assert.equal(result.water_level.current_status, 'AVAILABLE');
  assert.equal(result.water_level.trend_status, 'MISSING_PREVIOUS_OBSERVATION');
  assert.equal(result.water_level.trend, 'INSUFFICIENT_DATA');
  assert.equal(result.water_level.change, null);
  assert.equal(result.discharge.current_status, 'MISSING_VALUE');
  assert.equal(result.discharge.previous, null);
});

test('invalid observation dates are excluded and surfaced in data quality', () => {
  const result = calculate([
    observation('not-a-date', { waterlevel: 100 }),
    observation('2025-01-01', { waterlevel: 9 }),
  ]);

  assert.equal(result.observation_date, '2025-01-01');
  assert.equal(result.water_level.current, 9);
  assert.equal(result.data_quality.invalid_observation_dates, 1);
  assert.ok(result.data_quality.reasons.includes('INVALID_OBSERVATION_DATE'));
});

test('station analytics API is read-only, uncached, and validates station IDs', async () => {
  let serviceCalls = 0;
  const route = loadTypeScript(
    'src/app/api/stations/[stationId]/hydrological-analytics/route.ts',
    {
      '@/lib/api-errors': {
        async withApiErrors(callback) {
          return callback();
        },
        errorResponse(message, status) {
          return Response.json({ message }, { status });
        },
      },
      '@/services/hydrological-analytics': {
        async getStationHydrologicalAnalytics(stationId) {
          serviceCalls += 1;
          return {
            station_id: stationId,
            station_metadata_status: 'AVAILABLE',
            data_quality: { observation_status: 'AVAILABLE' },
          };
        },
      },
    },
  );
  const response = await route.GET(
    new Request('http://localhost/api/stations/Station%201/hydrological-analytics'),
    { params: Promise.resolve({ stationId: 'Station 1' }) },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).station_id, 'Station 1');
  assert.equal(typeof route.POST, 'undefined');

  const invalidResponse = await route.GET(
    new Request('http://localhost/api/stations/%20/hydrological-analytics'),
    { params: Promise.resolve({ stationId: ' ' }) },
  );
  assert.equal(invalidResponse.status, 400);
  assert.equal(serviceCalls, 1);
});
