import { MANUAL_UNCONFIGURED_MESSAGE, PRICING_NOTICE, manualPlan } from './config';
import type { RequestContext } from './context';
import {
  dummyPasswordHash,
  hashPassword,
  randomId,
  randomToken,
  referenceCode,
  sha256Hex,
  verifyPassword,
} from './crypto';
import { HttpError } from './errors';
import {
  adminEmailSet,
  hasSessionSecret,
  publicOrigin,
  readManualInstructions,
} from './env';
import { parseMultipartFile, sniffReceipt } from './multipart';
import {
  buildHealth,
  buildPublicConfig,
  gatesEnforced,
  isMembershipActive,
  json,
  manualAmountReady,
  publicMembership,
  publicUser,
} from './policy';
import type { OrderRow, UserRow } from './repository';
import {
  assertSameOrigin,
  clearSessionCookie,
  hashSessionToken,
  readSession,
  sessionCookie,
} from './session';
import {
  applyStripeEvent,
  assertStripeCheckoutAllowed,
  assertStripePortalAllowed,
  createBillingPortal,
  createSubscriptionCheckout,
  liveEventBlocked,
  verifyStripeSignature,
} from './stripe';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMembershipPath(pathname: string): boolean {
  if (pathname === '/health' || pathname === '/api/health') return true;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return true;
  return (
    pathname === '/api/account' ||
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/records') ||
    pathname.startsWith('/api/orders') ||
    pathname.startsWith('/api/billing/') ||
    pathname.startsWith('/api/stripe/') ||
    pathname.startsWith('/api/admin/') ||
    pathname.startsWith('/api/public/')
  );
}

export async function handleMembershipRequest(
  request: Request,
  ctx: RequestContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  try {
    return await dispatch(request, ctx, url);
  } catch (error) {
    if (error instanceof HttpError) {
      return json({ ok: false, code: error.code, error: error.message }, error.status);
    }
    console.error(
      JSON.stringify({ msg: 'membership_error', name: error instanceof Error ? error.name : 'error' }),
    );
    return json({ ok: false, error: '伺服器暫時未能處理這個請求。' }, 500);
  }
}

