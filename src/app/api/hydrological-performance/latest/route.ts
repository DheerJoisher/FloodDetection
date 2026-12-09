import { pool } from '@/lib/db';
import { withApiErrors } from '@/lib/api-errors';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return withApiErrors(async () => {
    const [runRows] = await pool.execute(
      `SELECT evaluation_id, model_version, forecast_horizon,
        evaluation_start_date, evaluation_end_date, metric_definition_version,
        status, started_at, completed_at, valid_sample_count, station_count,
        total_forecast_pairs, excluded_pair_count, exclusion_summary, error_summary,
        overall_mae, overall_rmse, overall_kge_prime, overall_pearson_r,
        overall_bias_ratio, overall_variability_ratio, overall_nse,
        overall_jsd, overall_jdkge
       FROM hydrological_evaluation_runs
       ORDER BY evaluation_id DESC
       LIMIT 1`,
    );
    const run = (runRows as Array<Record<string, unknown>>)[0] ?? null;
    if (!run) return Response.json({ data: null, stations: [] });
    const [stationRows] = await pool.execute(
      `SELECT hm.*, sm.canonical_station_name, sm.dataset_station_name
       FROM hydrological_station_metrics hm
       LEFT JOIN station_metadata sm ON sm.station_id = hm.station_id
       WHERE hm.evaluation_id = ?
       ORDER BY hm.station_id ASC`,
      [Number(run.evaluation_id)],
    );
    return Response.json({
      data: run,
      overall: {
        mae: run.overall_mae,
        rmse: run.overall_rmse,
        kge_prime: run.overall_kge_prime,
        pearson_r: run.overall_pearson_r,
        bias_ratio: run.overall_bias_ratio,
        variability_ratio: run.overall_variability_ratio,
        nse: run.overall_nse,
        jsd: run.overall_jsd,
        jdkge: run.overall_jdkge,
      },
      stations: stationRows,
    });
  });
}
