const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScript(relativePath, replacements = {}) {
  const filename = path.join(root, relativePath);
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

function authReplacement() {
  return {
    verifyBearerToken(request) {
      const token = request.headers.get('authorization');
      if (token === 'Bearer admin') return { role: 'admin' };
      if (token === 'Bearer user') return { role: 'user' };
      return Response.json({ message: 'A bearer token is required.' }, { status: 401 });
    },
  };
}

function apiErrorsReplacement() {
  return {
    async withApiErrors(callback) {
      try {
        return await callback();
      } catch {
        return Response.json({ message: 'Internal server error.' }, { status: 500 });
      }
    },
    errorResponse(message, status) {
      return Response.json({ message }, { status });
    },
  };
}

function post(body, token = 'Bearer admin') {
  return new Request('http://localhost/api/discharge-forecasts/run', {
    method: 'POST',
    headers: {
      ...(token ? { authorization: token } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test('discharge forecast run POST requires admin authorization', async () => {
  let invocationCount = 0;
  const route = loadTypeScript('src/app/api/discharge-forecasts/run/route.ts', {
    '@/lib/auth': authReplacement(),
    '@/lib/api-errors': apiErrorsReplacement(),
    '@/services/discharge-forecast-orchestrator': {
      async runDischargeForecastOrchestration() {
        invocationCount += 1;
        return { run_id: 1 };
      },
    },
  });

  assert.equal((await route.POST(post(undefined, null))).status, 401);
  assert.equal((await route.POST(post({}, 'Bearer user'))).status, 403);
  assert.equal(invocationCount, 0);
});

test('admin run validates the optional feature date and accepts an empty body', async () => {
  const calls = [];
  const route = loadTypeScript('src/app/api/discharge-forecasts/run/route.ts', {
    '@/lib/auth': authReplacement(),
    '@/lib/api-errors': apiErrorsReplacement(),
    '@/services/discharge-forecast-orchestrator': {
      async runDischargeForecastOrchestration(featureDate) {
        calls.push(featureDate);
        return { run_id: 7, feature_date: featureDate ?? '2026-02-20' };
      },
    },
  });

  const invalid = await route.POST(post({ feature_date: '2026-02-30' }));
  assert.equal(invalid.status, 400);
  const malformed = new Request('http://localhost/api/discharge-forecasts/run', {
    method: 'POST',
    headers: { authorization: 'Bearer admin', 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal((await route.POST(malformed)).status, 400);
  const unsupportedField = await route.POST(post({ retrain: true }));
  assert.equal(unsupportedField.status, 400);

  const noBody = await route.POST(post(undefined));
  assert.equal(noBody.status, 200);
  assert.equal(calls.at(-1), undefined);
  const valid = await route.POST(post({ feature_date: '2026-02-20' }));
  assert.equal(valid.status, 200);
  assert.equal(calls.at(-1), '2026-02-20');
});

test('latest discharge forecast GET performs read-only queries and supports station filtering', async () => {
  const queries = [];
  const route = loadTypeScript('src/app/api/discharge-forecasts/latest/route.ts', {
    '@/lib/api-errors': apiErrorsReplacement(),
    '@/lib/db': {
      pool: {
        async execute(sql, values = []) {
          queries.push({ sql, values });
          if (sql.includes('FROM discharge_forecast_runs')) {
            return [[{
              run_id: 9,
              feature_date: '2026-02-20',
              target_date: '2026-02-21',
              status: 'PARTIAL',
            }], []];
          }
          return [[{
            forecast_id: 11,
            station_id: 'Station 1',
            station_name: 'Jeeraguda',
            predicted_discharge: 10,
            forecast_status: 'PREDICTED',
          }], []];
        },
      },
    },
  });

  const response = await route.GET(
    new Request('http://localhost/api/discharge-forecasts/latest?station_id=Station%201'),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.data.run_id, 9);
  assert.equal(body.forecasts[0].station_id, 'Station 1');
  assert.ok(queries.every(({ sql }) => /^\s*SELECT/i.test(sql)));
  assert.deepEqual(queries[1].values, [9, 'Station 1']);

  const invalid = await route.GET(
    new Request('http://localhost/api/discharge-forecasts/latest?station_id=%20'),
  );
  assert.equal(invalid.status, 400);
  assert.equal(queries.length, 2);
});

test('discharge tables are additive, idempotent, and separate from classifier tables', () => {
  const setup = fs.readFileSync(path.join(root, 'scripts', 'setupDb.cjs'), 'utf8');
  assert.match(setup, /CREATE TABLE IF NOT EXISTS discharge_forecast_runs/);
  assert.match(setup, /CREATE TABLE IF NOT EXISTS discharge_forecasts/);
  assert.match(setup, /UNIQUE KEY uq_discharge_forecast_run/);
  assert.match(setup, /UNIQUE KEY uq_discharge_forecast_station_date_model/);
  assert.match(setup, /REFERENCES station_metadata\(station_id\)/);
  assert.match(setup, /REFERENCES discharge_forecast_runs\(run_id\)/);
  assert.doesNotMatch(setup, /\bDROP\s+TABLE\b/i);
  assert.match(setup, /CREATE TABLE IF NOT EXISTS station_predictions/);
});

test('forecast orchestration writes only its dedicated tables and stores T+1 results', async () => {
  const statements = [];
  let connectionCount = 0;
  const pool = {
    async execute(sql, values = []) {
      statements.push({ sql, values });
      if (sql.includes('MAX(`date`)')) return [[{ latest_date: '2026-02-20' }], []];
      if (sql.includes('COUNT(*)')) return [[{ observation_count: 2 }], []];
      if (sql.includes('FROM station_metadata')) {
        return [[{ station_id: 'Station 1' }, { station_id: 'Station 2' }], []];
      }
      return [{ affectedRows: 1 }, []];
    },
    async getConnection() {
      connectionCount += 1;
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, values = []) {
          statements.push({ sql, values });
          if (sql.includes('INSERT INTO discharge_forecast_runs')) {
            return [{ insertId: 12 }, []];
          }
          return [{ affectedRows: 1 }, []];
        },
      };
    },
  };
  const provider = {
    getModelVersion() {
      return 'discharge-test-v1';
    },
    async forecastNextDay({ station_ids: stationIds, feature_date: featureDate }) {
      return {
        model_version: 'discharge-test-v1',
        forecasts: stationIds.map((stationId, index) => ({
          station_id: stationId,
          station_name: stationId,
          feature_date: featureDate,
          target_date: '2026-02-21',
          predicted_discharge: index === 0 ? 123.5 : null,
          discharge_unit_status: 'UNKNOWN',
          model_version: 'discharge-test-v1',
          forecast_status: index === 0 ? 'PREDICTED' : 'INSUFFICIENT_HISTORY',
          input_latest_observation_date: featureDate,
          history_observation_count: index === 0 ? 7 : 3,
          status_reason: index === 0 ? null : 'Insufficient history.',
        })),
      };
    },
  };
  const service = loadTypeScript('src/services/discharge-forecast-orchestrator.ts', {
    'server-only': {},
    '@/lib/db': { pool },
    './discharge-forecast-provider': {
      mlDischargeForecastProvider: provider,
    },
  });

  const summary = await service.runDischargeForecastOrchestration(undefined, provider);
  assert.equal(summary.run_id, 12);
  assert.equal(summary.status, 'PARTIAL');
  assert.equal(summary.successful_forecast_count, 1);
  assert.equal(summary.insufficient_history_count, 1);
  assert.equal(summary.results[0].target_date, '2026-02-21');
  assert.ok(connectionCount >= 2);
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO discharge_forecasts')));
  assert.ok(statements.some(({ sql }) => sql.includes('UPDATE discharge_forecast_runs')));
  assert.ok(statements.every(({ sql }) => (
    !sql.includes('station_predictions')
    && !sql.includes('prediction_runs')
    && !sql.includes('flood-monitor')
  )));
});

