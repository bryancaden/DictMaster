import React, { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { PRICING_NOTICE, STRIPE_DISABLED_MESSAGE } from '../../membership/config';
import {
  fetchAccount,
  fetchManualInstructions,
  fetchPublicConfig,
  formatMemberDate,
  membershipLabel,
  postJson,
  type AccountState,
  type ManualInstructions,
  type PublicConfig,
} from '../services/membershipClient';

function Shell({ children }: { children: React.ReactNode }) {
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  useEffect(() => {
    fetchAccount()
      .then((account) => setLoggedIn(Boolean(account)))
      .catch(() => setLoggedIn(false));
  }, []);

  async function logout() {
    await postJson('/api/auth/logout');
    window.location.href = '/';
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <header className="bg-white border-b border-indigo-100">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between gap-3">
          <a href="/" className="flex items-center gap-2 font-bold text-slate-800">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-pink-500 text-white flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </span>
            默書小伴侶
          </a>
          <nav className="flex flex-wrap gap-3 text-sm font-semibold text-slate-600">
            <a href="/membership" className="hover:text-indigo-700">會員</a>
            {loggedIn ? (
              <>
                <a href="/account" className="hover:text-indigo-700">帳戶</a>
                <button type="button" onClick={logout} className="hover:text-indigo-700">登出</button>
              </>
            ) : (
              <a href="/login" className="hover:text-indigo-700">登入</a>
            )}
          </nav>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-8">{children}</main>
      <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        <div className="flex flex-wrap justify-center gap-4">
          <a href="/terms">條款草稿</a>
          <a href="/privacy">私隱草稿</a>
          <a href="/contact">聯絡</a>
          <a href="/">返回默書</a>
        </div>
      </footer>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
      {children}
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <section className="bg-white border border-slate-200 rounded-3xl p-5 sm:p-6 shadow-sm">{children}</section>;
}

function Field({
  label,
  type,
  value,
  onChange,
  autoComplete,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
}) {
  return (
    <label className="block text-sm font-semibold text-slate-700">
      {label}
      <input
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-base font-medium focus:outline-none focus:ring-2 focus:ring-indigo-400"
      />
    </label>
  );
}

function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const result = await postJson('/api/auth/login', { email, password });
    setBusy(false);
    if (!result.ok) {
      setError(String(result.data.error || '登入失敗，請再試一次。'));
      return;
    }
    window.location.href = '/account';
  }

  return (
    <Shell>
      <Card>
        <h1 className="text-2xl font-bold">家長登入</h1>
        <p className="mt-2 text-sm text-slate-600">登入後可以查看會員狀態、訂單和雲端默書紀錄。默書練習本身仍可在這部裝置使用。</p>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <Field label="電郵" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <Field label="密碼" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
          {error && <p className="text-sm font-semibold text-rose-700">{error}</p>}
          <button type="submit" disabled={busy} className="w-full rounded-xl bg-indigo-600 text-white font-bold py-3 disabled:opacity-60">
            {busy ? '登入中…' : '登入'}
          </button>
        </form>
        <p className="mt-4 text-sm">
          未有帳戶？ <a className="text-indigo-700 font-bold" href="/signup">註冊</a>
        </p>
      </Card>
    </Shell>
  );
}

function SignupPage() {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError('兩次輸入的密碼不相同。');
      return;
    }
    setBusy(true);
    setError('');
    const result = await postJson('/api/auth/signup', { displayName, email, password });
    setBusy(false);
    if (!result.ok) {
      setError(String(result.data.error || '註冊失敗，請再試一次。'));
      return;
    }
    window.location.href = '/account';
  }

  return (
    <Shell>
      <Card>
        <h1 className="text-2xl font-bold">建立家長帳戶</h1>
        <p className="mt-2 text-sm text-slate-600">這個帳戶用來管理會員和付款。小朋友可以先用免費默書，不必立刻付款。</p>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <Field label="家長姓名" type="text" value={displayName} onChange={setDisplayName} autoComplete="name" />
          <Field label="電郵" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <Field label="密碼（至少 8 個字元）" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
          <Field label="再輸入密碼" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          {error && <p className="text-sm font-semibold text-rose-700">{error}</p>}
          <button type="submit" disabled={busy} className="w-full rounded-xl bg-indigo-600 text-white font-bold py-3 disabled:opacity-60">
            {busy ? '建立中…' : '註冊'}
          </button>
        </form>
        <p className="mt-4 text-sm">
          已有帳戶？ <a className="text-indigo-700 font-bold" href="/login">登入</a>
        </p>
      </Card>
    </Shell>
  );
}