async function dispatch(request: Request, ctx: RequestContext, url: URL): Promise<Response | null> {
  const { pathname } = url;
  if (pathname === '/health' || pathname === '/api/health') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ ok: false, error: '不支援這個方法。' }, 405);
    }
    return json(await buildHealth(ctx));
  }
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return await adminPage(request, ctx);
  }
  if (!pathname.startsWith('/api/')) return null;

  if (pathname === '/api/public/config' && request.method === 'GET') {
    return json(buildPublicConfig(ctx));
  }
  if (pathname === '/api/auth/signup' && request.method === 'POST') return signup(request, ctx);
  if (pathname === '/api/auth/login' && request.method === 'POST') return login(request, ctx);
  if (pathname === '/api/auth/logout' && request.method === 'POST') return logout(request, ctx);
  if (pathname === '/api/account' && request.method === 'GET') return getAccount(request, ctx);
  if (pathname === '/api/account' && request.method === 'PATCH') return patchAccount(request, ctx);
  if (pathname === '/api/billing/checkout' && request.method === 'POST') return checkout(request, ctx);
  if (pathname === '/api/billing/portal' && request.method === 'POST') return portal(request, ctx);
  if (pathname === '/api/billing/manual/instructions' && request.method === 'GET') {
    return json(readManualInstructions(ctx.env));
  }
  if (pathname === '/api/billing/manual/orders' && request.method === 'POST') {
    return createManualOrder(request, ctx);
  }
  if (pathname === '/api/stripe/webhook' && request.method === 'POST') return webhook(request, ctx);
  if (pathname === '/api/orders' && request.method === 'GET') return listOrders(request, ctx);
  if (pathname === '/api/records' && request.method === 'GET') return listRecords(request, ctx);
  if (pathname === '/api/records' && request.method === 'POST') return createRecord(request, ctx);
  if (pathname === '/api/admin/orders' && request.method === 'GET') return adminListOrders(request, ctx);

  const adminReceipt = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/receipt$/);
  if (adminReceipt && request.method === 'GET') return adminReceiptDownload(request, ctx, adminReceipt[1]);
  const adminConfirm = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/confirm$/);
  if (adminConfirm && request.method === 'POST') return adminConfirmOrder(request, ctx, adminConfirm[1]);
  const adminReject = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/reject$/);
  if (adminReject && request.method === 'POST') return adminRejectOrder(request, ctx, adminReject[1]);

  const orderReceipt = pathname.match(/^\/api\/orders\/([^/]+)\/receipt$/);
  if (orderReceipt && request.method === 'GET') return ownReceipt(request, ctx, orderReceipt[1]);
  if (orderReceipt && request.method === 'POST') return uploadReceipt(request, ctx, orderReceipt[1]);
  const orderReport = pathname.match(/^\/api\/orders\/([^/]+)\/report-paid$/);
  if (orderReport && request.method === 'POST') return reportPaid(request, ctx, orderReport[1]);
  const orderOne = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (orderOne && request.method === 'GET') return getOwnOrder(request, ctx, orderOne[1]);

  const recordOne = pathname.match(/^\/api\/records\/([^/]+)$/);
  if (recordOne && request.method === 'GET') return getOwnRecord(request, ctx, recordOne[1]);
  if (recordOne && request.method === 'PATCH') return patchOwnRecord(request, ctx, recordOne[1]);
  if (recordOne && request.method === 'DELETE') return deleteOwnRecord(request, ctx, recordOne[1]);

  return json({ ok: false, error: '找不到這個接口。' }, 404);
}

async function adminPage(request: Request, ctx: RequestContext): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ ok: false, error: '不支援這個方法。' }, 405);
  }
  const session = await readSession(request, ctx);
  if (!session) return deniedPage(request, 401, 'auth_required', '請先登入。');
  if (session.user.role !== 'admin') {
    return deniedPage(request, 403, 'admin_required', '只有管理員可以審核付款。');
  }
  return null;
}

function deniedPage(request: Request, status: 401 | 403, code: string, message: string): Response {
  const accept = request.headers.get('accept') || '';
  if (accept.includes('text/html')) {
    const title = status === 401 ? '請先登入' : '沒有權限';
    const html = `<!doctype html><html lang="zh-Hant-HK"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:sans-serif;padding:2rem;line-height:1.6"><h1>${title}</h1><p>${escapeHtml(message)}</p><p><a href="/login">前往登入</a> · <a href="/">返回默書</a></p></body></html>`;
    return new Response(html, {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  return json({ ok: false, code, error: message }, status);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function requireSecret(ctx: RequestContext): Promise<void> {
  if (!hasSessionSecret(ctx.env)) {
    throw new HttpError(503, 'session_secret_missing', '伺服器尚未設定 SESSION_SECRET，暫時未能登入。');
  }
}

async function requireUser(request: Request, ctx: RequestContext): Promise<UserRow> {
  const session = await readSession(request, ctx);
  if (!session) throw new HttpError(401, 'auth_required', '請先登入。');
  return session.user;
}

async function requireAdmin(request: Request, ctx: RequestContext): Promise<UserRow> {
  const user = await requireUser(request, ctx);
  if (user.role !== 'admin') throw new HttpError(403, 'admin_required', '只有管理員可以審核付款。');
  return user;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 1_000_000) throw new HttpError(413, 'too_large', '內容太大。');
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new HttpError(400, 'bad_json', '請提交 JSON 物件。');
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'bad_json', 'JSON 格式不正確。');
  }
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f]/g, '').trim();
}

