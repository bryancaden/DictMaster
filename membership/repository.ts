export type UserRole = 'user' | 'admin';

export interface UserRow {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  createdAt: number;
  updatedAt: number;
}

export interface SessionRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: number;
  createdAt: number;
  userAgent: string | null;
}

export type MembershipStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'expired';
export type MembershipSource = 'stripe' | 'manual';

export interface MembershipRow {
  userId: string;
  status: MembershipStatus;
  source: MembershipSource | null;
  planId: string | null;
  currentPeriodStart: number | null;
  currentPeriodEnd: number | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  updatedAt: number;
}

export type OrderStatus =
  | 'awaiting_receipt'
  | 'reported'
  | 'receipt_uploaded'
  | 'approved'
  | 'rejected';

export interface OrderRow {
  id: string;
  userId: string;
  planId: string;
  amountCents: number;
  currency: string;
  status: OrderStatus;
  referenceCode: string;
  payerNote: string | null;
  receiptKey: string | null;
  receiptFilename: string | null;
  receiptContentType: string | null;
  receiptSize: number | null;
  receiptSha256: string | null;
  receiptUploadedAt: number | null;
  adminNote: string | null;
  reviewedBy: string | null;
  reviewedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminOrderRow extends OrderRow {
  userEmail: string;
  userDisplayName: string;
}

export interface AuditRow {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: string | null;
  createdAt: number;
}

export interface DictationRecord {
  id: string;
  userId: string;
  title: string;
  kind: string;
  payload: string;
  createdAt: number;
  updatedAt: number;
}

export interface StripeEventRow {
  id: string;
  type: string;
  processedAt: number;
}

export interface MembershipRepository {
  ping(): Promise<void>;
  createUser(user: UserRow): Promise<void>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserById(id: string): Promise<UserRow | null>;
  updateDisplayName(id: string, displayName: string, updatedAt: number): Promise<void>;
  updateRole(id: string, role: UserRole, updatedAt: number): Promise<void>;
  createSession(session: SessionRow): Promise<void>;
  findSession(tokenHash: string): Promise<{ session: SessionRow; user: UserRow } | null>;
  deleteSession(id: string): Promise<void>;
  getMembership(userId: string): Promise<MembershipRow | null>;
  upsertMembership(row: MembershipRow): Promise<void>;
  findMembershipByStripeCustomer(customerId: string): Promise<MembershipRow | null>;
  findMembershipByStripeSubscription(subscriptionId: string): Promise<MembershipRow | null>;
  getStripeEvent(id: string): Promise<StripeEventRow | null>;
  insertStripeEvent(row: StripeEventRow): Promise<void>;
  createOrder(order: OrderRow): Promise<void>;
  getOrder(id: string): Promise<OrderRow | null>;
  updateOrder(order: OrderRow): Promise<void>;
  listOrdersByUser(userId: string): Promise<OrderRow[]>;
  findOpenOrder(userId: string): Promise<OrderRow | null>;
  listOrdersForAdmin(): Promise<AdminOrderRow[]>;
  addAudit(row: AuditRow): Promise<void>;
  listAudits(): Promise<AuditRow[]>;
  createRecord(row: DictationRecord): Promise<void>;
  getRecord(id: string): Promise<DictationRecord | null>;
  updateRecord(row: DictationRecord): Promise<void>;
  deleteRecord(id: string, userId: string): Promise<void>;
  listRecordsByUser(userId: string): Promise<DictationRecord[]>;
  getUsage(userId: string, day: string, feature: string): Promise<number>;
  incrementUsage(userId: string, day: string, feature: string): Promise<number>;
}

const OPEN_ORDER: OrderStatus[] = ['awaiting_receipt', 'reported', 'receipt_uploaded'];

function clone<T>(value: T): T {
  return structuredClone(value);
}

export interface MemoryState {
  users: UserRow[];
  sessions: SessionRow[];
  memberships: MembershipRow[];
  orders: OrderRow[];
  audits: AuditRow[];
  records: DictationRecord[];
  stripeEvents: StripeEventRow[];
  usage: Array<{ userId: string; day: string; feature: string; count: number }>;
}

export class MemoryRepository implements MembershipRepository {
  private users = new Map<string, UserRow>();
  private sessions = new Map<string, SessionRow>();
  private memberships = new Map<string, MembershipRow>();
  private orders = new Map<string, OrderRow>();
  private audits: AuditRow[] = [];
  private records = new Map<string, DictationRecord>();
  private stripeEvents = new Map<string, StripeEventRow>();
  private usage = new Map<string, number>();

  async ping(): Promise<void> {}

  exportState(): MemoryState {
    return {
      users: [...this.users.values()].map(clone),
      sessions: [...this.sessions.values()].map(clone),
      memberships: [...this.memberships.values()].map(clone),
      orders: [...this.orders.values()].map(clone),
      audits: this.audits.map(clone),
      records: [...this.records.values()].map(clone),
      stripeEvents: [...this.stripeEvents.values()].map(clone),
      usage: [...this.usage.entries()].map(([key, count]) => {
        const [userId, day, feature] = key.split('|');
        return { userId, day, feature, count };
      }),
    };
  }

