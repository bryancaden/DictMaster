import assert from 'node:assert/strict';
import test from 'node:test';
import { membershipConfig, PRICING_NOTICE, type MembershipConfig } from '../membership/config';
import { createMemoryContext, type RequestContext } from '../membership/context';
import { hmacSha256Hex, hashPassword, verifyPassword } from '../membership/crypto';
import { enforceAiFeature } from '../membership/policy';
import { handleMembershipRequest } from '../membership/router';

const SECRET = 'test-session-secret-value';
const CANARY_GEMINI = 'gemini-canary-should-never-leak';
const CANARY_STRIPE = 'sk_test_canary_should_not_leak';

function approvedConfig(extra: Partial<MembershipConfig> = {}): MembershipConfig {
  return {
    ...membershipConfig,
    pricingStatus: 'approved',
    password: { ...membershipConfig.password, pbkdf2Iterations: 1_000 },
    plans: membershipConfig.plans.map((plan) => ({
      ...plan,
      amountCents: plan.billing === 'subscription' ? 4800 : 12800,
    })),
    ...extra,
  };
}

function draftConfig(): MembershipConfig {
  return {
    ...membershipConfig,
    password: { ...membershipConfig.password, pbkdf2Iterations: 1_000 },
  };
}

function ctx(env: Record<string, string>, config = approvedConfig(), fetchImpl?: typeof fetch): RequestContext {
  return createMemoryContext({
    env: { SESSION_SECRET: SECRET, ...env },
    config,
    fetchImpl,
  });
}

async function call(
  context: RequestContext,
  path: string,
  init: {
    method?: string;
    cookie?: string;
    json?: unknown;
    body?: BodyInit | Uint8Array;
    headers?: Record<string, string>;
  } = {},
) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('cookie', init.cookie);
  let body: BodyInit | undefined;
  if (init.body instanceof Uint8Array) {
    body = init.body.buffer.slice(
      init.body.byteOffset,
      init.body.byteOffset + init.body.byteLength,
    ) as ArrayBuffer;
  } else if (init.body !== undefined) {
    body = init.body;
  }
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const response = await handleMembershipRequest(
    new Request(`http://localhost${path}`, { method: init.method ?? 'GET', headers, body }),
    context,
  );
  const text = response ? await response.text() : '';
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, status: response?.status ?? 0, data, text };
}

function cookieFrom(response: Response | null): string {
  if (!response) return '';
  const raw = response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie') || '';
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=Lax/i);
  if (/Max-Age=0/.test(raw)) return '';
  const match = raw.match(/dm_session=([^;]+)/);
  assert.ok(match, 'session cookie missing');
  return `dm_session=${match[1]}`;
}

async function signedEvent(secret: string, event: Record<string, unknown>, ageSeconds = 0) {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000) - ageSeconds;
  const signature = await hmacSha256Hex(secret, `${timestamp}.${payload}`);
  return { payload, header: `t=${timestamp},v1=${signature}` };
}

function pdfBytes(): Uint8Array {
  return new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
}

