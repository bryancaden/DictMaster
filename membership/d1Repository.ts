import { HttpError } from './errors';
import type {
  AdminOrderRow,
  AuditRow,
  DictationRecord,
  MembershipRepository,
  MembershipRow,
  MembershipSource,
  MembershipStatus,
  OrderRow,
  OrderStatus,
  SessionRow,
  StripeEventRow,
  UserRole,
  UserRow,
} from './repository';

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatement;
}

type SqlRow = Record<string, unknown>;

function str(row: SqlRow, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function strOrNull(row: SqlRow, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' ? value : null;
}

function num(row: SqlRow, key: string): number {
  const value = row[key];
  return typeof value === 'number' ? value : Number(value ?? 0);
}

function numOrNull(row: SqlRow, key: string): number | null {
  const value = row[key];
  if (value == null) return null;
  return typeof value === 'number' ? value : Number(value);
}

function userFrom(row: SqlRow | null): UserRow | null {
  if (!row) return null;
  const role: UserRole = row.role === 'admin' ? 'admin' : 'user';
  return {
    id: str(row, 'id'),
    email: str(row, 'email'),
    displayName: str(row, 'display_name'),
    passwordHash: str(row, 'password_hash'),
    role,
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  };
}

function membershipFrom(row: SqlRow | null): MembershipRow | null {
  if (!row) return null;
  const status = str(row, 'status') as MembershipStatus;
  const source = strOrNull(row, 'source') as MembershipSource | null;
  return {
    userId: str(row, 'user_id'),
    status,
    source,
    planId: strOrNull(row, 'plan_id'),
    currentPeriodStart: numOrNull(row, 'current_period_start'),
    currentPeriodEnd: numOrNull(row, 'current_period_end'),
    stripeCustomerId: strOrNull(row, 'stripe_customer_id'),
    stripeSubscriptionId: strOrNull(row, 'stripe_subscription_id'),
    updatedAt: num(row, 'updated_at'),
  };
}

function orderFrom(row: SqlRow | null): OrderRow | null {
  if (!row) return null;
  return {
    id: str(row, 'id'),
    userId: str(row, 'user_id'),
    planId: str(row, 'plan_id'),
    amountCents: num(row, 'amount_cents'),
    currency: str(row, 'currency'),
    status: str(row, 'status') as OrderStatus,
    referenceCode: str(row, 'reference_code'),
    payerNote: strOrNull(row, 'payer_note'),
    receiptKey: strOrNull(row, 'receipt_key'),
    receiptFilename: strOrNull(row, 'receipt_filename'),
    receiptContentType: strOrNull(row, 'receipt_content_type'),
    receiptSize: numOrNull(row, 'receipt_size'),
    receiptSha256: strOrNull(row, 'receipt_sha256'),
    receiptUploadedAt: numOrNull(row, 'receipt_uploaded_at'),
    adminNote: strOrNull(row, 'admin_note'),
    reviewedBy: strOrNull(row, 'reviewed_by'),
    reviewedAt: numOrNull(row, 'reviewed_at'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  };
}

function recordFrom(row: SqlRow | null): DictationRecord | null {
  if (!row) return null;
  return {
    id: str(row, 'id'),
    userId: str(row, 'user_id'),
    title: str(row, 'title'),
    kind: str(row, 'kind'),
    payload: str(row, 'payload'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  };
}

export class D1MembershipRepository implements MembershipRepository {
  constructor(private readonly db: D1DatabaseLike) {}

  async ping(): Promise<void> {
    await this.db.prepare('SELECT 1 AS ok').first();
  }

  async createUser(user: UserRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        user.id,
        user.email,
        user.displayName,
        user.passwordHash,
        user.role,
        user.createdAt,
        user.updatedAt,
      )
      .run();
  }

  async findUserByEmail(email: string): Promise<UserRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .bind(email.toLowerCase())
      .first<SqlRow>();
    return userFrom(row);
  }

  async findUserById(id: string): Promise<UserRow | null> {
    const row = await this.db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<SqlRow>();
    return userFrom(row);
  }

  async updateDisplayName(id: string, displayName: string, updatedAt: number): Promise<void> {
    await this.db
      .prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?')
      .bind(displayName, updatedAt, id)
      .run();
  }

  async updateRole(id: string, role: UserRole, updatedAt: number): Promise<void> {
    await this.db
      .prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
      .bind(role, updatedAt, id)
      .run();
  }

  async createSession(session: SessionRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        session.id,
        session.userId,
        session.tokenHash,
        session.expiresAt,
        session.createdAt,
        session.userAgent,
      )
      .run();
  }

  async findSession(tokenHash: string): Promise<{ session: SessionRow; user: UserRow } | null> {
    const row = await this.db
      .prepare(
        `SELECT s.id AS session_id, s.user_id AS session_user_id, s.token_hash, s.expires_at,
                s.created_at AS session_created_at, s.user_agent,
                u.id, u.email, u.display_name, u.password_hash, u.role, u.created_at, u.updated_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .bind(tokenHash)
      .first<SqlRow>();
    if (!row) return null;
    const user = userFrom(row);
    if (!user) return null;
    return {
      user,
      session: {
        id: str(row, 'session_id'),
        userId: str(row, 'session_user_id'),
        tokenHash: str(row, 'token_hash'),
        expiresAt: num(row, 'expires_at'),
        createdAt: num(row, 'session_created_at'),
        userAgent: strOrNull(row, 'user_agent'),
      },
    };
  }

  async deleteSession(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
  }

  async getMembership(userId: string): Promise<MembershipRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM memberships WHERE user_id = ?')
      .bind(userId)
      .first<SqlRow>();
    return membershipFrom(row);
  }

  async upsertMembership(row: MembershipRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO memberships (
           user_id, status, source, plan_id, current_period_start, current_period_end,
           stripe_customer_id, stripe_subscription_id, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           status = excluded.status,
           source = excluded.source,
           plan_id = excluded.plan_id,
           current_period_start = excluded.current_period_start,
           current_period_end = excluded.current_period_end,
           stripe_customer_id = excluded.stripe_customer_id,
           stripe_subscription_id = excluded.stripe_subscription_id,
           updated_at = excluded.updated_at`,
      )
      .bind(
        row.userId,
        row.status,
        row.source,
        row.planId,
        row.currentPeriodStart,
        row.currentPeriodEnd,
        row.stripeCustomerId,
        row.stripeSubscriptionId,
        row.updatedAt,
      )
      .run();
  }

  async findMembershipByStripeCustomer(customerId: string): Promise<MembershipRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM memberships WHERE stripe_customer_id = ?')
      .bind(customerId)
      .first<SqlRow>();
    return membershipFrom(row);
  }

  async findMembershipByStripeSubscription(subscriptionId: string): Promise<MembershipRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM memberships WHERE stripe_subscription_id = ?')
      .bind(subscriptionId)
      .first<SqlRow>();
    return membershipFrom(row);
  }

  async getStripeEvent(id: string): Promise<StripeEventRow | null> {
    const row = await this.db
      .prepare('SELECT id, type, processed_at FROM stripe_events WHERE id = ?')
      .bind(id)
      .first<SqlRow>();
    if (!row) return null;
    return { id: str(row, 'id'), type: str(row, 'type'), processedAt: num(row, 'processed_at') };
  }

  async insertStripeEvent(row: StripeEventRow): Promise<void> {
    await this.db
      .prepare('INSERT OR IGNORE INTO stripe_events (id, type, processed_at) VALUES (?, ?, ?)')
      .bind(row.id, row.type, row.processedAt)
      .run();
  }

  async createOrder(order: OrderRow): Promise<void> {
    await this.bindOrder(
      `INSERT INTO manual_orders (
         id, user_id, plan_id, amount_cents, currency, status, reference_code, payer_note,
         receipt_key, receipt_filename, receipt_content_type, receipt_size, receipt_sha256,
         receipt_uploaded_at, admin_note, reviewed_by, reviewed_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      order,
    ).run();
  }

  async getOrder(id: string): Promise<OrderRow | null> {
    const row = await this.db
      .prepare('SELECT * FROM manual_orders WHERE id = ?')
      .bind(id)
      .first<SqlRow>();
    return orderFrom(row);
  }

  async updateOrder(order: OrderRow): Promise<void> {
    await this.db
      .prepare(
        `UPDATE manual_orders SET
           status = ?, payer_note = ?, receipt_key = ?, receipt_filename = ?,
           receipt_content_type = ?, receipt_size = ?, receipt_sha256 = ?,
           receipt_uploaded_at = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ?,
           updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        order.status,
        order.payerNote,
        order.receiptKey,
        order.receiptFilename,
        order.receiptContentType,
        order.receiptSize,
        order.receiptSha256,
        order.receiptUploadedAt,
        order.adminNote,
        order.reviewedBy,
        order.reviewedAt,
        order.updatedAt,
        order.id,
        order.userId,
      )
      .run();
  }

  async listOrdersByUser(userId: string): Promise<OrderRow[]> {
    const result = await this.db
      .prepare(
        'SELECT * FROM manual_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
      )
      .bind(userId)
      .all<SqlRow>();
    return (result.results ?? []).map((row) => orderFrom(row)).filter((row): row is OrderRow => !!row);
  }

  async findOpenOrder(userId: string): Promise<OrderRow | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM manual_orders
         WHERE user_id = ? AND status IN ('awaiting_receipt', 'reported', 'receipt_uploaded')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(userId)
      .first<SqlRow>();
    return orderFrom(row);
  }

  async listOrdersForAdmin(): Promise<AdminOrderRow[]> {
    const result = await this.db
      .prepare(
        `SELECT o.*, u.email AS user_email, u.display_name AS user_display_name
         FROM manual_orders o
         JOIN users u ON u.id = o.user_id
         ORDER BY o.created_at DESC
         LIMIT 200`,
      )
      .all<SqlRow>();
    return (result.results ?? []).map((row) => {
      const order = orderFrom(row);
      if (!order) {
        throw new HttpError(500, 'order_decode_failed', '未能讀取訂單。');
      }
      return {
        ...order,
        userEmail: str(row, 'user_email'),
        userDisplayName: str(row, 'user_display_name'),
      };
    });
  }

  async addAudit(row: AuditRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(row.id, row.actorId, row.action, row.targetType, row.targetId, row.detail, row.createdAt)
      .run();
  }

  async listAudits(): Promise<AuditRow[]> {
    const result = await this.db
      .prepare('SELECT * FROM audit_log ORDER BY created_at ASC LIMIT 500')
      .all<SqlRow>();
    return (result.results ?? []).map((row) => ({
      id: str(row, 'id'),
      actorId: strOrNull(row, 'actor_id'),
      action: str(row, 'action'),
      targetType: strOrNull(row, 'target_type'),
      targetId: strOrNull(row, 'target_id'),
      detail: strOrNull(row, 'detail'),
      createdAt: num(row, 'created_at'),
    }));
  }

  async createRecord(row: DictationRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO dictation_records (id, user_id, title, kind, payload, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(row.id, row.userId, row.title, row.kind, row.payload, row.createdAt, row.updatedAt)
      .run();
  }

  async getRecord(id: string): Promise<DictationRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM dictation_records WHERE id = ?')
      .bind(id)
      .first<SqlRow>();
    return recordFrom(row);
  }

  async updateRecord(row: DictationRecord): Promise<void> {
    await this.db
      .prepare(
        `UPDATE dictation_records SET title = ?, kind = ?, payload = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(row.title, row.kind, row.payload, row.updatedAt, row.id, row.userId)
      .run();
  }

  async deleteRecord(id: string, userId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM dictation_records WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .run();
  }

  async listRecordsByUser(userId: string): Promise<DictationRecord[]> {
    const result = await this.db
      .prepare(
        'SELECT * FROM dictation_records WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
      )
      .bind(userId)
      .all<SqlRow>();
    return (result.results ?? [])
      .map((row) => recordFrom(row))
      .filter((row): row is DictationRecord => !!row);
  }

  async getUsage(userId: string, day: string, feature: string): Promise<number> {
    const row = await this.db
      .prepare('SELECT count FROM usage_daily WHERE user_id = ? AND day = ? AND feature = ?')
      .bind(userId, day, feature)
      .first<SqlRow>();
    return row ? num(row, 'count') : 0;
  }

  async incrementUsage(userId: string, day: string, feature: string): Promise<number> {
    await this.db
      .prepare(
        `INSERT INTO usage_daily (user_id, day, feature, count) VALUES (?, ?, ?, 1)
         ON CONFLICT(user_id, day, feature) DO UPDATE SET count = count + 1`,
      )
      .bind(userId, day, feature)
      .run();
    return this.getUsage(userId, day, feature);
  }

  private bindOrder(sql: string, order: OrderRow): D1PreparedStatement {
    return this.db
      .prepare(sql)
      .bind(
        order.id,
        order.userId,
        order.planId,
        order.amountCents,
        order.currency,
        order.status,
        order.referenceCode,
        order.payerNote,
        order.receiptKey,
        order.receiptFilename,
        order.receiptContentType,
        order.receiptSize,
        order.receiptSha256,
        order.receiptUploadedAt,
        order.adminNote,
        order.reviewedBy,
        order.reviewedAt,
        order.createdAt,
        order.updatedAt,
      );
  }
}