function AccountPage() {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [records, setRecords] = useState<Array<Record<string, unknown>>>([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    Promise.all([
      fetchAccount(),
      fetchPublicConfig(),
      fetch('/api/orders', { credentials: 'include' }).then((res) => res.json()).catch(() => ({})),
      fetch('/api/records', { credentials: 'include' }).then((res) => res.json()).catch(() => ({})),
    ]).then(([nextAccount, nextConfig, orderBody, recordBody]) => {
      if (!nextAccount) {
        window.location.href = '/login';
        return;
      }
      setAccount(nextAccount);
      setName(nextAccount.user.displayName);
      setConfig(nextConfig);
      setOrders(Array.isArray(orderBody.orders) ? orderBody.orders : []);
      setRecords(Array.isArray(recordBody.records) ? recordBody.records : []);
    });
  }, []);

  async function saveName(event: React.FormEvent) {
    event.preventDefault();
    const res = await fetch('/api/account', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(String(data.error || '未能更新姓名。'));
      return;
    }
    setAccount(data as AccountState);
    setMessage('已更新姓名。');
  }

  async function logout() {
    await postJson('/api/auth/logout');
    window.location.href = '/';
  }

  if (!account) {
    return (
      <Shell>
        <p className="text-sm text-slate-500">正在讀取帳戶…</p>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="space-y-4">
        {config && !config.collecting && <Notice>{config.pricingNotice || PRICING_NOTICE}</Notice>}
        <Card>
          <h1 className="text-2xl font-bold">帳戶與會員狀態</h1>
          <p className="mt-3 text-lg font-semibold">{account.user.displayName}</p>
          <p className="text-sm text-slate-600">{account.user.email}</p>
          <p className="mt-3 inline-flex rounded-full bg-indigo-50 text-indigo-800 px-3 py-1 text-sm font-bold">
            {membershipLabel(account.membership.status, account.membership.active)}
          </p>
          {account.membership.active && (
            <p className="mt-2 text-sm">有效至 {formatMemberDate(account.membership.currentPeriodEnd)}（香港時間）</p>
          )}
          <p className="mt-2 text-sm text-slate-600">
            來源：{account.membership.source === 'stripe' ? 'Stripe 訂閱' : account.membership.source === 'manual' ? '人手轉帳' : '未有'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <a href="/membership" className="rounded-xl bg-indigo-600 text-white px-4 py-2 text-sm font-bold">查看會員方案</a>
            {account.user.role === 'admin' && (
              <a href="/admin" className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold">審核付款</a>
            )}
            <button type="button" onClick={logout} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold">登出</button>
          </div>
        </Card>
        <Card>
          <h2 className="font-bold">更改顯示姓名</h2>
          <form onSubmit={saveName} className="mt-3 flex flex-col sm:flex-row gap-2">
            <input value={name} onChange={(event) => setName(event.target.value)} className="flex-1 rounded-xl border border-slate-200 px-3 py-2" />
            <button className="rounded-xl bg-slate-800 text-white px-4 py-2 font-bold" type="submit">儲存</button>
          </form>
          {message && <p className="mt-2 text-sm">{message}</p>}
        </Card>
        <Card>
          <h2 className="font-bold">我的轉帳訂單</h2>
          {orders.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">未有訂單。網站未開始收款時，不能建立付款訂單。</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {orders.map((order) => (
                <li key={String(order.id)} className="rounded-xl bg-slate-50 px-3 py-2">
                  {String(order.referenceCode)} · {String(order.status)} · {String(order.amountCents)} 仙
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="font-bold">雲端默書紀錄</h2>
          <p className="mt-1 text-sm text-slate-600">只顯示這個帳戶自己的紀錄。</p>
          {records.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">未有雲端紀錄。登入後完成默書，成績會嘗試保存到這裡。</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {records.map((record) => (
                <li key={String(record.id)} className="rounded-xl bg-slate-50 px-3 py-2">{String(record.title)}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </Shell>
  );
}

function MembershipPage() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [instructions, setInstructions] = useState<ManualInstructions | null>(null);
  const [message, setMessage] = useState('');
  const [order, setOrder] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([fetchPublicConfig(), fetchAccount(), fetchManualInstructions()]).then(
      ([nextConfig, nextAccount, nextInstructions]) => {
        setConfig(nextConfig);
        setAccount(nextAccount);
        setInstructions(nextInstructions);
      },
    );
  }, []);

  async function startStripe() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/billing/checkout');
    setBusy(false);
    if (!result.ok || typeof result.data.url !== 'string') {
      setMessage(String(result.data.error || STRIPE_DISABLED_MESSAGE));
      return;
    }
    window.location.href = result.data.url;
  }

  async function createOrder() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/billing/manual/orders');
    setBusy(false);
    if (!result.ok) {
      setMessage(String(result.data.error || '暫時不能建立轉帳訂單。'));
      return;
    }
    setOrder((result.data.order as Record<string, unknown>) || null);
  }

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order?.id) return;
    const input = event.currentTarget.elements.namedItem('receipt') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      setMessage('請選擇收據檔案。');
      return;
    }
    const form = new FormData();
    form.set('receipt', file);
    setBusy(true);
    const res = await fetch(`/api/orders/${order.id}/receipt`, { method: 'POST', body: form, credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setMessage(String(data.error || '上傳失敗。'));
      return;
    }
    setOrder(data.order || order);
    setMessage('收據已上傳。會員尚未生效，需等管理員確認款項到帳。');
  }

  const stripeMessage =
    config?.stripe === 'live_refused'
      ? '已拒絕正式 Stripe 金鑰，結帳未啟用。'
      : config?.stripeCheckoutEnabled
        ? null
        : STRIPE_DISABLED_MESSAGE;

  return (
    <Shell>
      <div className="space-y-4">
        <Notice>{config?.pricingNotice || PRICING_NOTICE}</Notice>
        <Card>
          <h1 className="text-2xl font-bold">會員方案（草稿）</h1>
          <p className="mt-2 text-sm text-slate-600">價錢尚未核定。免費默書、朗讀、列印和自行核對會繼續可用。</p>
          <div className="mt-4 grid sm:grid-cols-2 gap-3 text-sm">
            <div className="rounded-2xl bg-emerald-50 p-4">
              <h2 className="font-bold text-emerald-900">免費可用</h2>
              <ul className="mt-2 space-y-1 text-emerald-950">
                {(config?.featureLabels.free ?? []).map((item) => <li key={item}>· {item}</li>)}
              </ul>
            </div>
            <div className="rounded-2xl bg-indigo-50 p-4">
              <h2 className="font-bold text-indigo-900">會員功能</h2>
              <ul className="mt-2 space-y-1 text-indigo-950">
                {(config?.featureLabels.member ?? []).map((item) => <li key={item}>· {item}</li>)}
              </ul>
            </div>
          </div>
        </Card>
        {(config?.plans ?? []).map((plan) => (
          <Card key={plan.id}>
            <h2 className="text-lg font-bold">{plan.name}</h2>
            <p className="mt-1 text-sm text-slate-600">{plan.description}</p>
            <p className="mt-3 text-xl font-bold">{plan.amountLabel}</p>
          </Card>
        ))}
        <Card>
          <h2 className="font-bold">Stripe 訂閱結帳</h2>
          <p className="mt-2 text-sm text-slate-600">
            {stripeMessage || '可以前往 Stripe 測試結帳。返回這個網站不會開通會員，必須等 Stripe webhook 確認。'}
          </p>
          <button type="button" disabled={busy || !account || !config?.stripeCheckoutEnabled} onClick={startStripe} className="mt-3 rounded-xl bg-indigo-600 text-white px-4 py-2 font-bold disabled:opacity-50">
            {config?.stripeCheckoutEnabled ? '前往 Stripe 結帳' : 'Stripe 結帳尚未啟用'}
          </button>
          {!account && (
            <a href="/login" className="mt-3 ml-3 inline-block font-bold text-indigo-700">請先登入</a>
          )}
        </Card>
        <Card>
          <h2 className="font-bold">人手轉帳</h2>
          {!instructions?.configured ? (
            <p className="mt-2 text-sm font-semibold text-amber-800">{instructions?.message || '收款資料尚未設定'}</p>
          ) : (
            <div className="mt-3 text-sm space-y-1">
              <p>{instructions.message}</p>
              {instructions.payee && <p>收款人：{instructions.payee}</p>}
              {instructions.fps && <p>轉數快 FPS：{instructions.fps}</p>}
              {instructions.bankName && <p>銀行：{instructions.bankName}</p>}
              {instructions.bankAccount && <p>帳戶號碼：{instructions.bankAccount}</p>}
              {instructions.payme && <p>PayMe：{instructions.payme}</p>}
              {instructions.note && <p>{instructions.note}</p>}
            </div>
          )}
          {account && (
            <button type="button" onClick={createOrder} disabled={busy || !config?.collecting} className="mt-3 rounded-xl border border-slate-300 px-4 py-2 font-bold disabled:opacity-50">
              建立轉帳訂單
            </button>
          )}
          {order && (
            <form onSubmit={upload} className="mt-4 space-y-2 text-sm">
              <p className="font-bold">參考編號：{String(order.referenceCode)}</p>
              <p>請在轉帳備註填上這個編號，然後上傳收據。上傳本身不會開通會員。</p>
              <input name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="block" />
              <button className="rounded-xl bg-slate-800 text-white px-4 py-2 font-bold" type="submit" disabled={busy}>上傳收據</button>
            </form>
          )}
          {message && <p className="mt-3 text-sm font-semibold">{message}</p>}
        </Card>
      </div>
    </Shell>
  );
}

