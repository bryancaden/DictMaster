// GET /api/health
// The Cloudflare Worker in worker.ts is the production entry and handles this
// route itself. This Pages function stays aligned with that response.
import { createWorkerContext } from '../../membership/context';
import { handleMembershipRequest } from '../../membership/router';

export async function onRequest(context: { request: Request; env?: object }): Promise<Response> {
  const ctx = createWorkerContext(context.env ?? {}, {});
  const response = await handleMembershipRequest(context.request, ctx);
  return response ?? new Response('not found', { status: 404 });
}