function cleanEmail(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

function validEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function accountBody(ctx: RequestContext, user: UserRow) {
  const membership = await ctx.repo.getMembership(user.id);
  return { user: publicUser(user), membership: publicMembership(membership, ctx.now()) };
}

function withCookie(body: unknown, cookie: string, status = 200): Response {
  const headers = new Headers();
  headers.set('set-cookie', cookie);
  return json(body, status, headers);
}

async function openSession(request: Request, ctx: RequestContext, user: UserRow): Promise<string> {
  const token = randomToken();
  const secret = ctx.env.SESSION_SECRET as string;
  const now = ctx.now();
  await ctx.repo.createSession({
    id: randomId(),
    userId: user.id,
    tokenHash: await hashSessionToken(secret, token),
    expiresAt: now + ctx.config.sessionTtlDays * 86_400_000,
    createdAt: now,
    userAgent: (request.headers.get('user-agent') || '').slice(0, 200) || null,
  });
  return sessionCookie(request, token, ctx.config.sessionTtlDays * 86_400);
}

async function signup(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  await requireSecret(ctx);
  const body = await readJson(request);
  const email = cleanEmail(body.email);
  const displayName = cleanName(body.displayName ?? body.name);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!validEmail(email)) throw new HttpError(400, 'invalid_email', '請填寫有效的電郵地址。');
  if (displayName.length < 1 || displayName.length > 40) {
    throw new HttpError(400, 'invalid_name', '請填寫家長姓名（1 至 40 字）。');
  }
  if (password.length < ctx.config.password.minLength || password.length > ctx.config.password.maxLength) {
    throw new HttpError(400, 'invalid_password', `密碼至少要有 ${ctx.config.password.minLength} 個字元。`);
  }
  if (await ctx.repo.findUserByEmail(email)) {
    throw new HttpError(409, 'email_taken', '此電郵已註冊，請直接登入。');
  }
  const now = ctx.now();
  const user: UserRow = {
    id: randomId(),
    email,
    displayName,
    passwordHash: await hashPassword(password, ctx.config.password.pbkdf2Iterations),
    role: adminEmailSet(ctx.env).has(email) ? 'admin' : 'user',
    createdAt: now,
    updatedAt: now,
  };
  await ctx.repo.createUser(user);
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: user.id,
    action: 'user.signup',
    targetType: 'user',
    targetId: user.id,
    detail: JSON.stringify({ role: user.role }),
    createdAt: now,
  });
  const cookie = await openSession(request, ctx, user);
  return withCookie({ ok: true, ...(await accountBody(ctx, user)) }, cookie, 201);
}

async function login(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  await requireSecret(ctx);
  const body = await readJson(request);
  const email = cleanEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const user = validEmail(email) ? await ctx.repo.findUserByEmail(email) : null;
  const hash = user
    ? user.passwordHash
    : await dummyPasswordHash(ctx.config.password.pbkdf2Iterations);
  const matches = await verifyPassword(password, hash, ctx.config.password.pbkdf2MaxVerifyIterations);
  if (!user || !matches) throw new HttpError(401, 'invalid_login', '電郵或密碼不正確。');
  let current = user;
  if (adminEmailSet(ctx.env).has(user.email) && user.role !== 'admin') {
    const now = ctx.now();
    await ctx.repo.updateRole(user.id, 'admin', now);
    current = { ...user, role: 'admin', updatedAt: now };
  }
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: current.id,
    action: 'user.login',
    targetType: 'user',
    targetId: current.id,
    detail: null,
    createdAt: ctx.now(),
  });
  const cookie = await openSession(request, ctx, current);
  return withCookie({ ok: true, ...(await accountBody(ctx, current)) }, cookie);
}

async function logout(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const session = await readSession(request, ctx);
  if (session) {
    await ctx.repo.deleteSession(session.sessionId);
    await ctx.repo.addAudit({
      id: randomId(),
      actorId: session.user.id,
      action: 'user.logout',
      targetType: 'user',
      targetId: session.user.id,
      detail: null,
      createdAt: ctx.now(),
    });
  }
  return withCookie({ ok: true }, clearSessionCookie(request));
}

