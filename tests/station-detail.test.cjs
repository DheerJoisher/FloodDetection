const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('hydrograph endpoint validates stations, date windows, and remains read-only', () => {
  const route = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'src',
      'app',
      'api',
      'stations',
      '[stationId]',
      'hydrograph',
      'route.ts',
    ),
    'utf8',
  );
  assert.match(route, /ORDER BY `date` ASC/);
  assert.match(route, /days must be an integer between 1 and 90/);
  assert.match(route, /start_date must not be after end_date/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.doesNotMatch(route, /INSERT|UPDATE|DELETE|execFile|train|predict|alert/);
});

test('station detail panel loads intelligence and hydrograph independently', () => {
  const panel = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'station-detail-panel.tsx'),
    'utf8',
  );
  assert.match(panel, /api\.stationIntelligence/);
  assert.match(panel, /api\.stationHydrograph/);
  assert.match(panel, /Promise\.allSettled/);
  assert.match(panel, /Next-day discharge forecast unavailable/);
  assert.match(panel, /Hydrograph API unavailable/);
});

test('station detail separates observed points from forecast points', () => {
  const panel = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'station-detail-panel.tsx'),
    'utf8',
  );
  assert.match(panel, /observed-line/);
  assert.match(panel, /forecast-point/);
  assert.match(panel, /not observed/);
  assert.match(panel, /source numeric scale/);
});

test('station detail presents warning, danger, and HFL threshold context', () => {
  const panel = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'station-detail-panel.tsx'),
    'utf8',
  );
  assert.match(panel, /Warning/);
  assert.match(panel, /Danger/);
  assert.match(panel, /HFL/);
  assert.match(panel, /threshold position/);
});
