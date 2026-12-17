/**
 * DictMaster membership, pricing, and free/member boundary.
 *
 * Bryan has NOT approved official prices or the final free vs paid split.
 * This file is the only place those decisions live. Do not scatter prices,
 * quotas, or feature gates through UI components or route handlers.
 *
 * While `pricingStatus` is `draft`:
 * - Checkout and manual orders stay disabled.
 * - The site must show 「價錢未核定，網站尚未開始收款」.
 * - Basic dictation keeps working. AI routes stay open unless
 *   `enforceMemberGates` is turned on, or payments are actually approved
 *   and configured (`autoEnforceWhenCollecting`).
 *
 * Change `pricingStatus` to `approved` and fill in `amountCents` only after
 * the founder signs off. Stripe Price IDs still come from the environment,
 * never from this file.
 */

export const PRICING_NOTICE = '價錢未核定，網站尚未開始收款';
export const MANUAL_UNCONFIGURED_MESSAGE = '收款資料尚未設定';
export const STRIPE_DISABLED_MESSAGE = 'Stripe 結帳尚未啟用';
export const LIVE_BILLING_REFUSED_MESSAGE =
  '已拒絕使用正式 Stripe 金鑰。未設定 STRIPE_ALLOW_LIVE=true 之前，不會啟用正式收款。';

export type PricingStatus = 'draft' | 'approved';
export type PlanBilling = 'subscription' | 'manual_term';

export interface MembershipPlan {
  id: string;
  name: string;
  description: string;
  billing: PlanBilling;
  /** Stripe recurring interval. Manual plans use durationDays instead. */
  interval?: 'month';
  /** Fixed term length after an admin confirms funds were received. */
  durationDays?: number;
  /**
   * Minor currency units (HK cents). `null` means the founder has not set a price.
   * A null or non-positive amount cannot be charged.
   */
  amountCents: number | null;
  /** Env var that holds the Stripe Price ID for this plan. Never a secret key. */
  stripePriceEnv?: 'STRIPE_PRICE_MEMBER_MONTHLY';
}

export interface MembershipConfig {
  pricingStatus: PricingStatus;
  pricingNotice: string;
  currency: 'HKD';
  plans: MembershipPlan[];
  /** Always available, including for families who never pay. */
  freeFeatures: {
    dictationPlayback: boolean;
    speechVoices: boolean;
    printSheets: boolean;
    selfCheck: boolean;
    localLibrary: boolean;
    localHistory: boolean;
    clientTextGrade: boolean;
  };
  /** AI-heavy or account features. Server checks these when gates are on. */
  memberFeatures: {
    ocr: boolean;
    photoGrade: boolean;
    serverTextGrade: boolean;
    cloudRecords: boolean;
  };
  /**
   * Force member checks even before any payment path is live.
   * Leave false until prices are approved, otherwise families cannot use AI
   * and also cannot pay.
   */
  enforceMemberGates: boolean;
  /**
   * When true, member gates turn on by themselves once pricing is approved
   * and at least one payment path is fully configured.
   */
  autoEnforceWhenCollecting: boolean;
  /**
   * Daily taste of AI for a signed-in non-member, used only while gates are on.
   * Zero means the feature is member-only. Counts reset on the Hong Kong calendar day.
   */
  freeQuotasWhenEnforced: {
    ocr: number;
    photoGrade: number;
    serverTextGrade: number;
  };
  /**
   * Web Crypto PBKDF2-SHA-256. This runs in native code inside Workers.
   * 100,000 iterations is the Workers-safe default: high enough to slow
   * offline guessing, low enough to stay inside free/standard CPU budgets.
   * Do not switch this to bcrypt or scrypt in JavaScript.
   * Verification refuses stored hashes above pbkdf2MaxVerifyIterations so a
   * tampered row cannot pin the isolate.
   */
  password: {
    pbkdf2Iterations: number;
    pbkdf2MaxVerifyIterations: number;
    minLength: number;
    maxLength: number;
  };
  sessionTtlDays: number;
  receiptMaxBytes: number;
  /** Provisional Stripe period if a paid checkout session has no expanded subscription yet. */
  provisionalStripePeriodDays: number;
}

export const membershipConfig: MembershipConfig = {
  pricingStatus: 'draft',
  pricingNotice: PRICING_NOTICE,
  currency: 'HKD',
  plans: [
    {
      id: 'member-monthly',
      name: '會員月費（草稿）',
      description: 'Stripe 自動續訂。價錢未核定，現時不會建立結帳。',
      billing: 'subscription',
      interval: 'month',
      amountCents: null,
      stripePriceEnv: 'STRIPE_PRICE_MEMBER_MONTHLY',
    },
    {
      id: 'member-term',
      name: '學期會員（草稿）',
      description: '人手轉帳，固定期限。管理員核對收據並確認款項到帳後才生效。',
      billing: 'manual_term',
      durationDays: 120,
      amountCents: null,
    },
  ],
  freeFeatures: {
    dictationPlayback: true,
    speechVoices: true,
    printSheets: true,
    selfCheck: true,
    localLibrary: true,
    localHistory: true,
    clientTextGrade: true,
  },
  memberFeatures: {
    ocr: true,
    photoGrade: true,
    serverTextGrade: true,
    cloudRecords: true,
  },
  enforceMemberGates: false,
  autoEnforceWhenCollecting: true,
  freeQuotasWhenEnforced: {
    ocr: 0,
    photoGrade: 0,
    serverTextGrade: 0,
  },
  password: {
    pbkdf2Iterations: 100_000,
    pbkdf2MaxVerifyIterations: 200_000,
    minLength: 8,
    maxLength: 200,
  },
  sessionTtlDays: 30,
  receiptMaxBytes: 8 * 1024 * 1024,
  provisionalStripePeriodDays: 32,
};

export const FEATURE_LABELS = {
  free: [
    '基本默書朗讀（粵語、普通話、英語）',
    '列印默書紙',
    '學生自行核對',
    '這部裝置上的默書庫、錯題本與成績',
    '線上輸入的基本對答案',
  ],
  member: [
    '拍照辨識默書表（AI OCR）',
    '手寫卷相片自動批改',
    '伺服器 AI 文字批改',
    '雲端默書紀錄（只限本人帳戶）',
  ],
} as const;

export function formatHkd(amountCents: number | null): string {
  if (amountCents == null) return '待核定';
  const dollars = amountCents / 100;
  const body = Number.isInteger(dollars) ? String(dollars) : dollars.toFixed(2);
  return `HK$${body}`;
}

export function manualPlan(config: MembershipConfig): MembershipPlan | undefined {
  return config.plans.find((plan) => plan.billing === 'manual_term');
}

export function subscriptionPlan(config: MembershipConfig): MembershipPlan | undefined {
  return config.plans.find((plan) => plan.billing === 'subscription');
}
