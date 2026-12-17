import {
  LIVE_BILLING_REFUSED_MESSAGE,
  MANUAL_UNCONFIGURED_MESSAGE,
  STRIPE_DISABLED_MESSAGE,
} from './config';

/**
 * Non-secret configuration and secrets are both read from the Worker env
 * or process.env. Nothing in this module is safe to send to the browser
 * except the derived status flags in policy.ts.
 */
export interface AppEnv {
  SESSION_SECRET?: string;
  GEMINI_API_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_MEMBER_MONTHLY?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  /** Must be the exact string "true" before any sk_live_/pk_live_/rk_live_ key is accepted. */
  STRIPE_ALLOW_LIVE?: string;
  ADMIN_EMAILS?: string;
  MANUAL_PAYMENT_PAYEE?: string;
  MANUAL_PAYMENT_FPS?: string;
  MANUAL_PAYMENT_BANK?: string;
  MANUAL_PAYMENT_ACCOUNT?: string;
  MANUAL_PAYMENT_PAYME?: string;
  MANUAL_PAYMENT_NOTE?: string;
  SITE_URL?: string;
  CONTACT_EMAIL?: string;
  LEGAL_ENTITY_NAME?: string;
}

const ENV_KEYS: (keyof AppEnv)[] = [
  'SESSION_SECRET',
  'GEMINI_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_MEMBER_MONTHLY',
  'STRIPE_PUBLISHABLE_KEY',
  'STRIPE_ALLOW_LIVE',
  'ADMIN_EMAILS',
  'MANUAL_PAYMENT_PAYEE',
  'MANUAL_PAYMENT_FPS',
  'MANUAL_PAYMENT_BANK',
  'MANUAL_PAYMENT_ACCOUNT',
  'MANUAL_PAYMENT_PAYME',
  'MANUAL_PAYMENT_NOTE',
  'SITE_URL',
  'CONTACT_EMAIL',
  'LEGAL_ENTITY_NAME',
];

export function readEnv(source: object): AppEnv {
  const record = source as Record<string, unknown>;
  const env: AppEnv = {};
  for (const key of ENV_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      env[key] = value.trim();
    }
  }
  return env;
}

export function hasSessionSecret(env: AppEnv): boolean {
  return typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length >= 16;
}

export function allowLiveBilling(env: AppEnv): boolean {
  return env.STRIPE_ALLOW_LIVE === 'true';
}

export function isLiveStripeKey(value: string | undefined): boolean {
  if (!value) return false;
  return (
    value.startsWith('sk_live_') ||
    value.startsWith('rk_live_') ||
    value.startsWith('pk_live_')
  );
}

export function isTestStripeKey(value: string | undefined): boolean {
  if (!value) return false;
  return value.startsWith('sk_test_') || value.startsWith('rk_test_');
}

export type StripeMode = 'unconfigured' | 'live_refused' | 'test' | 'live';

/** Key mode only. Checkout still needs a Price ID and webhook secret. */
export function stripeState(env: AppEnv): StripeMode {
  const secret = env.STRIPE_SECRET_KEY;
  const publishable = env.STRIPE_PUBLISHABLE_KEY;
  if (!secret && !publishable) return 'unconfigured';
  if ((isLiveStripeKey(secret) || isLiveStripeKey(publishable)) && !allowLiveBilling(env)) {
    return 'live_refused';
  }
  if (isLiveStripeKey(secret)) return 'live';
  if (isTestStripeKey(secret)) return 'test';
  return 'unconfigured';
}

export function stripeCheckoutReady(env: AppEnv): boolean {
  const state = stripeState(env);
  if (state !== 'test' && state !== 'live') return false;
  if (!env.STRIPE_WEBHOOK_SECRET) return false;
  if (!env.STRIPE_PRICE_MEMBER_MONTHLY) return false;
  return true;
}

export interface ManualInstructions {
  configured: boolean;
  message: string;
  payee: string | null;
  fps: string | null;
  bankName: string | null;
  bankAccount: string | null;
  payme: string | null;
  note: string | null;
}

/**
 * Receiving instructions come only from the environment.
 * Missing values stay null. This function never fills in demo bank,
 * FPS, or PayMe accounts.
 */
export function readManualInstructions(env: AppEnv): ManualInstructions {
  const payee = env.MANUAL_PAYMENT_PAYEE ?? null;
  const fps = env.MANUAL_PAYMENT_FPS ?? null;
  const bankName = env.MANUAL_PAYMENT_BANK ?? null;
  const bankAccount = env.MANUAL_PAYMENT_ACCOUNT ?? null;
  const payme = env.MANUAL_PAYMENT_PAYME ?? null;
  const note = env.MANUAL_PAYMENT_NOTE ?? null;
  const configured = Boolean(fps || payme || (bankName && bankAccount));
  if (!configured) {
    return {
      configured: false,
      message: MANUAL_UNCONFIGURED_MESSAGE,
      payee: null,
      fps: null,
      bankName: null,
      bankAccount: null,
      payme: null,
      note: null,
    };
  }
  return {
    configured: true,
    message: '請轉帳到以下收款資料，並在備註填上訂單參考編號。上傳收據不會自動開通會員。',
    payee,
    fps,
    bankName,
    bankAccount,
    payme,
    note,
  };
}

export function adminEmailSet(env: AppEnv): Set<string> {
  const raw = env.ADMIN_EMAILS ?? '';
  return new Set(
    raw
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function publicOrigin(request: Request, env: AppEnv): string {
  if (env.SITE_URL) {
    try {
      const url = new URL(env.SITE_URL);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      /* fall through to the request origin */
    }
  }
  return new URL(request.url).origin;
}

export function stripeDisabledBody(): { code: string; message: string } {
  return { code: 'stripe_unconfigured', message: STRIPE_DISABLED_MESSAGE };
}

export function liveBillingRefusedBody(): { code: string; message: string } {
  return { code: 'live_billing_disabled', message: LIVE_BILLING_REFUSED_MESSAGE };
}
