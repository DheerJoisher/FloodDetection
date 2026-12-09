import { errorResponse, withApiErrors } from '@/lib/api-errors';
import { verifyBearerToken } from '@/lib/auth';
import { runDischargeForecastOrchestration } from '@/services/discharge-forecast-orchestrator';

export const runtime = 'nodejs';

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function POST(request: Request): Promise<Response> {
  const claims = verifyBearerToken(request);
  if (claims instanceof Response) return claims;
  if (claims.role.toLowerCase() !== 'admin') {
    return errorResponse('Administrator authorization is required.', 403);
  }

  return withApiErrors(async () => {
    let body: unknown = {};
    const rawBody = await request.text();
    if (rawBody.trim()) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return errorResponse('Request body must be valid JSON.', 400);
      }
    }
    if (
      typeof body !== 'object'
      || body === null
      || Array.isArray(body)
      || Object.keys(body).some((key) => key !== 'feature_date')
    ) {
      return errorResponse('Request body may contain only feature_date.', 400);
    }
    const featureDateValue = (body as { feature_date?: unknown }).feature_date;
    if (
      featureDateValue !== undefined
      && (typeof featureDateValue !== 'string' || !isValidDate(featureDateValue))
    ) {
      return errorResponse('feature_date must be a valid YYYY-MM-DD date.', 400);
    }
    const summary = await runDischargeForecastOrchestration(
      featureDateValue as string | undefined,
    );
    return Response.json(summary);
  });
}