function BillingReturn({ ok }: { ok: boolean }) {
  return (
    <Shell>
      <Card>
        <h1 className="text-2xl font-bold">{ok ? '已從 Stripe 返回' : '已取消結帳'}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-700">
          這個頁面不會開通會員。Stripe 訂閱只會在伺服器收到並核對 webhook 之後生效。如果款項已付，請稍後到帳戶頁查看狀態。
        </p>
        <a href="/account" className="mt-4 inline-block font-bold text-indigo-700">查看帳戶</a>
      </Card>
    </Shell>
  );
}

function DraftLegal({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Shell>
      <div className="space-y-4">
        <Notice>草稿。創辦人法律主體、聯絡資料、收據保存、退款、試用和爭議規則都尚未確定，本頁不構成正式法律文件。</Notice>
        <Card>
          <h1 className="text-2xl font-bold">{title}</h1>
          <div className="mt-4 space-y-3 text-sm leading-6 text-slate-700">{children}</div>
        </Card>
      </div>
    </Shell>
  );
}

function TermsPage() {
  return (
    <DraftLegal title="條款草稿">
      <p>默書小伴侶（DictMaster）現時由創辦人準備中。法律主體名稱尚未確定，所以本條款不能視為已生效的合約。</p>
      <p>免費功能包括基本默書朗讀、列印默書紙、自行核對，以及保存在這部裝置上的練習資料。會員功能的範圍和價錢以網站設定為準，現時價錢未核定，網站尚未開始收款。</p>
      <p>Stripe 訂閱會在 Stripe 確認付款後才生效。人手轉帳要等管理員核對收據並確認款項到帳，上傳收據或自行申報付款不會開通會員。</p>
      <p>退款、試用期、自動續訂的取消方式，以及爭議處理規則都尚未制定。在正式條款公布前，請不要把草稿價錢或草稿流程當成已承諾的服務。</p>
    </DraftLegal>
  );
}

