import { errorResponse, withApiErrors } from '@/lib/api-errors';
import { getStationIntelligence } from '@/services/station-intelligence';

export const runtime = 'nodejs';

export async function GET(
  _request: Request,
  context: { params: Promise<{ stationId: string }> },
): Promise<Response> {
  return withApiErrors(async () => {
    const { stationId } = await context.params;
    const normalizedStationId = stationId.trim();
    if (!normalizedStationId || normalizedStationId.length > 50) {
      return errorResponse(
        'station_id must be a non-empty string of at most 50 characters.',
        400,
      );
    }
    const intelligence = await getStationIntelligence(normalizedStationId);
    if (!intelligence) {
      return errorResponse('Station was not found.', 404);
    }
    return Response.json(intelligence, {
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}
