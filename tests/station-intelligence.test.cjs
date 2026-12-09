const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('station intelligence endpoint is read-only and validates station IDs', () => {
  const route = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'src',
      'app',
      'api',
      'stations',
      '[stationId]',
      'intelligence',
      'route.ts',
    ),
    'utf8',
  );
  assert.match(route, /getStationIntelligence/);
  assert.match(route, /station_id must be a non-empty string/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.doesNotMatch(route, /INSERT|UPDATE|DELETE|execFile|train|forecast|predict|alert/);
});

test('station intelligence service combines independent persisted layers', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'station-intelligence.ts'),
    'utf8',
  );
  assert.match(service, /getStationHydrologicalAnalytics/);
  assert.match(service, /FROM station_predictions/);
  assert.match(service, /FROM discharge_forecasts/);
  assert.match(service, /FROM hydrological_evaluation_runs/);
  assert.match(service, /resolvePerformanceAlignment/);
  assert.doesNotMatch(service, /execFile|INSERT|UPDATE|DELETE|CREATE TABLE/);
});

test('station intelligence preserves unavailable states and model mismatch', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'station-intelligence.ts'),
    'utf8',
  );
  assert.match(service, /NO_PERSISTED_DISCHARGE_FORECAST/);
  assert.match(service, /NO_PERSISTED_HYDROLOGICAL_EVALUATION/);
  assert.match(service, /EVALUATION_MODEL_VERSION_DIFFERS_FROM_LATEST_PERSISTED_FORECAST/);
  assert.match(service, /NO_PERSISTED_CLASSIFIER_PREDICTION_FOR_LATEST_COMPLETED_RUN/);
});

test('station intelligence frontend client contract has an integrated method', () => {
  const client = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'lib', 'api-client.ts'),
    'utf8',
  );
  assert.match(client, /interface StationIntelligence/);
  assert.match(client, /stationIntelligence\(stationId: string\)/);
  assert.match(client, /\/stations\/\$\{encodeURIComponent\(stationId\)\}\/intelligence/);
});

test('station intelligence contract exposes all independent response layers', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'station-intelligence.ts'),
    'utf8',
  );
  assert.match(service, /contract_version: 'station-intelligence-v1'/);
  assert.match(service, /hydrology,/);
  assert.match(service, /flood_risk:/);
  assert.match(service, /discharge_forecast:/);
  assert.match(service, /hydrological_performance:/);
});

test('station intelligence matches records by persisted run and station identity', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'station-intelligence.ts'),
    'utf8',
  );
  assert.match(service, /pr\.feature_date = sp\.feature_date/);
  assert.match(service, /pr\.model_version = sp\.model_version/);
  assert.match(service, /WHERE sp\.station_id = \?/);
  assert.match(service, /latest_run\.run_id = df\.run_id/);
  assert.match(service, /hm\.station_id = \?/);
});
