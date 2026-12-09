import { errorResponse, withApiErrors } from '@/lib/api-errors';
import { verifyBearerToken } from '@/lib/auth';
import { runHydrologicalEvaluation } from '@/services/hydrological-evaluation-orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const claims = verifyBearerToken(request);
  if (claims instanceof Response) return claims;
  if (claims.role.toLowerCase() !== 'admin') {
    return errorResponse('Administrator authorization is required.', 403);
  }
  return withApiErrors(async () => {
    if ((await request.text()).trim()) {
      return errorResponse('This endpoint does not accept a request body.', 400);
    }
    return Response.json(await runHydrologicalEvaluation());
  });
}
