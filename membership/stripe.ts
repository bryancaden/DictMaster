import { subscriptionPlan, type MembershipConfig } from './config';
import { hmacSha256Hex, randomId, timingSafeEqualStr } from './crypto';
import { HttpError } from './errors';
import {
  allowLiveBilling,
  liveBillingRefusedBody,
  stripeCheckoutReady,
  stripeDisabledBody,
  stripeState,
  type AppEnv,
} from './env';
import type { MembershipRepository, MembershipRow } from './repository';

export interface StripeApplyContext {
  env: AppEnv;
  repo: MembershipRepository;
  config: MembershipConfig;
  now: () => number;
}

interface StripeEvent {
  id: string;
  type: string;
  livemode?: boolean;
  data?: { object?: Record<string, unknown> };
}

export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowMs: number,
  toleranceSec = 300,
): Promise<boolean> {
  if (!header || !secret) return false;
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=');
    if (key === 't' && value) timestamp = value;
    if (key === 'v1' && value) signatures.push(value.trim().toLowerCase());
  }
  if (!/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  const skew = Math.abs(nowMs / 1000 - Number(timestamp));
  if (skew > toleranceSec) return false;
  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((signature) => timingSafeEqualStr(expected, signature));
}

/**
 * Blocks live secret and publishable keys unless STRIPE_ALLOW_LIVE=true.
 * Returns a disabled response body when checkout cannot run.
 */
export function assertStripeCheckoutAllowed(env: AppEnv):
  | { ok: true }
  | { ok: false; status: number; code: string; message: string } {
  const state = stripeState(env);
  if (state === 'live_refused') {
    const body = liveBillingRefusedBody();
    return { ok: false, status: 403, ...body };
  }
  if (!stripeCheckoutReady(env)) {
    const body = stripeDisabledBody();
    return { ok: false, status: 503, ...body };
  }
  return { ok: true };
}

export function assertStripePortalAllowed(env: AppEnv):
  | { ok: true }
  | { ok: false; status: number; code: string; message: string } {
  const state = stripeState(env);
  if (state === 'live_refused') {
    const body = liveBillingRefusedBody();
    return { ok: false, status: 403, ...body };
  }
  if (state !== 'test' && state !== 'live') {
    const body = stripeDisabledBody();
    return { ok: false, status: 503, ...body };
  }
  return { ok: true };
}

function redactSecrets(message: string): string {
  return message
    .replace(/\b([sr]k_(?:live|test)_)[A-Za-z0-9]+/g, '$1redacted')
    .replace(/\b(whsec_)[A-Za-z0-9]+/g, '$1redacted')
    .replace(/\b(pk_(?:live|test)_)[A-Za-z0-9]+/g, '$1redacted');
}

async function stripePost(
  env: AppEnv,
  fetchImpl: typeof fetch,
  path: string,
  params: URLSearchParams,
  idempotencyKey: string,
): Promise<Record<string, unknown>> {
  const secret = env.STRIPE_SECRET_KEY;
  if (!secret) throw new HttpError(503, 'stripe_unconfigured', 'Stripe 結帳尚未啟用。');
  const response = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': idempotencyKey,
    },
    body: params,
  });
  const payload = (await response.json().catch(() => null)) as
    | { error?: { message?: string }; url?: string; id?: string }
    | null;
  if (!response.ok) {
    const stripeMessage = payload?.error?.message ? redactSecrets(payload.error.message) : '';
    console.error(JSON.stringify({ msg: 'stripe_request_failed', path, status: response.status, stripeMessage }));
    throw new HttpError(502, 'stripe_error', '未能連接 Stripe，請稍後再試。');
  }
  return (payload ?? {}) as Record<string, unknown>;
}

export async function createSubscriptionCheckout(options: {
  env: AppEnv;
  fetchImpl: typeof fetch;
  userId: string;
  email: string;
  customerId: string | null;
  origin: string;
  config: MembershipConfig;
}): Promise<string> {
  const plan = subscriptionPlan(options.config);
  const price = options.env.STRIPE_PRICE_MEMBER_MONTHLY;
  if (!plan || !price) {
    throw new HttpError(503, 'stripe_unconfigured', 'Stripe 結帳尚未啟用。');
  }
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  params.set('success_url', `${options.origin}/billing/success`);
  params.set('cancel_url', `${options.origin}/billing/cancel`);
  params.set('client_reference_id', options.userId);
  params.set('metadata[user_id]', options.userId);
  params.set('line_items[0][price]', price);
  params.set('line_items[0][quantity]', '1');
  params.set('subscription_data[metadata][user_id]', options.userId);
  params.set('allow_promotion_codes', 'true');
  if (options.customerId) params.set('customer', options.customerId);
  else params.set('customer_email', options.email);
  const session = await stripePost(
    options.env,
    options.fetchImpl,
    'checkout/sessions',
    params,
    `checkout:${options.userId}:${plan.id}`,
  );
  if (typeof session.url !== 'string' || !session.url) {
    throw new HttpError(502, 'stripe_error', 'Stripe 沒有返回結帳網址。');
  }
  return session.url;
}