function PrivacyPage() {
  return (
    <DraftLegal title="私隱草稿">
      <p>帳戶會保存家長姓名、電郵、密碼雜湊、登入階段，以及會員和訂單狀態。密碼用 Web Crypto PBKDF2 雜湊，不會以明文儲存。</p>
      <p>默書內容可以只留在這部裝置。登入後的雲端紀錄只供該帳戶查看和修改。收據檔案會放在非公開的儲存空間，不會發出公開網址。</p>
      <p>收據要保存多久、由誰負責刪除、以及正式的資料查閱和刪除途徑都尚未確定。現時沒有設定自動刪除期限。</p>
      <p>Gemini 辨識用的 API 金鑰只留在伺服器，不會放到瀏覽器程式或一般 API 回應裡。付款由 Stripe 或人手轉帳處理，本網站不保存完整信用卡號碼。</p>
    </DraftLegal>
  );
}

function ContactPage() {
  const [email, setEmail] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    fetchPublicConfig().then((config) => {
      setEmail(config?.contactEmail ?? null);
      setLoaded(true);
    });
  }, []);
  return (
    <DraftLegal title="聯絡">
      <p>正式聯絡電郵、電話和通訊地址尚未由創辦人提供。</p>
      {loaded && !email && <p className="font-semibold">聯絡資料尚未設定。</p>}
      {email && <p>暫時聯絡電郵：{email}</p>}
      <p>付款爭議、退款和收據查詢的處理規則仍是草稿，請先不要把這個頁面當成客服承諾。</p>
    </DraftLegal>
  );
}

