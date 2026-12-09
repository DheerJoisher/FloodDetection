import { errorResponse, withApiErrors } from '@/lib/api-errors';
import { getStationHydrologicalAnalytics } from '@/services/hydrological-analytics';

export const runtime = 'nodejs';

export async function GET(
  _request: Request,
  context: { params: Promise<{ stationId: string }> },
): Promise<Response> {
  return withApiErrors(async () => {
    const { stationId } = await context.params;
    const normalizedStationId = stationId.trim();
    if (!normalizedStationId || normalizedStationId.length > 50) {
      return errorResponse('station_id must be a non-empty string of at most 50 characters.', 400);
    }

    const analytics = await getStationHydrologicalAnalytics(normalizedStationId);
    if (
      analytics.station_metadata_status === 'MISSING_STATION_METADATA'
      && analytics.data_quality.observation_status === 'MISSING_OBSERVATION'
    ) {
      return errorResponse('Station was not found.', 404);
    }
    return Response.json(analytics, {
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}
