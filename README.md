# Godavari Flood Monitoring and Management System

The repository is a single Next.js project.

- **Frontend/application:** Next.js, React, TypeScript, and Tailwind CSS.
- **Database:** MySQL 8, accessed only by server-side Next.js API routes and scripts.
- **ML:** The LOW/MODERATE/HIGH classifier remains a separate offline pipeline.
  A distinct continuous-discharge forecaster has its own artifacts and API.

## Run locally

```powershell
npm install
npm run dev
```

Open <http://localhost:3000>. API routes live under `src/app/api/`. Database
credentials and JWT settings are loaded server-side from `.env.local`. Do not
commit that file. Use `.env.example` as the list of expected settings.

For local UI preview only, set `NEXT_PUBLIC_DEV_BYPASS_LOGIN=true` in
`.env.local`; the bypass is restricted to development and does not authorize
alert writes.

## Database scripts

```powershell
npm run setup-db
npm run seed-admin
npm run import-data -- --dry-run
```

`setup-db` creates missing tables without dropping data. Set your own
`ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env.local` before seeding; the password
is hashed before storage. The dry-run validates the workbook without inserting
records. Only run `npm run import-data` without `--dry-run` when you intend to
import the dataset.

## Station metadata and flood-stage thresholds

The existing `station_metadata` table is keyed by the project's existing
15 station IDs. Dataset station names and canonical display names remain
separate fields; basin, river/sub-basin, station codes, coordinates, station
type, and catchment area come from the project station metadata. Observation
start dates are derived from the earliest matching `flood_data` date.

Flood-stage values are metadata, not current readings. No trusted gauge-zero,
warning, danger, or HFL values are present in the repository's station
metadata, so setup derives project-only warning and danger levels from each
station's historical `flood_data.waterlevel` series using nearest-rank P90 and
P95. Project HFL is the maximum observed historical water level, with its
observed date. This is only calculated when at least 365 non-null daily
observations span at least 365 days and contain multiple distinct values.
Quantile ties use the nearest distinct lower observed level for warning when
needed to preserve `warning_level < danger_level <= hfl`. The method and
per-field provenance are stored internally; `rl_zero_gauge` remains unavailable.

These derived values are not official CWC thresholds or live water levels.
Setup reads historical observations only and does not change `flood_data` or
classifier prediction records. Re-running `npm run setup-db` is safe and
preserves individually verified threshold values.

## Read-only station hydrological analytics

`GET /api/stations/{stationId}/hydrological-analytics` returns observational
summaries for one existing station. It reads `flood_data` and that station's
existing `station_metadata` row; it does not write observations, make
predictions, train a model, or trigger alerts. The observation date is the
latest date stored for that station, not the server's current date, so newly
inserted later-dated observations become the latest values.

Water-level and discharge changes compare the latest value with the most recent
earlier valid value for that metric. The response includes both dates and the
calendar-day difference; a gap is never described as a previous-day change.
Current-value availability and trend availability have separate statuses, so a
valid latest reading remains available even when no earlier comparison exists.
Three-day rainfall is the sum for the latest date and its two preceding
calendar dates; seven-day rainfall uses the latest date and its six preceding
calendar dates. A window total is unavailable unless every expected date has a
finite rainfall value. Missing dates, missing values, invalid numeric values,
and observation-date gaps are reported rather than filled or estimated.

Stage categories compare the latest observed water level with the station's
stored warning, danger, and HFL metadata, in that precedence: at/above HFL,
at/above danger, at/above warning, then below warning. They are observational
context only and do not alter the LOW/MODERATE/HIGH classifier, cumulative
risk, regional impact, or alert behavior. The optional
`warning_to_danger_interval_percent` is the position within the warning-to-
danger threshold interval; it is not a probability or flood-risk percentage.
No unit or gauge datum is inferred or attached to these values.

## Read-only station intelligence

`GET /api/stations/{stationId}/intelligence` combines persisted station
metadata, the existing hydrological analytics response, the latest persisted
classifier prediction for the latest completed prediction run, the latest
persisted T+1 discharge forecast, and the latest persisted GloFAS-aligned
hydrological performance evaluation.

The endpoint performs no ML inference, model training, discharge forecast
generation, metric execution, alert mutation, or database write. Missing
forecast or evaluation rows are returned as structured unavailable states.
Hydrological performance is marked as a model mismatch if its model version
differs from the latest persisted discharge forecast. JSD, JDKGE, NSE, KGE',
and other performance values are model-evaluation metadata, not flood-risk
probabilities or alert severity.

## Station detail and hydrograph

Selecting a GIS station loads `GET /api/stations/{stationId}/intelligence` and
opens a read-only station detail panel. The panel separates station metadata,
current hydrology, persisted flood-risk probabilities, next-day discharge
forecast, and GloFAS-aligned performance metrics.

The 60-observation hydrograph window is served by
`GET /api/stations/{stationId}/hydrograph?days=60`. It accepts `days` from 1
to 90 and optional `start_date`/`end_date` filters. The endpoint returns real
persisted `flood_data` rows only and remains read-only. Solid chart lines and
points represent observations; a separate purple ring represents a persisted
T+1 discharge forecast and is never connected as historical observed data.

## Continuous discharge forecasts

Continuous discharge forecasts are a separate T+1 product, not LOW/MODERATE/HIGH
classification. They use the existing station IDs and historical `flood_data`
observations; they do not modify classifier predictions, cumulative risk,
regional impact, or alerts. The source does not identify a discharge unit, so
forecast values are returned with unit status `UNKNOWN`.

`POST /api/discharge-forecasts/run` requires an administrator bearer token and
generates forecasts from stored observations through the selected feature date
(latest stored date by default). It runs saved inference only; training is an
explicit offline command. `GET /api/discharge-forecasts/latest` is read-only and
returns the latest persisted run without invoking inference or training.

The independent training, validation, evaluation, and inference workflow is
documented in `ml/README.md`. Missing calendar observations remain missing;
incomplete histories and unavailable metrics carry explicit statuses rather
than imputed or fabricated values.

## Project directories

- `src/app/`, `src/components/`, `src/lib/`, `src/services/`, and `src/types/`:
  app routes, UI, server/client helpers, and shared types.
- `scripts/`: MySQL setup, import, and admin seed scripts.
- `data/raw/`: original Godavari Excel workbook.
- `ml/`: separate classifier and continuous-discharge training/evaluation
  workflows and artifacts; see `ml/README.md`.
- `tests/`: automated tests.
- `public/`: static assets.

Flood risk remains the existing configurable academic rule-based estimate; it
is not an official warning and has not been replaced by an ML model.
