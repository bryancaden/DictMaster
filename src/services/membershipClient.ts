import { useEffect, useState } from 'react';
import { PRICING_NOTICE } from '../../membership/config';

export interface PublicPlan {
  id: string;
  name: string;
  description: string;
  billing: 'subscription' | 'manual_term';
  interval: 'month' | null;
  durationDays: number | null;
  amountCents: number | null;
  amountLabel: string;
}

export interface PublicConfig {
  site: string;
  pricingStatus: 'draft' | 'approved';
  pricingNotice: string | null;
  collecting: boolean;
  currency: string;
  plans: PublicPlan[];
  freeFeatures: Record<string, boolean>;
  memberFeatures: Record<string, boolean>;
  featureLabels: { free: readonly string[]; member: readonly string[] };
  gatesEnforced: boolean;
  stripe: 'unconfigured' | 'live_refused' | 'test' | 'live';
  stripeCheckoutEnabled: boolean;
  manualPaymentsConfigured: boolean;
  contactEmail: string | null;
  legalEntityName: string | null;
}

export interface AccountState {
  user: { id: string; email: string; displayName: string; role: 'user' | 'admin' };
  membership: {
    active: boolean;
    status: string;
    source: string | null;
    planId: string | null;
    currentPeriodStart: number | null;
    currentPeriodEnd: number | null;
  };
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

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return data;
}

export async function fetchPublicConfig(): Promise<PublicConfig | null> {
  const res = await fetch('/api/public/config', { credentials: 'include' });
  if (!res.ok) return null;
  return (await res.json()) as PublicConfig;
}

export async function fetchAccount(): Promise<AccountState | null> {
  const res = await fetch('/api/account', { credentials: 'include' });
  if (!res.ok) return null;
  return (await res.json()) as AccountState;
}

export async function fetchManualInstructions(): Promise<ManualInstructions | null> {
  const res = await fetch('/api/billing/manual/instructions', { credentials: 'include' });
  if (!res.ok) return null;
  return (await res.json()) as ManualInstructions;
}

export function useMembership() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancel = false;
    Promise.all([fetchPublicConfig(), fetchAccount()])
      .then(([nextConfig, nextAccount]) => {
        if (cancel) return;
        setConfig(nextConfig);
        setAccount(nextAccount);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancel) setLoaded(true);
      });
    return () => {
      cancel = true;
    };
  }, []);

  const gatesEnforced = Boolean(config?.gatesEnforced);
  const member = Boolean(account?.membership.active);
  return {
    config,
    account,
    loaded,
    pricingNotice: config?.pricingNotice || (!config?.collecting ? PRICING_NOTICE : null),
    ocrBlocked: loaded && gatesEnforced && !member,
    photoBlocked: loaded && gatesEnforced && !member,
  };
}

export async function postJson(path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await parseJson(res);
  return { ok: res.ok, status: res.status, data };
}

export function formatMemberDate(ms: number | null): string {
  if (!ms) return '未有期限';
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(ms));
}

export function membershipLabel(status: string, active: boolean): string {
  if (active) return '會員有效';
  if (status === 'past_due') return '付款逾期，會員暫停';
  if (status === 'expired') return '會員已過期';
  if (status === 'canceled') return '會員已取消';
  return '尚未成為會員';
}