function multipartReceipt(): { body: Uint8Array; contentType: string } {
  const boundary = '----dictmastertest';
  const file = pdfBytes();
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="receipt"; filename="receipt.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  const encoder = new TextEncoder();
  const headBytes = encoder.encode(head);
  const tailBytes = encoder.encode(tail);
  const body = new Uint8Array(headBytes.length + file.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(file, headBytes.length);
  body.set(tailBytes, headBytes.length + file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

test('signup, login, and logout use an HttpOnly cookie', async () => {
  const context = ctx({});
  const signup = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'Parent@Example.com', password: 'correct-horse', displayName: '陳太', role: 'admin' },
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.user.email, 'parent@example.com');
  assert.equal(signup.data.user.role, 'user');
  assert.equal(signup.data.membership.active, false);
  assert.equal(signup.data.user.passwordHash, undefined);
  const cookie = cookieFrom(signup.response);

  const me = await call(context, '/api/account', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.displayName, '陳太');

  const logout = await call(context, '/api/auth/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 200);
  assert.equal(cookieFrom(logout.response), '');
  const after = await call(context, '/api/account', { cookie });
  assert.equal(after.status, 401);

  const bad = await call(context, '/api/auth/login', {
    method: 'POST',
    json: { email: 'missing@example.com', password: 'correct-horse' },
  });
  const wrong = await call(context, '/api/auth/login', {
    method: 'POST',
    json: { email: 'parent@example.com', password: 'nope-nope' },
  });
  assert.equal(bad.status, 401);
  assert.equal(wrong.status, 401);
  assert.equal(bad.data.error, wrong.data.error);

  const login = await call(context, '/api/auth/login', {
    method: 'POST',
    json: { email: 'parent@example.com', password: 'correct-horse' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'user');
});

test('users only see and edit their own records, orders, and receipts', async () => {
  const context = ctx(
    {
      MANUAL_PAYMENT_PAYEE: 'DictMaster',
      MANUAL_PAYMENT_FPS: '55551234',
    },
    approvedConfig({ autoEnforceWhenCollecting: false }),
  );
  const parentA = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'a@example.com', password: 'password-a', displayName: '家長A' },
  });
  const parentB = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'b@example.com', password: 'password-b', displayName: '家長B' },
  });
  const cookieA = cookieFrom(parentA.response);
  const cookieB = cookieFrom(parentB.response);

  const created = await call(context, '/api/records', {
    method: 'POST',
    cookie: cookieA,
    json: { title: '第三課', kind: 'history', payload: { score: 80 }, userId: parentB.data.user.id },
  });
  assert.equal(created.status, 201);
  const recordId = created.data.record.id as string;

  const peek = await call(context, `/api/records/${recordId}`, { cookie: cookieB });
  assert.equal(peek.status, 404);
  const listB = await call(context, '/api/records', { cookie: cookieB });
  assert.deepEqual(listB.data.records, []);
  const patchB = await call(context, `/api/records/${recordId}`, {
    method: 'PATCH',
    cookie: cookieB,
    json: { title: '被改掉' },
  });
  assert.equal(patchB.status, 404);
  const still = await call(context, `/api/records/${recordId}`, { cookie: cookieA });
  assert.equal(still.data.record.title, '第三課');

  const order = await call(context, '/api/billing/manual/orders', { method: 'POST', cookie: cookieA });
  assert.equal(order.status, 201);
  assert.equal(order.data.granted, false);
  assert.equal(order.data.membership.active, false);
  const orderId = order.data.order.id as string;
  const file = multipartReceipt();
  const uploaded = await call(context, `/api/orders/${orderId}/receipt`, {
    method: 'POST',
    cookie: cookieA,
    body: file.body,
    headers: { 'content-type': file.contentType },
  });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.data.granted, false);
  assert.equal(uploaded.data.membership.active, false);
  assert.equal(uploaded.data.order.status, 'receipt_uploaded');
  assert.equal(uploaded.text.includes('receipts/'), false);

  const foreignOrder = await call(context, `/api/orders/${orderId}`, { cookie: cookieB });
  assert.equal(foreignOrder.status, 404);
  const foreignReceipt = await call(context, `/api/orders/${orderId}/receipt`, { cookie: cookieB });
  assert.equal(foreignReceipt.status, 404);
  assert.equal(foreignReceipt.text.includes('%PDF'), false);
  const ownList = await call(context, '/api/orders', { cookie: cookieB });
  assert.deepEqual(ownList.data.orders, []);

  const ownReceipt = await call(context, `/api/orders/${orderId}/receipt`, { cookie: cookieA });
  assert.equal(ownReceipt.status, 200);
  assert.equal(ownReceipt.text.includes('%PDF'), true);
});