async function getAccount(request: Request, ctx: RequestContext): Promise<Response> {
  const user = await requireUser(request, ctx);
  return json({ ok: true, ...(await accountBody(ctx, user)) });
}

async function patchAccount(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const body = await readJson(request);
  const displayName = cleanName(body.displayName);
  if (displayName.length < 1 || displayName.length > 40) {
    throw new HttpError(400, 'invalid_name', '請填寫家長姓名（1 至 40 字）。');
  }
  const now = ctx.now();
  await ctx.repo.updateDisplayName(user.id, displayName, now);
  const updated = { ...user, displayName, updatedAt: now };
  return json({ ok: true, ...(await accountBody(ctx, updated)) });
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

async function listRecords(request: Request, ctx: RequestContext): Promise<Response> {
  const user = await requireUser(request, ctx);
  const records = await ctx.repo.listRecordsByUser(user.id);
  return json({ ok: true, records: records.map(publicRecord) });
}

async function createRecord(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  await assertCloudWrite(ctx, user.id);
  const body = await readJson(request);
  const title = cleanName(body.title).slice(0, 120);
  if (!title) throw new HttpError(400, 'invalid_title', '請填寫紀錄標題。');
  const kind = body.kind === 'set' || body.kind === 'note' || body.kind === 'history' ? body.kind : 'history';
  const payload = JSON.stringify(body.payload ?? {});
  if (payload.length > 100_000) throw new HttpError(413, 'too_large', '紀錄內容太大。');
  const now = ctx.now();
  const record = {
    id: randomId(),
    userId: user.id,
    title,
    kind,
    payload,
    createdAt: now,
    updatedAt: now,
  };
  await ctx.repo.createRecord(record);
  return json({ ok: true, record: publicRecord(record) }, 201);
}

async function assertCloudWrite(ctx: RequestContext, userId: string): Promise<void> {
  if (!gatesEnforced(ctx) || !ctx.config.memberFeatures.cloudRecords) return;
  const membership = await ctx.repo.getMembership(userId);
  if (!isMembershipActive(membership, ctx.now())) {
    throw new HttpError(403, 'membership_required', '雲端默書紀錄屬於會員功能。');
  }
}

async function ownRecord(ctx: RequestContext, userId: string, recordId: string) {
  if (!isUuid(recordId)) throw new HttpError(404, 'not_found', '找不到默書紀錄。');
  const record = await ctx.repo.getRecord(recordId);
  if (!record || record.userId !== userId) throw new HttpError(404, 'not_found', '找不到默書紀錄。');
  return record;
}

async function getOwnRecord(request: Request, ctx: RequestContext, recordId: string): Promise<Response> {
  const user = await requireUser(request, ctx);
  const record = await ownRecord(ctx, user.id, recordId);
  return json({ ok: true, record: publicRecord(record) });
}

async function patchOwnRecord(request: Request, ctx: RequestContext, recordId: string): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const record = await ownRecord(ctx, user.id, recordId);
  const body = await readJson(request);
  if (body.title != null) {
    const title = cleanName(body.title).slice(0, 120);
    if (!title) throw new HttpError(400, 'invalid_title', '請填寫紀錄標題。');
    record.title = title;
  }
  if (body.payload != null) {
    const payload = JSON.stringify(body.payload);
    if (payload.length > 100_000) throw new HttpError(413, 'too_large', '紀錄內容太大。');
    record.payload = payload;
  }
  record.updatedAt = ctx.now();
  await ctx.repo.updateRecord(record);
  return json({ ok: true, record: publicRecord(record) });
}

async function deleteOwnRecord(request: Request, ctx: RequestContext, recordId: string): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  await ownRecord(ctx, user.id, recordId);
  await ctx.repo.deleteRecord(recordId, user.id);
  return json({ ok: true });
}