  loadState(state: MemoryState): void {
    this.users = new Map(state.users.map((row) => [row.id, clone(row)]));
    this.sessions = new Map(state.sessions.map((row) => [row.id, clone(row)]));
    this.memberships = new Map(state.memberships.map((row) => [row.userId, clone(row)]));
    this.orders = new Map(state.orders.map((row) => [row.id, clone(row)]));
    this.audits = state.audits.map(clone);
    this.records = new Map(state.records.map((row) => [row.id, clone(row)]));
    this.stripeEvents = new Map(state.stripeEvents.map((row) => [row.id, clone(row)]));
    this.usage = new Map(
      state.usage.map((row) => [`${row.userId}|${row.day}|${row.feature}`, row.count]),
    );
  }

  async createUser(user: UserRow): Promise<void> {
    this.users.set(user.id, clone(user));
  }

  async findUserByEmail(email: string): Promise<UserRow | null> {
    const needle = email.toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === needle) return clone(user);
    }
    return null;
  }

  async findUserById(id: string): Promise<UserRow | null> {
    const user = this.users.get(id);
    return user ? clone(user) : null;
  }

  async updateDisplayName(id: string, displayName: string, updatedAt: number): Promise<void> {
    const user = this.users.get(id);
    if (!user) return;
    user.displayName = displayName;
    user.updatedAt = updatedAt;
  }

  async updateRole(id: string, role: UserRole, updatedAt: number): Promise<void> {
    const user = this.users.get(id);
    if (!user) return;
    user.role = role;
    user.updatedAt = updatedAt;
  }

  async createSession(session: SessionRow): Promise<void> {
    this.sessions.set(session.id, clone(session));
  }

  async findSession(tokenHash: string): Promise<{ session: SessionRow; user: UserRow } | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash !== tokenHash) continue;
      const user = this.users.get(session.userId);
      if (!user) return null;
      return { session: clone(session), user: clone(user) };
    }
    return null;
  }

  async deleteSession(id: string): Promise<void> {
    this.sessions.delete(id);
  }

  async getMembership(userId: string): Promise<MembershipRow | null> {
    const row = this.memberships.get(userId);
    return row ? clone(row) : null;
  }

  async upsertMembership(row: MembershipRow): Promise<void> {
    this.memberships.set(row.userId, clone(row));
  }

  async findMembershipByStripeCustomer(customerId: string): Promise<MembershipRow | null> {
    for (const row of this.memberships.values()) {
      if (row.stripeCustomerId === customerId) return clone(row);
    }
    return null;
  }

  async findMembershipByStripeSubscription(subscriptionId: string): Promise<MembershipRow | null> {
    for (const row of this.memberships.values()) {
      if (row.stripeSubscriptionId === subscriptionId) return clone(row);
    }
    return null;
  }

  async getStripeEvent(id: string): Promise<StripeEventRow | null> {
    const row = this.stripeEvents.get(id);
    return row ? clone(row) : null;
  }

  async insertStripeEvent(row: StripeEventRow): Promise<void> {
    if (this.stripeEvents.has(row.id)) return;
    this.stripeEvents.set(row.id, clone(row));
  }

  async createOrder(order: OrderRow): Promise<void> {
    this.orders.set(order.id, clone(order));
  }

  async getOrder(id: string): Promise<OrderRow | null> {
    const row = this.orders.get(id);
    return row ? clone(row) : null;
  }

  async updateOrder(order: OrderRow): Promise<void> {
    this.orders.set(order.id, clone(order));
  }

  async listOrdersByUser(userId: string): Promise<OrderRow[]> {
    return [...this.orders.values()]
      .filter((order) => order.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(clone);
  }

  async findOpenOrder(userId: string): Promise<OrderRow | null> {
    const open = [...this.orders.values()]
      .filter((order) => order.userId === userId && OPEN_ORDER.includes(order.status))
      .sort((a, b) => b.createdAt - a.createdAt);
    return open[0] ? clone(open[0]) : null;
  }

  async listOrdersForAdmin(): Promise<AdminOrderRow[]> {
    return [...this.orders.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 200)
      .map((order) => {
        const user = this.users.get(order.userId);
        return {
          ...clone(order),
          userEmail: user?.email ?? '',
          userDisplayName: user?.displayName ?? '',
        };
      });
  }

  async addAudit(row: AuditRow): Promise<void> {
    this.audits.push(clone(row));
  }

  async listAudits(): Promise<AuditRow[]> {
    return this.audits.map(clone);
  }

  async createRecord(row: DictationRecord): Promise<void> {
    this.records.set(row.id, clone(row));
  }

  async getRecord(id: string): Promise<DictationRecord | null> {
    const row = this.records.get(id);
    return row ? clone(row) : null;
  }

  async updateRecord(row: DictationRecord): Promise<void> {
    this.records.set(row.id, clone(row));
  }

  async deleteRecord(id: string, userId: string): Promise<void> {
    const row = this.records.get(id);
    if (row && row.userId === userId) this.records.delete(id);
  }

  async listRecordsByUser(userId: string): Promise<DictationRecord[]> {
    return [...this.records.values()]
      .filter((row) => row.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50)
      .map(clone);
  }

  async getUsage(userId: string, day: string, feature: string): Promise<number> {
    return this.usage.get(`${userId}|${day}|${feature}`) ?? 0;
  }

  async incrementUsage(userId: string, day: string, feature: string): Promise<number> {
    const key = `${userId}|${day}|${feature}`;
    const next = (this.usage.get(key) ?? 0) + 1;
    this.usage.set(key, next);
    return next;
  }
}