test('admin routes reject anonymous and non-admin users', async () => {
  const context = ctx({ ADMIN_EMAILS: 'admin@example.com' });
  const anon = await call(context, '/api/admin/orders');
  assert.equal(anon.status, 401);
  const anonPage = await call(context, '/admin', { headers: { accept: 'text/html' } });
  assert.equal(anonPage.status, 401);
  assert.match(anonPage.text, /請先登入/);

  const parent = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'parent@example.com', password: 'password-p', displayName: '家長' },
  });
  const parentCookie = cookieFrom(parent.response);
  const forbidden = await call(context, '/api/admin/orders', { cookie: parentCookie });
  assert.equal(forbidden.status, 403);
  const forbiddenPage = await call(context, '/admin', { cookie: parentCookie });
  assert.equal(forbiddenPage.status, 403);

  const admin = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'admin@example.com', password: 'password-admin', displayName: '管理員' },
  });
  assert.equal(admin.data.user.role, 'admin');
  const adminCookie = cookieFrom(admin.response);
  const allowed = await call(context, '/api/admin/orders', { cookie: adminCookie });
  assert.equal(allowed.status, 200);
  const adminPage = await handleMembershipRequest(
    new Request('http://localhost/admin', { headers: { cookie: adminCookie } }),
    context,
  );
  assert.equal(adminPage, null);
});

test('manual receipt upload does not grant membership until an admin confirms funds', async () => {
  const context = ctx({
    ADMIN_EMAILS: 'admin@example.com',
    MANUAL_PAYMENT_PAYEE: 'DictMaster',
    MANUAL_PAYMENT_BANK: '測試銀行',
    MANUAL_PAYMENT_ACCOUNT: '987654321',
  });
  const parent = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'payer@example.com', password: 'password-pay', displayName: '付款家長' },
  });
  const admin = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'admin@example.com', password: 'password-admin', displayName: '管理員' },
  });
  const parentCookie = cookieFrom(parent.response);
  const adminCookie = cookieFrom(admin.response);

  const order = await call(context, '/api/billing/manual/orders', { method: 'POST', cookie: parentCookie });
  const orderId = order.data.order.id as string;
  const reported = await call(context, `/api/orders/${orderId}/report-paid`, {
    method: 'POST',
    cookie: parentCookie,
    json: { note: '我已轉帳' },
  });
  assert.equal(reported.data.granted, false);
  assert.equal(reported.data.membership.active, false);
  assert.equal(reported.data.order.status, 'reported');

  const premature = await call(context, `/api/admin/orders/${orderId}/confirm`, {
    method: 'POST',
    cookie: adminCookie,
    json: { note: '未見收據' },
  });
  assert.equal(premature.status, 409);
  assert.equal(premature.data.code, 'receipt_required');

  const parentConfirm = await call(context, `/api/admin/orders/${orderId}/confirm`, {
    method: 'POST',
    cookie: parentCookie,
    json: {},
  });
  assert.equal(parentConfirm.status, 403);

  const file = multipartReceipt();
  const uploaded = await call(context, `/api/orders/${orderId}/receipt`, {
    method: 'POST',
    cookie: parentCookie,
    body: file.body,
    headers: { 'content-type': file.contentType },
  });
  assert.equal(uploaded.data.membership.active, false);

  const account = await call(context, '/api/account', { cookie: parentCookie });
  assert.equal(account.data.membership.active, false);

  const confirmed = await call(context, `/api/admin/orders/${orderId}/confirm`, {
    method: 'POST',
    cookie: adminCookie,
    json: { note: '銀行已入帳' },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.granted, true);
  assert.equal(confirmed.data.membership.active, true);
  assert.equal(confirmed.data.membership.source, 'manual');
  const periodEnd = confirmed.data.membership.currentPeriodEnd as number;

  const again = await call(context, `/api/admin/orders/${orderId}/confirm`, {
    method: 'POST',
    cookie: adminCookie,
    json: {},
  });
  assert.equal(again.data.alreadyApproved, true);
  assert.equal(again.data.membership.currentPeriodEnd, periodEnd);

  const audits = await context.repo.listAudits();
  assert.equal(audits.filter((row) => row.action === 'order.receipt_uploaded').length, 1);
  assert.equal(audits.filter((row) => row.action === 'order.approved').length, 1);
  const approval = audits.find((row) => row.action === 'order.approved');
  assert.equal(approval?.actorId, admin.data.user.id);
  assert.equal((approval?.detail || '').includes('987654321'), false);
});

