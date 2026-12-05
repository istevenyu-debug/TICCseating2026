/**
 * 年代買方行前通知（12-05 使用者）：
 *  - 上傳年代新匯出（節目名稱、地點、場次時間、訂單編號、票區、座位、原價、售價、票種、付款方式、取票方式、訂購者、email、電話）。
 *  - 依 Email 合併，一人一封，列出他的座位；依取票方式（電子／紙本）加不同提醒。
 *  - 排除「我們開的」：揪團已對到的訂單、後台填的排除名單（訂購者、Email 或訂單編號）。
 *  - 用另一個寄件信箱（第二信箱）寄；每天上限（預設 450，Gmail 約 500／天），超過的隔天自動接著寄。
 *  - 防誤寄：一定先預覽、可寄測試信給自己；伺服器再檢查一次；同一個 Email 絕不重寄。
 */
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';
import { orderBase } from './eraParse';
import { isValidEmail } from './validation';

const CFG_KEY = 'eraNotice';
const E_TIP = '電子票：入場時請直接打開「年代售票」App 出示 QR（請不要用截圖）。若是別人轉贈給您的票，請先在 App 按「接收票券」。';
const MAIL2_KEY = 'email2';
export const ERA_NOTICE = 'era_notice';

export interface NoticeCfg { subject: string; body: string; eTip: string; paperTip: string; contact: string; exclude: string; testEmail: string; cap: number }
const DEFAULT_CFG: NoticeCfg = {
  subject: '行前通知',
  body: '感謝您購買本場次的票券，提醒您入場資訊：\n日期：12/9（三）\n17:30 開放入場，18:20 前完成報到，18:30 開始，請提早到場。\n地點：台北國際會議中心大會堂（請依票上樓層入場）\n驗票後會為您戴上手環，中場進出請出示手環。',
  eTip: E_TIP,
  paperTip: '紙本票：請記得攜帶紙本票券入場。',
  contact: '',
  exclude: '',
  testEmail: '',
  cap: 450,
};
export interface Mail2 { host: string; port: number; user: string; pass: string; fromName: string }

async function getJson<T>(db: Db, key: string, def: T): Promise<T> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, key));
  try { return r?.value ? { ...def, ...JSON.parse(r.value) } : def; } catch { return def; }
}
async function putJson(db: Db, key: string, v: unknown) {
  await db.insert(t.appSetting).values({ key, value: JSON.stringify(v) }).onConflictDoUpdate({ target: t.appSetting.key, set: { value: JSON.stringify(v) } });
}
async function ev0(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) throw new BookingError('NO_EVENT', '目前沒有場次');
  return ev;
}

/* ---------- 第二寄件信箱 ---------- */

export async function getMail2(db: Db): Promise<Mail2 | null> {
  const m = await getJson<Partial<Mail2>>(db, MAIL2_KEY, {});
  return m.user && m.pass ? { host: m.host || 'smtp.gmail.com', port: m.port || 465, user: m.user, pass: m.pass, fromName: m.fromName ?? '' } : null;
}
export async function saveMail2(db: Db, actor: string, v: { user: string; pass?: string; fromName: string; host?: string; port?: number }) {
  const cur = await getJson<Partial<Mail2>>(db, MAIL2_KEY, {});
  const next = { host: (v.host || cur.host || 'smtp.gmail.com').trim(), port: v.port || cur.port || 465, user: v.user.trim(), pass: v.pass?.trim() ? v.pass.trim() : cur.pass ?? '', fromName: v.fromName.trim() };
  if (next.user && !isValidEmail(next.user)) throw new BookingError('INVALID', '寄件信箱格式不正確');
  await putJson(db, MAIL2_KEY, next);
  await db.insert(t.auditLog).values({ actor, action: 'email2_settings', target: MAIL2_KEY, detail: JSON.stringify({ user: next.user, fromName: next.fromName, passSet: !!next.pass }) });
  return { ok: true };
}

/* ---------- 設定（後台填） ---------- */

export const getNoticeCfg = async (db: Db) => tidyCfg(await getJson<NoticeCfg>(db, CFG_KEY, DEFAULT_CFG));

