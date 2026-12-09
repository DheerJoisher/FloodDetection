const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const metadata = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'data', 'station-metadata.json'), 'utf8'),
);
const setup = fs.readFileSync(path.join(root, 'scripts', 'setupDb.cjs'), 'utf8');
const {
  deriveProjectThresholds,
  mergeThresholdMetadata,
} = require('../scripts/station-thresholds.cjs');

const expectedStationIds = Array.from({ length: 15 }, (_, index) => `Station ${index + 1}`);
const expectedDatasetNames = [
  'Jeeraguda',
  'Sirimoda',
  'Sangam (murredu)',
  'Kunturla (machkund)',
  'Ankushapur',
  'Garimillapalli',
  'Nagaram',
  'Betmogra',
  'Somanpally (seasonal)',
  'Valamuru (pamuleru)',
  'Allam vari ghanapur',
  'Gandlapet',
  'Jannepally',
  'Zari',
  'Potteru (potteruvagu)',
];

function dailyObservations(count, valueForIndex = (index) => index) {
  const firstDate = new Date('2020-01-01T00:00:00.000Z');
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(firstDate);
    date.setUTCDate(date.getUTCDate() + index);
    return {
      date: date.toISOString().slice(0, 10),
      waterlevel: valueForIndex(index),
    };
  });
}

test('all configured station metadata retains the existing IDs and dataset names', () => {
  assert.equal(metadata.length, 15);
  assert.deepEqual(metadata.map((station) => station.station_id), expectedStationIds);
  assert.equal(new Set(metadata.map((station) => station.station_id)).size, 15);
  assert.deepEqual(
    metadata.map((station) => station.dataset_station_name),
    expectedDatasetNames,
  );
  assert.ok(metadata.every((station) => station.canonical_station_name));
  assert.ok(metadata.every((station) => station.basin === 'Godavari'));
  assert.ok(metadata.every((station) => station.division === null));
});

test('station coordinates are valid when present', () => {
  for (const station of metadata) {
    if (station.latitude !== null && station.latitude !== undefined) {
      assert.ok(Number.isFinite(station.latitude));
      assert.ok(station.latitude >= -90 && station.latitude <= 90);
    }
    if (station.longitude !== null && station.longitude !== undefined) {
      assert.ok(Number.isFinite(station.longitude));
      assert.ok(station.longitude >= -180 && station.longitude <= 180);
    }
  }
});

test('project thresholds are ordered and deterministic for historical observations', () => {
  const observations = dailyObservations(400);
  const first = deriveProjectThresholds(observations);
  const second = deriveProjectThresholds(observations);

  assert.deepEqual(first, second);
  assert.equal(first.status, 'PROJECT_DERIVED');
  assert.equal(first.warning_level, 359);
  assert.equal(first.danger_level, 379);
  assert.equal(first.hfl, 399);
  assert.equal(first.hfl_date, observations[399].date);
  assert.ok(first.warning_level < first.danger_level);
  assert.ok(first.danger_level <= first.hfl);
  assert.equal(first.observation_count, 400);
});

test('quantile ties use a lower distinct observed warning value', () => {
  const observations = dailyObservations(400, (index) => (index < 300 ? 0 : 1));
  const thresholds = deriveProjectThresholds(observations);

  assert.equal(thresholds.status, 'PROJECT_DERIVED');
  assert.equal(thresholds.warning_level, 0);
  assert.equal(thresholds.danger_level, 1);
  assert.equal(thresholds.hfl, 1);
  assert.ok(thresholds.warning_level < thresholds.danger_level);
  assert.ok(thresholds.danger_level <= thresholds.hfl);
});

test('verified threshold values are preserved when derived thresholds are available', () => {
  const derived = deriveProjectThresholds(dailyObservations(400));
  const updates = mergeThresholdMetadata({
    warning_level: 123,
    warning_level_provenance: 'VERIFIED_EXISTING',
    danger_level: null,
    danger_level_provenance: 'UNAVAILABLE',
    hfl: derived.hfl,
    hfl_provenance: 'PROJECT_DERIVED',
    hfl_date: derived.hfl_date,
    hfl_date_provenance: 'PROJECT_DERIVED',
    rl_zero_gauge: null,
    rl_zero_gauge_provenance: 'UNAVAILABLE',
  }, derived);

  assert.equal(updates.warning_level, undefined);
  assert.equal(updates.warning_level_provenance, undefined);
  assert.equal(updates.danger_level, derived.danger_level);
  assert.equal(updates.hfl, derived.hfl);
  assert.equal(updates.hfl_date, derived.hfl_date);
  assert.equal(updates.rl_zero_gauge, null);
  assert.equal(updates.rl_zero_gauge_provenance, 'UNAVAILABLE');
});

test('insufficient or missing optional historical data is marked unavailable', () => {
  assert.doesNotThrow(() => deriveProjectThresholds([]));
  const thresholds = deriveProjectThresholds([
    ...dailyObservations(300),
    { date: '2021-01-06', waterlevel: null },
  ]);
  assert.equal(thresholds.status, 'UNAVAILABLE');
  assert.equal(thresholds.warning_level, null);
  assert.equal(thresholds.danger_level, null);
  assert.equal(thresholds.hfl, null);
  assert.equal(thresholds.rl_zero_gauge, null);
});

test('database initialization adds metadata safely and seeds by the existing primary key', () => {
  assert.match(setup, /CREATE TABLE IF NOT EXISTS station_metadata/);
  assert.match(setup, /PRIMARY KEY \(station_id\)/);
  assert.match(setup, /ON DUPLICATE KEY UPDATE/);
  assert.match(setup, /ALTER TABLE station_metadata ADD COLUMN/);
  assert.match(setup, /observation_start_date/);
  assert.match(setup, /warning_level_provenance/);
  assert.match(setup, /danger_level_provenance/);
  assert.match(setup, /hfl_provenance/);
  assert.doesNotMatch(setup, /DROP TABLE|TRUNCATE TABLE|DELETE FROM flood_data|UPDATE flood_data/);
});

test('station API includes hydrological fields but not threshold provenance', () => {
  const route = fs.readFileSync(
    path.join(root, 'src', 'app', 'api', 'stations', 'route.ts'),
    'utf8',
  );
  for (const field of [
    'display_name',
    'basin',
    'division',
    'observation_start_date',
    'rl_zero_gauge',
    'warning_level',
    'danger_level',
    'hfl',
    'hfl_date',
  ]) {
    assert.match(route, new RegExp(field));
  }
  assert.doesNotMatch(route, /threshold_provenance/);
});