test('manual payments and draft prices stay disabled and do not invent bank details', async () => {
  const bare = ctx({}, draftConfig());
  const parent = await call(bare, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'draft@example.com', password: 'password-d', displayName: '草稿家長' },
  });
  const cookie = cookieFrom(parent.response);
  const missing = await call(bare, '/api/billing/manual/orders', { method: 'POST', cookie });
  assert.equal(missing.status, 503);
  assert.equal(missing.data.error, '收款資料尚未設定');
  const instructions = await call(bare, '/api/billing/manual/instructions');
  assert.equal(instructions.data.configured, false);
  assert.equal(instructions.data.message, '收款資料尚未設定');
  assert.equal(instructions.data.fps, null);
  assert.equal(instructions.data.bankAccount, null);

  const pricedLater = ctx({ MANUAL_PAYMENT_FPS: '55551234' }, draftConfig());
  const signup = await call(pricedLater, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'draft2@example.com', password: 'password-d', displayName: '草稿家長' },
  });
  const blocked = await call(pricedLater, '/api/billing/manual/orders', {
    method: 'POST',
    cookie: cookieFrom(signup.response),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error, PRICING_NOTICE);
  const config = await call(pricedLater, '/api/public/config');
  assert.equal(config.text.includes('55551234'), false);
  assert.equal(config.data.pricingNotice, PRICING_NOTICE);
  assert.equal(config.data.collecting, false);
});

test('Stripe webhook signature, idempotency, and refusal of live events', async () => {
  const webhookSecret = 'whsec_test_secret';
  const context = ctx({
    STRIPE_SECRET_KEY: CANARY_STRIPE,
    STRIPE_WEBHOOK_SECRET: webhookSecret,
    STRIPE_PRICE_MEMBER_MONTHLY: 'price_test_123',
  });
  const parent = await call(context, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'stripe@example.com', password: 'password-s', displayName: 'Stripe家長' },
  });
  const userId = parent.data.user.id as string;
  const event = {
    id: 'evt_test_1',
    type: 'customer.subscription.updated',
    livemode: false,
    data: {
      object: {
        id: 'sub_123',
        object: 'subscription',
        customer: 'cus_123',
        status: 'active',
        current_period_start: 1_700_000_000,
        current_period_end: 1_702_592_000,
        metadata: { user_id: userId },
      },
    },
  };

  const bad = await signedEvent(webhookSecret, event);
  const tampered = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: bad.payload.replace('active', 'canceled'),
    headers: { 'stripe-signature': bad.header },
  });
  assert.equal(tampered.status, 400);
  assert.equal((await context.repo.getMembership(userId))?.status, undefined);

  const stale = await signedEvent(webhookSecret, event, 3_600);
  const staleResponse = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: stale.payload,
    headers: { 'stripe-signature': stale.header },
  });
  assert.equal(staleResponse.status, 400);

  const good = await signedEvent(webhookSecret, event);
  const first = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: good.payload,
    headers: { 'stripe-signature': good.header },
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.duplicate, false);
  const membership = await context.repo.getMembership(userId);
  assert.equal(membership?.status, 'active');
  assert.equal(membership?.source, 'stripe');
  assert.equal(membership?.currentPeriodEnd, 1_702_592_000 * 1000);

  const second = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: good.payload,
    headers: { 'stripe-signature': good.header },
  });
  assert.equal(second.data.duplicate, true);
  const audits = await context.repo.listAudits();
  assert.equal(audits.filter((row) => row.action === 'membership.stripe_sync').length, 1);

  const live = await signedEvent(webhookSecret, { ...event, id: 'evt_live_1', livemode: true });
  const refused = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: live.payload,
    headers: { 'stripe-signature': live.header },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, 'live_billing_disabled');
  assert.equal(await context.repo.getStripeEvent('evt_live_1'), null);

  const stranger = '11111111-1111-4111-8111-111111111111';
  const unpaid = {
    id: 'evt_unpaid',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        mode: 'subscription',
        payment_status: 'unpaid',
        client_reference_id: stranger,
        customer: 'cus_unpaid',
      },
    },
  };
  const unpaidSigned = await signedEvent(webhookSecret, unpaid);
  const unpaidResponse = await call(context, '/api/stripe/webhook', {
    method: 'POST',
    body: unpaidSigned.payload,
    headers: { 'stripe-signature': unpaidSigned.header },
  });
  assert.equal(unpaidResponse.status, 200);
  const unpaidMembership = await context.repo.getMembership(stranger);
  assert.notEqual(unpaidMembership?.status, 'active');
  const stillActive = await context.repo.getMembership(userId);
  assert.equal(stillActive?.currentPeriodEnd, 1_702_592_000 * 1000);

  const redirect = await call(context, '/api/billing/success', { method: 'POST', json: { userId } });
  assert.equal(redirect.status, 404);
});

