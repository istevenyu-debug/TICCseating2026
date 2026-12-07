/**
 * 演出前提醒信（12-02 使用者）：12/8 一早寄給所有有 Email 的人，**不附 QR**（找不到的由負責人重寄）。
 * - 收件人：已確認的訂單（付費、VIP、公益、網紅、現金…）的 Email，一筆一封；揪團負責人（已核准）的 Email（沒跟訂單重複的）。
 * - 內容：後台可改的說明（預設含演出時間地點、出示 QR、年代票要用年代 APP 出示）；訂單的信有按鈕 →「我找得到 QR／我找不到 QR，請幫我重寄」。
 * - 排定後，到時間由背景一次產生全部信件（template show_reminder）；到時間前可取消、可改時間與內容。
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';
import { receiptUrl } from './vipCard';
import { reminderMail } from './notify';

const KEY = 'reminder.show';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export type ReminderCfg = { at: string; text: string; scheduled: boolean; by?: string; firedAt?: string; count?: number };

async function ev0(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) throw new BookingError('NO_EVENT', '目前沒有場次');
  return ev;
}
const twDate = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, ...o });

/** 12-05 曾加的「找不到 QR」說明；12-07 使用者：提醒信完全不提這件事 */
export const NOQR_LINE = '若當天找不到 QR code，請告訴驗票人員購票人（群主）的姓名或手機，我們會先打電話向購票人確認後協助入場。';
/** 已存的內容裡關於「找不到 QR」的那一行（舊的按鈕說法、12-05 的說法）都拿掉 */
export const fixNoQr = (text: string) => text.split('\n').filter((x) => !/找不到我們寄給您的 QR code？/.test(x) && x.trim() !== NOQR_LINE && !/^若當天找不到 QR ?code/.test(x.trim())).join('\n');