/** 12-06：已存的設定自動整理（不必重填）：
 *  電子票不要截圖；內文的「主旨：」移到主旨；拿掉重複的「親愛的朋友您好」；報到流程 ② 不重複講年代 App */
export function tidyCfg(c: NoticeCfg): NoticeCfg {
  let subject = c.subject;
  const body = c.body.split('\n').filter((line) => {
    const x = line.trim();
    const m = x.match(/^主旨[：:]\s*(.+)$/);
    if (m) { if (!subject.trim() || subject.trim() === '行前通知') subject = m[1].trim(); return false; }
    return !/^親愛的朋友(們)?[，,]?\s*您?好[：:！!]?$/.test(x);
  }).map((line) => line.replace(/出示：電子 ?QR ?Code 或實體票券（電子票券請於年代 ?App 開啟 ?QR ?Code）/, '出示：電子 QR Code 或紙本票券（請看上方「您的票」）'))
    .join('\n').replace(/^\n+/, '');
  const eTip = /截圖備用/.test(c.eTip) ? E_TIP : c.eTip;
  return { ...c, subject: subject.slice(0, 80), body, eTip };
}
export async function saveNoticeCfg(db: Db, actor: string, v: Partial<NoticeCfg>) {
  const cur = await getNoticeCfg(db);
  const next: NoticeCfg = {
    subject: String(v.subject ?? cur.subject).slice(0, 80), body: String(v.body ?? cur.body).slice(0, 3000), eTip: String(v.eTip ?? cur.eTip).slice(0, 500),
    paperTip: String(v.paperTip ?? cur.paperTip).slice(0, 500), contact: String(v.contact ?? cur.contact).slice(0, 300), exclude: String(v.exclude ?? cur.exclude).slice(0, 5000),
    testEmail: String(v.testEmail ?? cur.testEmail).trim().slice(0, 120), cap: Math.min(2000, Math.max(10, Number(v.cap ?? cur.cap) || 450)),
  };
  if (next.testEmail && !isValidEmail(next.testEmail)) throw new BookingError('INVALID', '測試信箱格式不正確');
  await putJson(db, CFG_KEY, next);
  await db.insert(t.auditLog).values({ actor, action: 'era_notice_cfg', target: CFG_KEY, detail: JSON.stringify({ subject: next.subject, cap: next.cap }) });
  return next;
}

/* ---------- 上傳名單 ---------- */

export type BuyerRow = { ticketNo: string; seat: string; pickup: string; buyer: string; email: string; phone: string; ticketType: string };

/** 換掉整份名單（只影響行前通知；寄過的紀錄保留，不會重寄） */
export async function uploadBuyers(db: Db, actor: string, rows: BuyerRow[]) {
  const ev = await ev0(db);
  const clean = rows.map((r) => ({
    ticketNo: String(r.ticketNo ?? '').trim().toUpperCase().slice(0, 40), seat: String(r.seat ?? '').trim().slice(0, 40), pickup: String(r.pickup ?? '').trim().slice(0, 40),
    buyer: String(r.buyer ?? '').trim().slice(0, 60), email: String(r.email ?? '').trim().toLowerCase().slice(0, 120), phone: String(r.phone ?? '').replace(/[^\d+]/g, '').slice(0, 20),
    ticketType: String(r.ticketType ?? '').trim().slice(0, 40),
  })).filter((r) => /^[A-Z0-9]{6,}/.test(r.ticketNo));
  if (!clean.length) throw new BookingError('INVALID', '名單裡沒有訂單編號，請確認是年代的匯出檔。');
  await db.transaction(async (tx) => {
    await tx.delete(t.eraBuyer).where(eq(t.eraBuyer.eventId, ev.id));
    for (let i = 0; i < clean.length; i += 500) {
      await tx.insert(t.eraBuyer).values(clean.slice(i, i + 500).map((r) => ({ ...r, eventId: ev.id, orderNo: orderBase(r.ticketNo) })));
    }
    await tx.insert(t.auditLog).values({ actor, action: 'era_buyer_upload', target: 'era_buyer', detail: JSON.stringify({ count: clean.length }) });
  });
  return { count: clean.length };
}

/* ---------- 分組、排除 ---------- */

const isPaper = (pickup: string) => /郵寄|現場|紙本|取票|超商|門市|劇場/.test(pickup) && !/電子/.test(pickup);