test('live Stripe keys are refused unless STRIPE_ALLOW_LIVE=true', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    calls += 1;
    const body = String(init?.body ?? '');
    assert.equal(body.includes('payment_method_types'), false);
    assert.equal(body.includes('sk_live_'), false);
    return new Response(JSON.stringify({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/cs_test_session' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const blocked = ctx(
    {
      STRIPE_SECRET_KEY: 'sk_live_should_not_run',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_MEMBER_MONTHLY: 'price_123',
      STRIPE_PUBLISHABLE_KEY: 'pk_live_should_not_run',
    },
    approvedConfig(),
    fetchImpl,
  );
  const parent = await call(blocked, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'live@example.com', password: 'password-live', displayName: '家長' },
  });
  const cookie = cookieFrom(parent.response);
  const checkout = await call(blocked, '/api/billing/checkout', { method: 'POST', cookie });
  assert.equal(checkout.status, 403);
  assert.equal(checkout.data.code, 'live_billing_disabled');
  assert.equal(calls, 0);
  const portal = await call(blocked, '/api/billing/portal', { method: 'POST', cookie });
  assert.equal(portal.status, 403);
  assert.equal(calls, 0);

  const allowed = ctx(
    {
      STRIPE_SECRET_KEY: 'sk_test_allowed',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_MEMBER_MONTHLY: 'price_123',
    },
    approvedConfig(),
    fetchImpl,
  );
  const signup = await call(allowed, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'testmode@example.com', password: 'password-test', displayName: '家長' },
  });
  const started = await call(allowed, '/api/billing/checkout', {
    method: 'POST',
    cookie: cookieFrom(signup.response),
  });
  assert.equal(started.status, 200);
  assert.equal(started.data.granted, false);
  assert.equal(started.data.url, 'https://checkout.stripe.com/c/pay/cs_test_session');
  assert.equal(calls, 1);
  assert.equal((await allowed.repo.getMembership(signup.data.user.id))?.status, undefined);

  const opted = ctx(
    {
      STRIPE_SECRET_KEY: 'sk_live_opted_in',
      STRIPE_ALLOW_LIVE: 'true',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_MEMBER_MONTHLY: 'price_live',
    },
    approvedConfig(),
    fetchImpl,
  );
  const optedUser = await call(opted, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'opted@example.com', password: 'password-opt', displayName: '家長' },
  });
  const optedCheckout = await call(opted, '/api/billing/checkout', {
    method: 'POST',
    cookie: cookieFrom(optedUser.response),
  });
  assert.equal(optedCheckout.status, 200);
  assert.equal(optedCheckout.data.granted, false);
  assert.equal(calls, 2);

  const missing = ctx({}, approvedConfig(), fetchImpl);
  const other = await call(missing, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'nostripe@example.com', password: 'password-none', displayName: '家長' },
  });
  const disabled = await call(missing, '/api/billing/checkout', {
    method: 'POST',
    cookie: cookieFrom(other.response),
  });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.data.code, 'stripe_unconfigured');
  assert.equal(disabled.data.error, 'Stripe 結帳尚未啟用');
  assert.equal(calls, 2);
});