function publicRecord(record: { id: string; title: string; kind: string; payload: string; createdAt: number; updatedAt: number }) {
  let payload: unknown = null;
  try {
    payload = JSON.parse(record.payload);
  } catch {
    payload = null;
  }
  return {
    id: record.id,
    title: record.title,
    kind: record.kind,
    payload,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function publicOrder(order: OrderRow) {
  return {
    id: order.id,
    planId: order.planId,
    amountCents: order.amountCents,
    currency: order.currency,
    status: order.status,
    referenceCode: order.referenceCode,
    payerNote: order.payerNote,
    hasReceipt: Boolean(order.receiptKey),
    receiptFilename: order.receiptFilename,
    receiptUploadedAt: order.receiptUploadedAt,
    adminNote: order.adminNote,
    reviewedAt: order.reviewedAt,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

async function ownOrder(ctx: RequestContext, userId: string, orderId: string): Promise<OrderRow> {
  if (!isUuid(orderId)) throw new HttpError(404, 'not_found', '找不到訂單。');
  const order = await ctx.repo.getOrder(orderId);
  if (!order || order.userId !== userId) throw new HttpError(404, 'not_found', '找不到訂單。');
  return order;
}

async function anyOrder(ctx: RequestContext, orderId: string): Promise<OrderRow> {
  if (!isUuid(orderId)) throw new HttpError(404, 'not_found', '找不到訂單。');
  const order = await ctx.repo.getOrder(orderId);
  if (!order) throw new HttpError(404, 'not_found', '找不到訂單。');
  return order;
}

async function listOrders(request: Request, ctx: RequestContext): Promise<Response> {
  const user = await requireUser(request, ctx);
  const orders = await ctx.repo.listOrdersByUser(user.id);
  return json({ ok: true, orders: orders.map(publicOrder) });
}

async function getOwnOrder(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  const user = await requireUser(request, ctx);
  const order = await ownOrder(ctx, user.id, orderId);
  return json({ ok: true, order: publicOrder(order) });
}

async function createManualOrder(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  if (!readManualInstructions(ctx.env).configured) {
    return json(
      { ok: false, enabled: false, code: 'manual_payments_unconfigured', error: MANUAL_UNCONFIGURED_MESSAGE },
      503,
    );
  }
  const plan = manualPlan(ctx.config);
  if (ctx.config.pricingStatus !== 'approved' || !manualAmountReady(ctx.config) || !plan || plan.amountCents == null) {
    return json({ ok: false, enabled: false, code: 'pricing_unapproved', error: PRICING_NOTICE }, 409);
  }
  const open = await ctx.repo.findOpenOrder(user.id);
  if (open) {
    return json(
      { ok: false, code: 'open_order_exists', error: '你還有一張未完成的轉帳訂單。', order: publicOrder(open) },
      409,
    );
  }
  const now = ctx.now();
  const order: OrderRow = {
    id: randomId(),
    userId: user.id,
    planId: plan.id,
    amountCents: plan.amountCents,
    currency: ctx.config.currency,
    status: 'awaiting_receipt',
    referenceCode: referenceCode(),
    payerNote: null,
    receiptKey: null,
    receiptFilename: null,
    receiptContentType: null,
    receiptSize: null,
    receiptSha256: null,
    receiptUploadedAt: null,
    adminNote: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await ctx.repo.createOrder(order);
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: user.id,
    action: 'order.created',
    targetType: 'order',
    targetId: order.id,
    detail: JSON.stringify({ amountCents: order.amountCents, currency: order.currency }),
    createdAt: now,
  });
  const membership = await ctx.repo.getMembership(user.id);
  return json(
    {
      ok: true,
      granted: false,
      order: publicOrder(order),
      membership: publicMembership(membership, now),
    },
    201,
  );
}

async function uploadReceipt(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const order = await ownOrder(ctx, user.id, orderId);
  if (order.status === 'approved' || order.status === 'rejected') {
    throw new HttpError(409, 'order_closed', '這張訂單已審核，不能再更換收據。');
  }
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > ctx.config.receiptMaxBytes + 10_000) {
    throw new HttpError(413, 'too_large', '收據檔案太大，上限是 8MB。');
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  const contentType = request.headers.get('content-type') || '';
  let fileBytes = bytes;
  let filename = request.headers.get('x-receipt-filename') || 'receipt';
  if (contentType.includes('multipart/form-data')) {
    const parsed = parseMultipartFile(bytes, contentType);
    if (!parsed) throw new HttpError(400, 'bad_receipt', '請上傳收據檔案。');
    fileBytes = Uint8Array.from(parsed.data);
    filename = parsed.filename;
  }
  if (fileBytes.byteLength === 0 || fileBytes.byteLength > ctx.config.receiptMaxBytes) {
    throw new HttpError(413, 'too_large', '收據檔案太大，上限是 8MB。');
  }
  const sniffed = sniffReceipt(fileBytes);
  if (!sniffed) throw new HttpError(400, 'bad_receipt', '只接受 JPG、PNG、WEBP 或 PDF 收據。');
  const key = `receipts/${user.id}/${order.id}/${randomId()}.${sniffed.ext}`;
  await ctx.objects.put(key, fileBytes, sniffed.contentType);
  const now = ctx.now();
  order.receiptKey = key;
  order.receiptFilename = filename.replace(/[\r\n"/\\]/g, '').slice(0, 80) || `receipt.${sniffed.ext}`;
  order.receiptContentType = sniffed.contentType;
  order.receiptSize = fileBytes.byteLength;
  order.receiptSha256 = await sha256Hex(fileBytes);
  order.receiptUploadedAt = now;
  order.status = 'receipt_uploaded';
  order.updatedAt = now;
  await ctx.repo.updateOrder(order);
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: user.id,
    action: 'order.receipt_uploaded',
    targetType: 'order',
    targetId: order.id,
    detail: JSON.stringify({ sha256: order.receiptSha256, size: order.receiptSize, contentType: sniffed.contentType }),
    createdAt: now,
  });
  const membership = await ctx.repo.getMembership(user.id);
  return json({
    ok: true,
    granted: false,
    order: publicOrder(order),
    membership: publicMembership(membership, now),
  });
}

async function reportPaid(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const order = await ownOrder(ctx, user.id, orderId);
  if (order.status === 'approved' || order.status === 'rejected') {
    throw new HttpError(409, 'order_closed', '這張訂單已審核。');
  }
  const body = await readJson(request);
  const note = cleanName(body.note).slice(0, 500);
  const now = ctx.now();
  order.payerNote = note || order.payerNote;
  if (order.status === 'awaiting_receipt') order.status = 'reported';
  order.updatedAt = now;
  await ctx.repo.updateOrder(order);
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: user.id,
    action: 'order.reported',
    targetType: 'order',
    targetId: order.id,
    detail: JSON.stringify({ hasReceipt: Boolean(order.receiptKey) }),
    createdAt: now,
  });
  const membership = await ctx.repo.getMembership(user.id);
  return json({
    ok: true,
    granted: false,
    order: publicOrder(order),
    membership: publicMembership(membership, now),
  });
}

function receiptResponse(bytes: Uint8Array, contentType: string): Response {
  const ext =
    contentType === 'application/pdf' ? 'pdf' : contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'content-disposition': `attachment; filename="receipt.${ext}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function loadReceipt(ctx: RequestContext, order: OrderRow): Promise<Response> {
  if (!order.receiptKey) throw new HttpError(404, 'not_found', '找不到收據。');
  const stored = await ctx.objects.get(order.receiptKey);
  if (!stored) throw new HttpError(404, 'not_found', '找不到收據。');
  return receiptResponse(stored.body, stored.contentType || order.receiptContentType || 'application/octet-stream');
}

async function ownReceipt(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  const user = await requireUser(request, ctx);
  const order = await ownOrder(ctx, user.id, orderId);
  return loadReceipt(ctx, order);
}

async function adminListOrders(request: Request, ctx: RequestContext): Promise<Response> {
  await requireAdmin(request, ctx);
  const orders = await ctx.repo.listOrdersForAdmin();
  return json({
    ok: true,
    orders: orders.map((order) => ({
      ...publicOrder(order),
      userId: order.userId,
      userEmail: order.userEmail,
      userDisplayName: order.userDisplayName,
    })),
  });
}

async function adminReceiptDownload(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  await requireAdmin(request, ctx);
  return loadReceipt(ctx, await anyOrder(ctx, orderId));
}

async function adminConfirmOrder(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  assertSameOrigin(request);
  const admin = await requireAdmin(request, ctx);
  const order = await anyOrder(ctx, orderId);
  const body = await readJson(request).catch((error): Record<string, unknown> => {
    if (error instanceof HttpError && error.code === 'bad_json') return {};
    throw error;
  });
  const now = ctx.now();
  if (order.status === 'approved') {
    const membership = await ctx.repo.getMembership(order.userId);
    return json({
      ok: true,
      alreadyApproved: true,
      order: publicOrder(order),
      membership: publicMembership(membership, now),
    });
  }
  if (order.status !== 'receipt_uploaded' || !order.receiptKey) {
    throw new HttpError(409, 'receipt_required', '請先上傳收據。未核對收據並確認款項前，不會開通會員。');
  }
  const note = cleanName(body.note).slice(0, 500);
  order.status = 'approved';
  order.adminNote = note || null;
  order.reviewedBy = admin.id;
  order.reviewedAt = now;
  order.updatedAt = now;
  await ctx.repo.updateOrder(order);
  const plan = ctx.config.plans.find((item) => item.id === order.planId) ?? manualPlan(ctx.config);
  const durationMs = (plan?.durationDays ?? 120) * 86_400_000;
  const existing = await ctx.repo.getMembership(order.userId);
  const proposedEnd = now + durationMs;
  const keepCurrent = existing && isMembershipActive(existing, now) ? existing.currentPeriodEnd ?? 0 : 0;
  await ctx.repo.upsertMembership({
    userId: order.userId,
    status: 'active',
    source: 'manual',
    planId: order.planId,
    currentPeriodStart:
      existing && isMembershipActive(existing, now) ? existing.currentPeriodStart ?? now : now,
    currentPeriodEnd: Math.max(proposedEnd, keepCurrent),
    stripeCustomerId: existing?.stripeCustomerId ?? null,
    stripeSubscriptionId: existing?.stripeSubscriptionId ?? null,
    updatedAt: now,
  });
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: admin.id,
    action: 'order.approved',
    targetType: 'order',
    targetId: order.id,
    detail: JSON.stringify({
      userId: order.userId,
      amountCents: order.amountCents,
      currency: order.currency,
      referenceCode: order.referenceCode,
    }),
    createdAt: now,
  });
  const membership = await ctx.repo.getMembership(order.userId);
  return json({ ok: true, granted: true, order: publicOrder(order), membership: publicMembership(membership, now) });
}

async function adminRejectOrder(request: Request, ctx: RequestContext, orderId: string): Promise<Response> {
  assertSameOrigin(request);
  const admin = await requireAdmin(request, ctx);
  const order = await anyOrder(ctx, orderId);
  if (order.status === 'approved') {
    throw new HttpError(409, 'already_approved', '這張訂單已確認，不能改為拒絕。');
  }
  const body = await readJson(request);
  const now = ctx.now();
  order.status = 'rejected';
  order.adminNote = cleanName(body.note).slice(0, 500) || null;
  order.reviewedBy = admin.id;
  order.reviewedAt = now;
  order.updatedAt = now;
  await ctx.repo.updateOrder(order);
  await ctx.repo.addAudit({
    id: randomId(),
    actorId: admin.id,
    action: 'order.rejected',
    targetType: 'order',
    targetId: order.id,
    detail: JSON.stringify({ userId: order.userId }),
    createdAt: now,
  });
  const membership = await ctx.repo.getMembership(order.userId);
  return json({
    ok: true,
    granted: false,
    order: publicOrder(order),
    membership: publicMembership(membership, now),
  });
}

async function checkout(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const gate = assertStripeCheckoutAllowed(ctx.env);
  if (!gate.ok) return json({ ok: false, enabled: false, code: gate.code, error: gate.message }, gate.status);
  if (ctx.config.pricingStatus !== 'approved') {
    return json({ ok: false, enabled: false, code: 'pricing_unapproved', error: PRICING_NOTICE }, 409);
  }
  const membership = await ctx.repo.getMembership(user.id);
  const url = await createSubscriptionCheckout({
    env: ctx.env,
    fetchImpl: ctx.fetchImpl,
    userId: user.id,
    email: user.email,
    customerId: membership?.stripeCustomerId ?? null,
    origin: publicOrigin(request, ctx.env),
    config: ctx.config,
  });
  return json({ ok: true, url, granted: false });
}

async function portal(request: Request, ctx: RequestContext): Promise<Response> {
  assertSameOrigin(request);
  const user = await requireUser(request, ctx);
  const gate = assertStripePortalAllowed(ctx.env);
  if (!gate.ok) return json({ ok: false, enabled: false, code: gate.code, error: gate.message }, gate.status);
  const membership = await ctx.repo.getMembership(user.id);
  if (!membership?.stripeCustomerId) {
    throw new HttpError(409, 'no_stripe_customer', '尚未有 Stripe 顧客紀錄。會員只會在 Stripe 確認付款後建立。');
  }
  const url = await createBillingPortal({
    env: ctx.env,
    fetchImpl: ctx.fetchImpl,
    customerId: membership.stripeCustomerId,
    origin: publicOrigin(request, ctx.env),
  });
  return json({ ok: true, url });
}

async function webhook(request: Request, ctx: RequestContext): Promise<Response> {
  if (!ctx.env.STRIPE_WEBHOOK_SECRET) {
    return json({ ok: false, enabled: false, code: 'stripe_unconfigured', error: 'Stripe webhook 尚未設定。' }, 503);
  }
  const raw = await request.text();
  const valid = await verifyStripeSignature(
    raw,
    request.headers.get('stripe-signature'),
    ctx.env.STRIPE_WEBHOOK_SECRET,
    ctx.now(),
  );
  if (!valid) return json({ ok: false, code: 'invalid_signature', error: 'Stripe 簽名無效。' }, 400);
  let event: { id?: string; type?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } };
  try {
    event = JSON.parse(raw) as typeof event;
  } catch {
    return json({ ok: false, code: 'bad_json', error: 'Stripe 事件不是有效 JSON。' }, 400);
  }
  if (!event.id || !event.type) {
    return json({ ok: false, code: 'bad_event', error: 'Stripe 事件缺少 id 或 type。' }, 400);
  }
  if (liveEventBlocked(event, ctx.env)) {
    return json(
      {
        ok: false,
        code: 'live_billing_disabled',
        error: '已拒絕正式模式的 Stripe 事件。未設定 STRIPE_ALLOW_LIVE=true 之前，不會因此開通會員。',
      },
      403,
    );
  }
  const existing = await ctx.repo.getStripeEvent(event.id);
  if (existing) return json({ received: true, duplicate: true });
  await applyStripeEvent(
    { id: event.id, type: event.type, livemode: event.livemode, data: event.data },
    ctx,
  );
  await ctx.repo.insertStripeEvent({ id: event.id, type: event.type, processedAt: ctx.now() });
  return json({ received: true, duplicate: false });
}