export async function createBillingPortal(options: {
  env: AppEnv;
  fetchImpl: typeof fetch;
  customerId: string;
  origin: string;
}): Promise<string> {
  const params = new URLSearchParams();
  params.set('customer', options.customerId);
  params.set('return_url', `${options.origin}/account`);
  const session = await stripePost(
    options.env,
    options.fetchImpl,
    'billing_portal/sessions',
    params,
    `portal:${options.customerId}:${randomId()}`,
  );
  if (typeof session.url !== 'string' || !session.url) {
    throw new HttpError(502, 'stripe_error', 'Stripe 沒有返回帳單管理網址。');
  }
  return session.url;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function secondsToMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 1000);
}

async function resolveUserId(
  repo: MembershipRepository,
  hints: { userId?: string | null; customerId?: string | null; subscriptionId?: string | null },
): Promise<string | null> {
  if (hints.userId) return hints.userId;
  if (hints.customerId) {
    const byCustomer = await repo.findMembershipByStripeCustomer(hints.customerId);
    if (byCustomer) return byCustomer.userId;
  }
  if (hints.subscriptionId) {
    const bySubscription = await repo.findMembershipByStripeSubscription(hints.subscriptionId);
    if (bySubscription) return bySubscription.userId;
  }
  return null;
}

async function writeMembership(
  repo: MembershipRepository,
  row: MembershipRow,
): Promise<void> {
  await repo.upsertMembership(row);
}

/**
 * Applies a verified Stripe event. Callers must verify the signature first.
 * State is absolute (status + period end), so delivering the same event twice
 * does not stack time. Entitlement is never granted from a browser redirect.
 */