test('health and public config expose status flags but no secrets', async () => {
  const context = ctx({
    GEMINI_API_KEY: CANARY_GEMINI,
    STRIPE_SECRET_KEY: CANARY_STRIPE,
    STRIPE_WEBHOOK_SECRET: 'whsec_hidden',
    SESSION_SECRET: SECRET,
  });
  const health = await call(context, '/api/health');
  assert.deepEqual(Object.keys(health.data).sort(), [
    'database',
    'localPayments',
    'ok',
    'sessionSecret',
    'site',
    'stripe',
  ]);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.site, 'dictmaster');
  assert.equal(health.data.stripe, 'test');
  assert.equal(health.data.localPayments, 'unconfigured');
  assert.equal(health.data.sessionSecret, true);
  assert.equal(health.data.database, 'memory');
  assert.equal(health.text.includes(CANARY_GEMINI), false);
  assert.equal(health.text.includes(CANARY_STRIPE), false);
  assert.equal(health.text.includes(SECRET), false);
  assert.equal(health.text.includes('whsec_hidden'), false);

  const config = await call(context, '/api/public/config');
  assert.equal(config.text.includes(CANARY_GEMINI), false);
  assert.equal(config.text.includes(CANARY_STRIPE), false);
  assert.equal(membershipConfig.pricingStatus, 'draft');
  assert.equal(membershipConfig.password.pbkdf2Iterations, 100_000);
  assert.equal(membershipConfig.enforceMemberGates, false);
});

test('member gates stay open until payments are collectable, then AI requires membership', async () => {
  const open = ctx({}, draftConfig());
  assert.equal(await enforceAiFeature(new Request('http://localhost/api/gemini/ocr'), open, 'ocr'), null);

  const closed = ctx({
    MANUAL_PAYMENT_FPS: '55551234',
    MANUAL_PAYMENT_PAYEE: 'DictMaster',
  });
  const denied = await enforceAiFeature(new Request('http://localhost/api/gemini/ocr'), closed, 'ocr');
  assert.equal(denied?.status, 401);

  const parent = await call(closed, '/api/auth/signup', {
    method: 'POST',
    json: { email: 'gate@example.com', password: 'password-g', displayName: '家長' },
  });
  const cookie = cookieFrom(parent.response);
  const memberDenied = await enforceAiFeature(
    new Request('http://localhost/api/gemini/ocr', { headers: { cookie } }),
    closed,
    'ocr',
  );
  assert.equal(memberDenied?.status, 403);

  await closed.repo.upsertMembership({
    userId: parent.data.user.id,
    status: 'active',
    source: 'manual',
    planId: 'member-term',
    currentPeriodStart: Date.now(),
    currentPeriodEnd: Date.now() + 86_400_000,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    updatedAt: Date.now(),
  });
  assert.equal(
    await enforceAiFeature(new Request('http://localhost/api/gemini/ocr', { headers: { cookie } }), closed, 'ocr'),
    null,
  );
});

test('PBKDF2 hashes verify and reject oversized iteration counts', async () => {
  const hash = await hashPassword('dictionary', 100_000);
  assert.match(hash, /^pbkdf2-sha256\$100000\$/);
  assert.equal(await verifyPassword('dictionary', hash, 200_000), true);
  assert.equal(await verifyPassword('wrong-word', hash, 200_000), false);
  const inflated = hash.replace('$100000$', '$900000$');
  assert.equal(await verifyPassword('dictionary', inflated, 200_000), false);
});