function AdminPage() {
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  async function load() {
    const res = await fetch('/api/admin/orders', { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(String(data.error || '未能讀取訂單。'));
      return;
    }
    setOrders(Array.isArray(data.orders) ? data.orders : []);
  }

  useEffect(() => {
    load();
  }, []);

  async function review(id: string, action: 'confirm' | 'reject') {
    const result = await postJson(`/api/admin/orders/${id}/${action}`, { note });
    if (!result.ok) {
      setError(String(result.data.error || '審核失敗。'));
      return;
    }
    setError('');
    await load();
  }

  async function openReceipt(id: string) {
    const res = await fetch(`/api/admin/orders/${id}/receipt`, { credentials: 'include' });
    if (!res.ok) {
      setError('未能開啟收據。');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
  }

  return (
    <Shell>
      <div className="space-y-4">
        <Notice>確認訂單代表你已核對收據，並且款項已經到帳。這個動作才會開通會員。</Notice>
        <Card>
          <h1 className="text-2xl font-bold">人手付款審核</h1>
          <label className="mt-3 block text-sm font-semibold">
            管理員備註
            <input value={note} onChange={(event) => setNote(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          {error && <p className="mt-3 text-sm font-semibold text-rose-700">{error}</p>}
          <ul className="mt-4 space-y-3">
            {orders.map((order) => (
              <li key={String(order.id)} className="rounded-2xl border border-slate-200 p-3 text-sm">
                <p className="font-bold">{String(order.referenceCode)} · {String(order.status)}</p>
                <p>{String(order.userDisplayName)} · {String(order.userEmail)}</p>
                <p>{String(order.amountCents)} {String(order.currency)}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {Boolean(order.hasReceipt) && (
                    <button type="button" className="rounded-lg border px-3 py-1 font-bold" onClick={() => openReceipt(String(order.id))}>查看收據</button>
                  )}
                  <button type="button" className="rounded-lg bg-emerald-700 text-white px-3 py-1 font-bold" onClick={() => review(String(order.id), 'confirm')}>確認到帳</button>
                  <button type="button" className="rounded-lg bg-rose-700 text-white px-3 py-1 font-bold" onClick={() => review(String(order.id), 'reject')}>拒絕</button>
                </div>
              </li>
            ))}
            {orders.length === 0 && <li className="text-slate-500">未有訂單。</li>}
          </ul>
        </Card>
      </div>
    </Shell>
  );
}

export function renderSitePage(pathname: string): React.ReactNode | null {
  switch (pathname) {
    case '/login':
      return <LoginPage />;
    case '/signup':
      return <SignupPage />;
    case '/account':
      return <AccountPage />;
    case '/membership':
      return <MembershipPage />;
    case '/admin':
      return <AdminPage />;
    case '/terms':
      return <TermsPage />;
    case '/privacy':
      return <PrivacyPage />;
    case '/contact':
      return <ContactPage />;
    case '/billing/success':
      return <BillingReturn ok />;
    case '/billing/cancel':
      return <BillingReturn ok={false} />;
    default:
      return null;
  }
}

export function MembershipHomeBanner({
  notice,
  ocrBlocked,
}: {
  notice: string | null;
  ocrBlocked: boolean;
}) {
  if (!notice && !ocrBlocked) return null;
  return (
    <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      {notice && <p className="font-bold">{notice}</p>}
      <p className={notice ? 'mt-1' : ''}>
        基本默書朗讀、列印和自行核對可以免費使用。
        {ocrBlocked ? ' AI 拍照辨識和相片批改現為會員功能。' : ' AI 功能的正式收費範圍尚未核定。'}
        <a href="/membership" className="ml-2 font-bold text-indigo-800 underline">查看會員草稿</a>
      </p>
    </div>
  );
}
