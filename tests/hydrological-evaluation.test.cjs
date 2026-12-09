const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('hydrological evaluation schema is additive and separate from classifier tables', () => {
  const setup = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'setupDb.cjs'),
    'utf8',
  );
  assert.match(setup, /CREATE TABLE IF NOT EXISTS hydrological_evaluation_runs/);
  assert.match(setup, /CREATE TABLE IF NOT EXISTS hydrological_station_metrics/);
  assert.match(setup, /UNIQUE KEY uq_hydrological_station_metric/);
  assert.doesNotMatch(setup, /DROP TABLE.*(station_predictions|prediction_runs)/);
});

test('evaluation POST is admin-protected and does not accept body mutation', () => {
  const route = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'app', 'api', 'hydrological-performance', 'run', 'route.ts'),
    'utf8',
  );
  assert.match(route, /verifyBearerToken/);
  assert.match(route, /Administrator authorization is required/);
  assert.match(route, /runHydrologicalEvaluation/);
  assert.doesNotMatch(route, /train|classifier|predictNextDay/);
});

test('latest evaluation GET is read-only and selects persisted results', () => {
  const route = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'app', 'api', 'hydrological-performance', 'latest', 'route.ts'),
    'utf8',
  );
  assert.match(route, /SELECT/);
  assert.match(route, /hydrological_evaluation_runs/);
  assert.doesNotMatch(route, /executeFile|runHydrologicalEvaluation|INSERT|UPDATE|DELETE/);
});
