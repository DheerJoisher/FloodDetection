import { pool } from '@/lib/db';
import { withApiErrors } from '@/lib/api-errors';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const url = new URL(request.url);
    const stationId = url.searchParams.get('station_id');
    if (stationId !== null && (!stationId.trim() || stationId.length > 50)) {
      return Response.json(
        { message: 'station_id must be a non-empty string of at most 50 characters.' },
        { status: 400 },
      );
    }

    const [runRows] = await pool.execute(
      `SELECT run_id, feature_date, target_date, started_at, completed_at,
        status, model_version, configured_station_count,
        successful_forecast_count, insufficient_history_count, failure_count,
        error_summary
       FROM discharge_forecast_runs
       ORDER BY feature_date DESC, run_id DESC
       LIMIT 1`,
    );
    const run = (runRows as Array<Record<string, unknown>>)[0] ?? null;
    if (!run) return Response.json({ data: null, forecasts: [] });

    const parameters: Array<string | number> = [Number(run.run_id)];
    const stationFilter = stationId === null ? '' : 'AND df.station_id = ?';
    if (stationId !== null) parameters.push(stationId.trim());
    const [forecastRows] = await pool.execute(
      `SELECT df.forecast_id, df.station_id,
        COALESCE(sm.canonical_station_name, sm.dataset_station_name) AS station_name,
        sm.canonical_station_name,
        sm.dataset_station_name, df.feature_date, df.target_date,
        df.predicted_discharge, df.discharge_unit_status, df.forecast_status,
        df.model_version, df.input_latest_observation_date,
        df.history_observation_count, df.status_reason, df.generated_at
       FROM discharge_forecasts df
       LEFT JOIN station_metadata sm ON sm.station_id = df.station_id
       WHERE df.run_id = ? ${stationFilter}
       ORDER BY df.station_id ASC`,
      parameters,
    );
    return Response.json({ data: run, forecasts: forecastRows });
  });
}