type Group = { email: string; buyer: string; seats: string[]; paper: boolean; e: boolean; tickets: number };

async function groups(db: Db) {
  const ev = await ev0(db);
  const cfg = await getNoticeCfg(db);
  const rows = await db.select().from(t.eraBuyer).where(eq(t.eraBuyer.eventId, ev.id)).orderBy(t.eraBuyer.id);
  // 我們開的：揪團已對到的年代訂單＋後台排除名單
  const joinOrders = new Set((await db.select({ o: t.joinReport.orderNo }).from(t.joinReport).where(and(eq(t.joinReport.eventId, ev.id), isNotNull(t.joinReport.orderNo)))).map((x) => orderBase(x.o!)));
  const ex = cfg.exclude.split(/[\n,，、]+/).map((x) => x.trim()).filter(Boolean);
  const exLow = new Set(ex.map((x) => x.toLowerCase()));
  const exOrder = new Set(ex.map((x) => orderBase(x.toUpperCase())));
  const why = (r: typeof rows[number]) => (joinOrders.has(r.orderNo) ? 'join' : (exLow.has(r.buyer.toLowerCase()) || exLow.has(r.email) || exOrder.has(r.orderNo)) ? 'list' : '');
  const exJoin = rows.filter((r) => why(r) === 'join').length;
  const exList = rows.filter((r) => why(r) === 'list').length;
  const keep = rows.filter((r) => !why(r));
  const noEmail = keep.filter((r) => !isValidEmail(r.email));
  const map = new Map<string, Group>();
  for (const r of keep.filter((x) => isValidEmail(x.email))) {
    const g = map.get(r.email) ?? { email: r.email, buyer: r.buyer, seats: [], paper: false, e: false, tickets: 0 };
    if (r.seat) g.seats.push(r.seat);
    if (isPaper(r.pickup)) g.paper = true; else g.e = true;
    g.tickets++;
    if (!g.buyer && r.buyer) g.buyer = r.buyer;
    map.set(r.email, g);
  }
  const sent = new Set((await db.select({ e: t.eraNoticeSent.email }).from(t.eraNoticeSent).where(eq(t.eraNoticeSent.eventId, ev.id))).map((x) => x.e));
  const all = [...map.values()];
  return { ev, cfg, total: rows.length, exJoin, exList, noEmail, toSend: all.filter((g) => !sent.has(g.email)), sentN: all.filter((g) => sent.has(g.email)).length };
}

/** 一封信的內容（純文字；HTML 在寄送時由 eraNoticeMail 轉，網址可點） */
export function noticeText(evName: string, cfg: NoticeCfg, g: Pick<Group, 'buyer' | 'seats' | 'paper' | 'e'>) {
  // 主旨自己有【…】就直接用（不再加場次名，避免【…】【…】）
  const head = cfg.subject.trim().startsWith('【') ? cfg.subject.trim() : `【${evName}】${cfg.subject}`;
  // 12-06：每個人自己的座位、票種提醒放最前面，接著才是內文
  const tips = [...(g.e && cfg.eTip.trim() ? [cfg.eTip.trim()] : []), ...(g.paper && cfg.paperTip.trim() ? [cfg.paperTip.trim()] : [])];
  const lines = [
    head,
    `${g.buyer || '貴賓'} 您好：`,
    ...(g.seats.length ? [`【您的座位】${g.seats.join('、')}`] : []),
    ...tips.map((x) => `【您的票】${x}`),
    ...cfg.body.split('\n').map((x) => x.trim()).filter(Boolean),
    ...(cfg.contact.trim() ? [`有問題請洽：${cfg.contact.trim()}`] : []),
  ];
  return lines.join('\n');
}

