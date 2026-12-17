import {
  FEATURE_LABELS,
  PRICING_NOTICE,
  formatHkd,
  manualPlan,
  type MembershipConfig,
} from './config';
import {
  hasSessionSecret,
  readManualInstructions,
  stripeCheckoutReady,
  stripeState,
  type AppEnv,
  type StripeMode,
} from './env';
import type { MembershipRepository, MembershipRow, UserRow } from './repository';
import { readSession, type SessionContext } from './session';

export type AiFeature = 'ocr' | 'photoGrade' | 'serverTextGrade';

export interface PolicyContext extends SessionContext {
  config: MembershipConfig;
}

export type DatabaseKind = 'd1' | 'memory' | 'unavailable';

export function isMembershipActive(row: MembershipRow | null, now: number): boolean {
  if (!row) return false;
  if (row.status !== 'active' && row.status !== 'trialing') return false;
  if (row.currentPeriodEnd != null && row.currentPeriodEnd < now) return false;
  return true;
}

export function manualPaymentsConfigured(env: AppEnv): boolean {
  return readManualInstructions(env).configured;
}

export function manualAmountReady(config: MembershipConfig): boolean {
  const plan = manualPlan(config);
  return Boolean(plan && plan.amountCents != null && plan.amountCents > 0 && plan.durationDays);
}

export function isCollecting(ctx: PolicyContext): boolean {
  if (ctx.config.pricingStatus !== 'approved') return false;
  const manual = manualPaymentsConfigured(ctx.env) && manualAmountReady(ctx.config);
  return manual || stripeCheckoutReady(ctx.env);
}

export function gatesEnforced(ctx: PolicyContext): boolean {
  if (ctx.config.enforceMemberGates) return true;
  if (ctx.config.autoEnforceWhenCollecting && isCollecting(ctx)) return true;
  return false;
}

export function publicMembership(row: MembershipRow | null, now: number) {
  if (
    row &&
    (row.status === 'active' || row.status === 'trialing') &&
    row.currentPeriodEnd != null &&
    row.currentPeriodEnd < now
  ) {
    return {
      active: false,
      status: 'expired' as const,
      source: row.source,
      planId: row.planId,
      currentPeriodStart: row.currentPeriodStart,
      currentPeriodEnd: row.currentPeriodEnd,
    };
  }
  return {
    active: isMembershipActive(row, now),
    status: row?.status ?? ('none' as const),
    source: row?.source ?? null,
    planId: row?.planId ?? null,
    currentPeriodStart: row?.currentPeriodStart ?? null,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
  };
}

export function publicUser(user: UserRow) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
  };
}

export function buildPublicConfig(ctx: PolicyContext) {
  const collecting = isCollecting(ctx);
  const stripe = stripeState(ctx.env);
  return {
    site: 'dictmaster',
    pricingStatus: ctx.config.pricingStatus,
    pricingNotice: ctx.config.pricingStatus === 'approved' ? null : PRICING_NOTICE,
    collecting,
    currency: ctx.config.currency,
    plans: ctx.config.plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      billing: plan.billing,
      interval: plan.interval ?? null,
      durationDays: plan.durationDays ?? null,
      amountCents: plan.amountCents,
      amountLabel: formatHkd(plan.amountCents),
    })),
    freeFeatures: ctx.config.freeFeatures,
    memberFeatures: ctx.config.memberFeatures,
    featureLabels: FEATURE_LABELS,
    gatesEnforced: gatesEnforced(ctx),
    stripe,
    stripeCheckoutEnabled: collecting && stripeCheckoutReady(ctx.env),
    manualPaymentsConfigured: manualPaymentsConfigured(ctx.env),
    contactEmail: ctx.env.CONTACT_EMAIL ?? null,
    legalEntityName: ctx.env.LEGAL_ENTITY_NAME ?? null,
  };
}

export async function buildHealth(ctx: PolicyContext & { database: DatabaseKind }) {
  let database = ctx.database;
  if (database !== 'unavailable') {
    try {
      await ctx.repo.ping();
    } catch {
      database = 'unavailable';
    }
  }
  return {
    ok: true,
    site: 'dictmaster',
    stripe: stripeState(ctx.env) satisfies StripeMode,
    localPayments: manualPaymentsConfigured(ctx.env) ? 'configured' : 'unconfigured',
    sessionSecret: hasSessionSecret(ctx.env),
    database,
  };
}

export function hkDay(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
}

/**
 * Server-side entitlement check for AI routes.
 * Returns null when the request may continue.
 * While gates are off, anonymous use stays allowed so dictation is not
 * locked before the founder approves prices.
 */
export async function enforceAiFeature(
  request: Request,
  ctx: PolicyContext,
  feature: AiFeature,
): Promise<Response | null> {
  if (!gatesEnforced(ctx)) return null;
  if (!ctx.config.memberFeatures[feature]) return null;
  const session = await readSession(request, ctx);
  if (!session) {
    return json(
      {
        ok: false,
        code: 'auth_required',
        error: '請先登入。此 AI 功能屬於會員功能。',
        pricingNotice: ctx.config.pricingStatus === 'approved' ? null : PRICING_NOTICE,
      },
      401,
    );
  }
  const membership = await ctx.repo.getMembership(session.user.id);
  if (isMembershipActive(membership, ctx.now())) return null;
  const quota = ctx.config.freeQuotasWhenEnforced[feature];
  if (quota > 0) {
    const day = hkDay(ctx.now());
    const used = await ctx.repo.getUsage(session.user.id, day, feature);
    if (used < quota) {
      await ctx.repo.incrementUsage(session.user.id, day, feature);
      return null;
    }
  }
  return json(
    {
      ok: false,
      code: 'membership_required',
      error: '此 AI 功能屬於會員功能。基本默書朗讀仍可免費使用。',
      pricingNotice: ctx.config.pricingStatus === 'approved' ? null : PRICING_NOTICE,
    },
    403,
  );
}

export function json(body: unknown, status = 200, headers?: Headers): Response {
  const responseHeaders = headers ?? new Headers();
  if (!responseHeaders.has('content-type')) {
    responseHeaders.set('content-type', 'application/json; charset=utf-8');
  }
  responseHeaders.set('cache-control', 'no-store');
  responseHeaders.set('x-content-type-options', 'nosniff');
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

export type { MembershipRepository };