export async function applyStripeEvent(
  event: StripeEvent,
  ctx: StripeApplyContext,
): Promise<{ granted: boolean }> {
  const object = event.data?.object ?? {};
  const now = ctx.now();
  const plan = subscriptionPlan(ctx.config);

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const userId = await resolveUserId(ctx.repo, {
      userId: asString(object.client_reference_id) || asString(asObject(object.metadata)?.user_id),
      customerId: asString(object.customer) || asString(asObject(object.customer)?.id),
      subscriptionId: asString(object.subscription),
    });
    if (!userId) return { granted: false };
    const customerId = asString(object.customer) || asString(asObject(object.customer)?.id);
    const subscription = asObject(object.subscription);
    const subscriptionId = asString(object.subscription) || asString(subscription?.id);
    const paid =
      object.payment_status === 'paid' || object.payment_status === 'no_payment_required';
    const existing = await ctx.repo.getMembership(userId);
    if (object.mode !== 'subscription' || !paid) {
      if (customerId || subscriptionId) {
        await writeMembership(ctx.repo, blankMembership(userId, existing, now, {
          stripeCustomerId: customerId ?? existing?.stripeCustomerId ?? null,
          stripeSubscriptionId: subscriptionId ?? existing?.stripeSubscriptionId ?? null,
        }));
      }
      return { granted: false };
    }
    const periodEnd =
      secondsToMs(subscription?.current_period_end) ??
      now + ctx.config.provisionalStripePeriodDays * 86_400_000;
    const periodStart = secondsToMs(subscription?.current_period_start) ?? now;
    await writeMembership(ctx.repo, {
      userId,
      status: 'active',
      source: 'stripe',
      planId: plan?.id ?? existing?.planId ?? null,
      currentPeriodStart: periodStart,
      currentPeriodEnd: Math.max(periodEnd, existing?.currentPeriodEnd ?? 0),
      stripeCustomerId: customerId ?? existing?.stripeCustomerId ?? null,
      stripeSubscriptionId: subscriptionId ?? existing?.stripeSubscriptionId ?? null,
      updatedAt: now,
    });
    await audit(ctx, userId, event, 'active');
    return { granted: true };
  }

  if (
    event.type === 'customer.subscription.created' ||
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    const metadata = asObject(object.metadata);
    const userId = await resolveUserId(ctx.repo, {
      userId: asString(metadata?.user_id),
      customerId: asString(object.customer),
      subscriptionId: asString(object.id),
    });
    if (!userId) return { granted: false };
    const existing = await ctx.repo.getMembership(userId);
    const status = asString(object.status);
    const deleted = event.type === 'customer.subscription.deleted';
    const active = !deleted && (status === 'active' || status === 'trialing');
    const pastDue = !deleted && (status === 'past_due' || status === 'unpaid');
    const nextStatus = active ? (status === 'trialing' ? 'trialing' : 'active') : pastDue ? 'past_due' : 'canceled';
    const periodEnd = active
      ? secondsToMs(object.current_period_end) ?? existing?.currentPeriodEnd ?? null
      : now;
    await writeMembership(ctx.repo, {
      userId,
      status: nextStatus,
      source: active || pastDue ? 'stripe' : existing?.source ?? 'stripe',
      planId: plan?.id ?? existing?.planId ?? null,
      currentPeriodStart: secondsToMs(object.current_period_start) ?? existing?.currentPeriodStart ?? now,
      currentPeriodEnd: periodEnd,
      stripeCustomerId: asString(object.customer) ?? existing?.stripeCustomerId ?? null,
      stripeSubscriptionId: asString(object.id) ?? existing?.stripeSubscriptionId ?? null,
      updatedAt: now,
    });
    await audit(ctx, userId, event, nextStatus);
    return { granted: active };
  }

  if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    const lines = asObject(object.lines);
    const firstLine = Array.isArray(lines?.data) ? asObject(lines.data[0]) : null;
    const period = asObject(firstLine?.period);
    const parent = asObject(object.parent);
    const parentSub = asObject(parent?.subscription_details);
    const userId = await resolveUserId(ctx.repo, {
      userId:
        asString(asObject(object.metadata)?.user_id) ||
        asString(asObject(object.subscription_details)?.metadata && asObject(asObject(object.subscription_details)?.metadata)?.user_id) ||
        asString(asObject(parentSub?.metadata)?.user_id),
      customerId: asString(object.customer),
      subscriptionId: asString(object.subscription),
    });
    if (!userId) return { granted: false };
    const existing = await ctx.repo.getMembership(userId);
    if (event.type === 'invoice.payment_failed') {
      await writeMembership(ctx.repo, {
        ...(existing ?? blankMembership(userId, null, now, {})),
        userId,
        status: 'past_due',
        source: 'stripe',
        updatedAt: now,
      });
      await audit(ctx, userId, event, 'past_due');
      return { granted: false };
    }
    const periodEnd = secondsToMs(period?.end) ?? existing?.currentPeriodEnd ?? now + ctx.config.provisionalStripePeriodDays * 86_400_000;
    await writeMembership(ctx.repo, {
      userId,
      status: 'active',
      source: 'stripe',
      planId: plan?.id ?? existing?.planId ?? null,
      currentPeriodStart: secondsToMs(period?.start) ?? existing?.currentPeriodStart ?? now,
      currentPeriodEnd: periodEnd,
      stripeCustomerId: asString(object.customer) ?? existing?.stripeCustomerId ?? null,
      stripeSubscriptionId: asString(object.subscription) ?? existing?.stripeSubscriptionId ?? null,
      updatedAt: now,
    });
    await audit(ctx, userId, event, 'active');
    return { granted: true };
  }

  return { granted: false };
}

function blankMembership(
  userId: string,
  existing: MembershipRow | null,
  now: number,
  patch: Partial<MembershipRow>,
): MembershipRow {
  return {
    userId,
    status: existing?.status ?? 'canceled',
    source: existing?.source ?? null,
    planId: existing?.planId ?? null,
    currentPeriodStart: existing?.currentPeriodStart ?? null,
    currentPeriodEnd: existing?.currentPeriodEnd ?? null,
    stripeCustomerId: existing?.stripeCustomerId ?? null,
    stripeSubscriptionId: existing?.stripeSubscriptionId ?? null,
    updatedAt: now,
    ...patch,
  };
}

async function audit(
  ctx: StripeApplyContext,
  userId: string,
  event: StripeEvent,
  status: string,
): Promise<void> {
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: null,
    action: 'membership.stripe_sync',
    targetType: 'user',
    targetId: userId,
    detail: JSON.stringify({ eventId: event.id, eventType: event.type, status }),
    createdAt: ctx.now(),
  });
}

export function liveEventBlocked(event: { livemode?: boolean }, env: AppEnv): boolean {
  return event.livemode === true && !allowLiveBilling(env);
}
