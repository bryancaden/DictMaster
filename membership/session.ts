import { hmacSha256B64Url } from './crypto';
import { HttpError } from './errors';
import { hasSessionSecret, type AppEnv } from './env';
import type { MembershipRepository, UserRow } from './repository';

export const SESSION_COOKIE = 'dm_session';

export interface SessionContext {
  env: AppEnv;
  repo: MembershipRepository;
  now: () => number;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export async function hashSessionToken(secret: string, token: string): Promise<string> {
  return hmacSha256B64Url(secret, `dictmaster-session:${token}`);
}

export async function readSession(
  request: Request,
  ctx: SessionContext,
): Promise<{ sessionId: string; user: UserRow } | null> {
  if (!hasSessionSecret(ctx.env)) return null;
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await hashSessionToken(ctx.env.SESSION_SECRET as string, token);
  const found = await ctx.repo.findSession(tokenHash);
  if (!found) return null;
  if (found.session.expiresAt <= ctx.now()) {
    await ctx.repo.deleteSession(found.session.id);
    return null;
  }
  return { sessionId: found.session.id, user: found.user };
}

function cookieBase(request: Request, value: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:';
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function sessionCookie(request: Request, token: string, maxAgeSec: number): string {
  return cookieBase(request, encodeURIComponent(token), maxAgeSec);
}

export function clearSessionCookie(request: Request): string {
  return cookieBase(request, '', 0);
}

/** Browser mutations must come from this site. Webhooks do not use this check. */
export function assertSameOrigin(request: Request): void {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
  const origin = request.headers.get('origin');
  if (!origin) return;
  let expected: string;
  try {
    expected = new URL(request.url).origin;
  } catch {
    throw new HttpError(403, 'bad_origin', '來源不符。');
  }
  if (origin !== expected) throw new HttpError(403, 'bad_origin', '來源不符。');
}