/** 預覽：要寄幾封、排除幾張、沒 Email 的名單、範例信 */
export async function noticePreview(db: Db) {
  const { ev, cfg, total, exJoin, exList, noEmail, toSend, sentN } = await groups(db);
  const mail2 = await getMail2(db);
  const [st] = await db.select({
    queued: sql<number>`(count(*) filter (where ${t.notification.status} = 'queued'))::int`,
    sent: sql<number>`(count(*) filter (where ${t.notification.status} = 'sent'))::int`,
    failed: sql<number>`(count(*) filter (where ${t.notification.status} = 'failed'))::int`,
    sim: sql<number>`(count(*) filter (where ${t.notification.status} = 'simulated'))::int`,
  }).from(t.notification).where(eq(t.notification.template, ERA_NOTICE));
  const failed = st.failed ? await db.select({ r: t.notification.recipient, e: t.notification.error }).from(t.notification).where(and(eq(t.notification.template, ERA_NOTICE), eq(t.notification.status, 'failed'))).limit(50) : [];
  return {
    cfg, mail2: mail2 ? { user: mail2.user, fromName: mail2.fromName } : null,
    total, exJoin, exList, sentBefore: sentN,
    noEmail: noEmail.map((r) => ({ buyer: r.buyer, phone: r.phone, seat: r.seat, ticketNo: r.ticketNo })),
    send: toSend.slice(0, 500).map((g) => ({ email: g.email, buyer: g.buyer, seats: g.seats, paper: g.paper, e: g.e })), sendN: toSend.length,
    sample: toSend[0] ? noticeText(ev.name, cfg, toSend[0]) : noticeText(ev.name, cfg, { buyer: '王小明', seats: ['3樓-14排-19號'], paper: false, e: true }),
    status: { ...st, failedList: failed.map((x) => ({ email: x.r, error: x.e ?? '' })) },
  };
}

/** 寄測試信給自己（不算寄過） */
export async function noticeTest(db: Db, actor: string) {
  const { ev, cfg, toSend } = await groups(db);
  if (!cfg.testEmail) throw new BookingError('INVALID', '請先填「測試信箱」並儲存');
  if (!(await getMail2(db))) throw new BookingError('INVALID', '請先設定第二寄件信箱');
  const sample = toSend[0] ?? { buyer: '王小明', seats: ['3樓-14排-19號'], paper: true, e: true };
  const text = noticeText(ev.name, cfg, { ...sample, paper: true, e: true }).replace(/^(【[^】]+】)/, '$1（測試）');
  const [n] = await db.insert(t.notification).values({ channel: 'email', template: ERA_NOTICE, recipient: cfg.testEmail, content: text }).returning({ id: t.notification.id });
  await db.insert(t.auditLog).values({ actor, action: 'era_notice_test', target: `notification:${n.id}`, detail: cfg.testEmail });
  return { to: cfg.testEmail };
}

/** 確定寄出：只寄預覽時列出、而且現在仍該寄的（沒寄過、沒被排除、Email 正確） */
export async function noticeSend(db: Db, actor: string, emails: string[]) {
  if (!(await getMail2(db))) throw new BookingError('INVALID', '請先設定第二寄件信箱');
  const { ev, cfg, toSend } = await groups(db);
  const want = new Set(emails.map((e) => e.trim().toLowerCase()));
  const list = toSend.filter((g) => want.has(g.email));
  let n = 0;
  for (const g of list) {
    const ins = await db.insert(t.eraNoticeSent).values({ eventId: ev.id, email: g.email }).onConflictDoNothing().returning({ id: t.eraNoticeSent.id });
    if (!ins.length) continue; // 同時有人按：已寄過就跳過
    const [nt] = await db.insert(t.notification).values({ channel: 'email', template: ERA_NOTICE, recipient: g.email, content: noticeText(ev.name, cfg, g) }).returning({ id: t.notification.id });
    await db.update(t.eraNoticeSent).set({ notifId: nt.id }).where(eq(t.eraNoticeSent.id, ins[0].id));
    n++;
  }
  await db.insert(t.auditLog).values({ actor, action: 'era_notice_send', target: ERA_NOTICE, detail: JSON.stringify({ count: n }) });
  return { sent: n };
}

/** 寄送時用：今天（24 小時內）第二信箱已寄幾封，到上限就先停、隔天再寄 */
export async function eraNoticeCapped(db: Db, now = new Date()) {
  const cfg = await getNoticeCfg(db);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.notification)
    .where(and(eq(t.notification.template, ERA_NOTICE), eq(t.notification.status, 'sent'), sql`${t.notification.sentAt} > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz`));
  return n >= cfg.cap;
}

export const _test = { isPaper };