export function defaultText(showAt: Date) {
  const when = twDate(showAt, { year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return [
    `演出時間：${when}`,
    '地點：台北國際會議中心 大會堂（台北市信義路五段 1 號）',
    '入場請出示入場 QR code（手機畫面或印出來的都可以），每個 QR code 只能入場一次。',
    '持「年代售票」票券的朋友：入場時請打開年代售票 APP 出示 QR code。',
  ].join('\n');
}

export async function getReminder(db: Db): Promise<ReminderCfg> {
  const ev = await ev0(db);
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, KEY));
  const dflt: ReminderCfg = { at: new Date(new Date(`${twDate(new Date(ev.showAt.getTime() - 86400_000), { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')}T07:00:00+08:00`).getTime()).toISOString(), text: defaultText(ev.showAt), scheduled: false };
  if (!r) return dflt;
  try { const v = { ...dflt, ...(JSON.parse(r.value) as Partial<ReminderCfg>) }; return { ...v, text: fixNoQr(v.text) }; } catch { return dflt; }
}
async function put(db: Db, v: ReminderCfg) {
  const value = JSON.stringify(v);
  await db.insert(t.appSetting).values({ key: KEY, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
}

/** 收件人：訂單一筆一封；揪團負責人（Email 沒在訂單裡的）一人一封。
 *  12-07 使用者：尊榮席的訂單不寄（同一人有感恩席的那筆照寄） */
export async function reminderRecipients(db: Db) {
  const ev = await ev0(db);
  const combos = await db.select({ id: t.combo.id, name: t.combo.name }).from(t.combo).where(eq(t.combo.eventId, ev.id));
  const honor = new Set(combos.filter((c) => /尊榮/.test(c.name)).map((c) => c.id));
  const all = await db.select({ id: t.orders.id, name: t.orders.buyerName, email: t.orders.buyerEmail, vip: t.orders.vip, comboId: t.orders.comboId }).from(t.orders).where(and(eq(t.orders.eventId, ev.id), eq(t.orders.status, 'paid')));
  const os = all.filter((o) => o.vip || !honor.has(o.comboId));
  const skipHonor = all.length - os.length;
  const orders = os.filter((o) => o.email && EMAIL.test(o.email.trim())).map((o) => ({ orderId: o.id, name: o.name ?? '', email: o.email!.trim().toLowerCase() }));
  const have = new Set(orders.map((o) => o.email));
  const regs = await db.select({ name: t.joinReg.headName, email: t.joinReg.email }).from(t.joinReg).where(and(eq(t.joinReg.eventId, ev.id), eq(t.joinReg.status, 'approved')));
  const heads: { orderId: null; name: string; email: string }[] = [];
  for (const r of regs) {
    const e = (r.email ?? '').trim().toLowerCase();
    if (!EMAIL.test(e) || have.has(e)) continue;
    have.add(e); heads.push({ orderId: null, name: r.name, email: e });
  }
  const noEmail = os.length - orders.length;
  return { orders, heads, noEmail, skipHonor };
}

function content(evName: string, name: string, text: string, url: string) {
  // 12-07 使用者：開頭「姓名 君」（姓名後空一格）
  return `【${evName}】${(name || '貴賓').trim()} 君\n${text.trim()}${url ? `\n回覆：${url}` : ''}`;
}

/** 後台：存設定（時間、內容）；scheduled＝排定／取消 */
export async function saveReminder(db: Db, actor: string, v: { at?: string; text?: string; scheduled?: boolean }) {
  const cur = await getReminder(db);
  if (cur.firedAt) throw new BookingError('INVALID', `提醒信已在 ${twDate(new Date(cur.firedAt), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 寄出，不能再改。`);
  const next: ReminderCfg = { ...cur };
  if (v.at !== undefined) {
    const d = new Date(v.at);
    if (Number.isNaN(+d)) throw new BookingError('INVALID', '寄出時間格式不對');
    next.at = d.toISOString();
  }
  if (v.text !== undefined) {
    const s = v.text.replace(/\r/g, '').trim();
    if (!s) throw new BookingError('INVALID', '提醒內容不能空白');
    if (s.length > 1500) throw new BookingError('INVALID', '提醒內容太長（最多 1500 字）');
    next.text = s;
  }
  if (v.scheduled !== undefined) next.scheduled = v.scheduled;
  next.by = actor;
  await put(db, next);
  await db.insert(t.auditLog).values({ actor, action: 'reminder_set', target: KEY, detail: JSON.stringify({ at: next.at, scheduled: next.scheduled }) });
  return next;
}

/** 實際會寄的那一封（第一位收件人）：後台預覽、試寄都用它，不另外特製 */
export async function reminderSample(db: Db) {
  const ev = await ev0(db);
  const cfg = await getReminder(db);
  const { orders, heads } = await reminderRecipients(db);
  const first = orders[0] ?? heads[0];
  const name = first?.name || '王小明';
  return { name, email: first?.email ?? '', content: content(ev.name, name, fixNoQr(cfg.text), '') };
}

/** 寄一封給自己看：內容和實際寄出的一模一樣（第一位收件人的那封） */
export async function testReminder(db: Db, actor: string, to: string, base: string) {
  void base;
  const e = to.trim().toLowerCase();
  if (!EMAIL.test(e)) throw new BookingError('INVALID', 'Email 格式不對');
  const smp = await reminderSample(db);
  await db.insert(t.notification).values({ channel: 'email', template: 'show_reminder', recipient: e, content: smp.content });
  await db.insert(t.auditLog).values({ actor, action: 'reminder_test', target: KEY, detail: JSON.stringify({ to: e }) });
  return { to: e };
}

/** 背景：排定且到時間 → 一次產生全部提醒信（只做一次） */
export async function tickReminder(db: Db, base: string, now = new Date()) {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, KEY));
  if (!r) return 0;
  const cfg = await getReminder(db);
  if (!cfg.scheduled || cfg.firedAt || new Date(cfg.at) > now) return 0;
  // 先佔住（避免兩個行程同時寄）
  const fired: ReminderCfg = { ...cfg, firedAt: now.toISOString() };
  const upd = await db.update(t.appSetting).set({ value: JSON.stringify(fired) }).where(and(eq(t.appSetting.key, KEY), eq(t.appSetting.value, r.value))).returning();
  if (!upd.length) return 0;
  const ev = await ev0(db);
  const { orders, heads } = await reminderRecipients(db);
  const rows: (typeof t.notification.$inferInsert)[] = [];
  // 12-05：不再附「找不到 QR」按鈕；訂單與揪團負責人都用同一段文字
  for (const o of orders) rows.push({ orderId: o.orderId, channel: 'email', template: 'show_reminder', recipient: o.email, content: content(ev.name, o.name, fixNoQr(cfg.text), '') });
  for (const h of heads) rows.push({ channel: 'email', template: 'show_reminder', recipient: h.email, content: content(ev.name, h.name, fixNoQr(cfg.text), '') });
  for (let i = 0; i < rows.length; i += 200) await db.insert(t.notification).values(rows.slice(i, i + 200));
  await put(db, { ...fired, count: rows.length });
  await db.insert(t.auditLog).values({ actor: '系統', action: 'reminder_fire', target: KEY, detail: JSON.stringify({ count: rows.length }) });
  return rows.length;
}

/** 後台看：設定、收件人數、寄送結果 */
export async function reminderView(db: Db) {
  const cfg = await getReminder(db);
  const { orders, heads, noEmail, skipHonor } = await reminderRecipients(db);
  const sample = await reminderSample(db);
  const sent = cfg.firedAt ? await db.select({ status: t.notification.status }).from(t.notification).where(eq(t.notification.template, 'show_reminder')) : [];
  const lostN = orders.length ? (await db.select({ key: t.appSetting.key }).from(t.appSetting).where(inArray(t.appSetting.key, orders.map((o) => `vcl.${o.orderId}`)))).length : 0;
  return {
    ...cfg, orders: orders.length, heads: heads.length, noEmail, lost: lostN, skipHonor,
    sample: { name: sample.name, html: reminderMail(sample.content).html },
    result: cfg.firedAt ? { sent: sent.filter((x) => x.status === 'sent').length, queued: sent.filter((x) => x.status === 'queued').length, failed: sent.filter((x) => x.status === 'failed').length } : null,
  };
}
