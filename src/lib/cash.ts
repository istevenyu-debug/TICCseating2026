/**
 * 現金購票（12-01 使用者）：後台直接在座位圖上劃位、收現金。
 * - 範圍：2 樓第 1–12 排（不含 VIP 排）、三樓兩側（左2、右2）的空位；器材位、揪團贈席、年代售出不能劃。
 * - 金額自己填；要註明誰收的錢（收款人）。
 * - 電子發票可選：不開／Email（綠界會員載具）／手機條碼／公司統編。照「電子發票設定」即開或待會計開。
 * - QR 寄給操作的人（後台填的 Email），不寄給買方。12-15 使用者：QR 一律不寄；4F／5F 也能劃（年代已賣出的不能劃）；類別加公益。
 * 記帳：一般訂單（不是招待，status paid，金額照填），另建一張「訂單」（preorder，source=cash）給發票與會計對帳用。
 */
import { ensureUpper, eraTakenIds } from './upperFloors';
import { randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
const SNAP_SAVED = 'bundle.saved'; // 同 admin.ts（不 import，避免循環）
import { BookingError, freeSeatsOf, type ViewSeatStatus } from './booking';
import { seatLabel } from './layout';
import { isGearUsage } from './gear';
import { takeSeats } from './vip';
import { invProblem, type InvType } from './invoiceRules';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CASH_COMBO = '現金購票';
const ROWS = 12;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function ev0(db: Db | Tx) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) throw new BookingError('NO_EVENT', '目前沒有場次');
  return ev;
}
async function cashCombo(tx: Tx, eventId: number) {
  const [c] = await tx.select().from(t.combo).where(and(eq(t.combo.eventId, eventId), eq(t.combo.isSingle, true), eq(t.combo.name, CASH_COMBO))).limit(1);
  if (c) return c.id;
  const [n] = await tx.insert(t.combo).values({ eventId, name: CASH_COMBO, isSingle: true, active: false, hidden: true, sort: 98 }).returning();
  return n.id;
}

type Row = { id: string; floor: string; block: string; rowNo: number | null; seatType: string; status: string; orderId: number | null; usage: string; usageName: string };
/** 可以賣的範圍（不管有沒有人） */
const inRange = (s: Row) => s.floor === '2M' ? s.seatType !== 'vip' && s.rowNo != null && s.rowNo >= 1 && s.rowNo <= ROWS
  : s.floor === '3F' ? ['L2', 'R2'].includes(s.block) : s.floor === '4F' || s.floor === '5F'; // 12-15：4F／5F 現金補劃
/** 現在可以劃（4F／5F：年代售出名單上的不能劃） */
const canTake = (s: Row, era: Set<string> = new Set()) => s.status === 'free' && inRange(s) && !isGearUsage({ code: s.usage, name: s.usageName }) && !['join-gift', 'era-sold'].includes(s.usage)
  && !((s.floor === '4F' || s.floor === '5F') && era.has(s.id));

async function rowsOf(db: Db | Tx, eventId: number) {
  return db.select({
    id: t.venueSeat.id, x: t.venueSeat.x, y: t.venueSeat.y, rowNo: t.venueSeat.rowNo, code: t.venueSeat.code, seatNo: t.venueSeat.seatNo, seatType: t.venueSeat.seatType,
    floor: t.venueSeat.floor, block: t.venueSeat.block, zoneId: t.eventSeat.zoneId, status: t.eventSeat.status, orderId: t.eventSeat.orderId, usage: t.seatUsage.code, usageName: t.seatUsage.name,
  }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId)).innerJoin(t.seatUsage, eq(t.seatUsage.id, t.eventSeat.usageId))
    .where(and(eq(t.eventSeat.eventId, eventId), inArray(t.venueSeat.floor, ['2M', '3F', '4F', '5F'])));
}

/** 座位圖（2 樓 1–12 排、三樓兩側）：可以劃的有票種顏色，已有人的灰色，其他不上色 */
export async function cashSeatMap(db: Db) {
  const ev = await ev0(db);
  await ensureUpper(db);
  const era = await eraTakenIds(db, ev.id);
  const take = (s: Row) => canTake(s, era);
  const rows = await rowsOf(db, ev.id);
  const zones = await db.select().from(t.priceZone).where(eq(t.priceZone.eventId, ev.id));
  return {
    free: rows.filter(take).length,
    zones: zones.map((z) => ({ id: z.id, name: z.name, color: z.color, gift: z.price === 0 })),
    seats: rows.map((s) => ({
      id: s.id, x: s.x, y: s.y, no: s.seatNo, type: s.seatType, code: s.code, label: seatLabel(s), bundle: null as string | null, floor: s.floor,
      zoneId: take(s) ? s.zoneId : inRange(s) && s.status !== 'free' ? s.zoneId : -1,
      status: (take(s) ? 'free' : s.status !== 'free' || era.has(s.id) ? 'sold' : 'blocked') as ViewSeatStatus,
    })),
  };
}

export type CashInput = {
  seatIds: string[]; name: string; phone?: string; email?: string; amount: number; receiver: string; memo?: string;
  inv: { type: 'none' | InvType; code?: string; title?: string; email?: string; later?: boolean };
  /** 12-15 使用者：QR 一律不寄；保留欄位相容舊畫面 */
  mailTo?: string;
  /** 類別（12-08）：''＝一般買方、網紅、記者（銷售總表分類用；存在 orders.vipCat，vip 仍是 false） */
  cat?: string;
};
export const CASH_CATS = ['網紅', '記者', '公益'] as const; // 12-15：加公益（4F 公益 3 席）
const cashCat = (c: string | undefined) => { const x = (c ?? '').trim(); if (x && !(CASH_CATS as readonly string[]).includes(x)) throw new BookingError('INVALID', '類別只能是一般、網紅、記者、公益'); return x; };

/** 現金購票：劃位、記收款、（可選）開發票、QR 寄給操作的人 */
export async function cashSale(db: Db, actor: string, v: CashInput) {
  const ev = await ev0(db);
  const name = v.name.trim().slice(0, 60);
  const receiver = v.receiver.trim().slice(0, 40);
  const mailTo = (v.mailTo ?? '').trim().toLowerCase();
  const buyerEmail = (v.email ?? '').trim().toLowerCase();
  const ids = [...new Set(v.seatIds)];
  if (!ids.length) throw new BookingError('INVALID', '請在座位圖上選座位');
  if (!name) throw new BookingError('INVALID', '請填買方姓名');
  if (!Number.isInteger(v.amount) || v.amount < 0 || v.amount > 10_000_000) throw new BookingError('INVALID', '請填收到的金額（整數）');
  if (!receiver) throw new BookingError('INVALID', '請填收款人（誰收的現金）');
  if (buyerEmail && !EMAIL.test(buyerEmail)) throw new BookingError('INVALID', '買方 Email 格式不對');
  const cat = cashCat(v.cat);
  const invType = v.inv.type;
  const invCode = (v.inv.code ?? '').trim().toUpperCase();
  const invTitle = (v.inv.title ?? '').trim().slice(0, 60);
  const invEmail = ((v.inv.email ?? '').trim().toLowerCase()) || buyerEmail;
  if (invType !== 'none') {
    if (v.amount <= 0) throw new BookingError('INVALID', '金額 0 元不能開發票');
    const bad = invProblem(invType, invCode, invTitle);
    if (bad) throw new BookingError('INVALID', bad);
    if (invType === 'member' && !EMAIL.test(invEmail)) throw new BookingError('INVALID', '發票存 Email 載具：請填買方 Email');
  }
  await ensureUpper(db);
  const era = await eraTakenIds(db, ev.id);
  const rows = await rowsOf(db, ev.id);
  const pick = ids.map((id) => rows.find((r) => r.id === id));
  if (pick.some((s) => !s || !inRange(s))) throw new BookingError('INVALID', `只能劃 2 樓第 1–${ROWS} 排、三樓兩側、4F、5F 的座位`);
  const bad = pick.filter((s) => !canTake(s!, era));
  if (bad.length) throw new BookingError('SEAT_TAKEN', `${bad.map((s) => seatLabel(s!)).join('、')} 不能劃（已有人或不開放），請重新選`, bad.map((s) => s!.id));

  const r = await db.transaction(async (tx) => {
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
      const c = Array.from({ length: 10 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
      const [ex] = await tx.select({ id: t.inviteLink.id }).from(t.inviteLink).where(eq(t.inviteLink.code, c));
      if (!ex) code = c;
    }
    const expiresAt = new Date(`${ev.showAt.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })}T23:59:59+08:00`);
    const note = `現金購票 NT$${v.amount.toLocaleString('en-US')}・收款人 ${receiver}${v.memo?.trim() ? `・${v.memo.trim()}` : ''}`.slice(0, 300);
    const [lk] = await tx.insert(t.inviteLink).values({ eventId: ev.id, code, kind: 'cash', name, phone: v.phone ?? '', quota: ids.length, expiresAt, note, floor: pick[0]!.floor }).returning();
    const [o0] = await tx.insert(t.orders).values({
      eventId: ev.id, linkId: lk.id, comboId: await cashCombo(tx, ev.id), sets: 1, status: 'paid', amount: v.amount, vip: false, vipCat: cat, notifyMode: 'none',
      buyerName: name, buyerPhone: v.phone || null, buyerEmail: buyerEmail || null, submittedAt: new Date(), seenAt: new Date(),
    }).returning();
    const orderNo = `C${ev.id}-${String(o0.id).padStart(5, '0')}`;
    await tx.update(t.orders).set({ orderNo }).where(eq(t.orders.id, o0.id));
    // 12-08：劃位會拆掉 2 樓連座分組（雙人、四人套票…），先記下來，刪除這筆時放回去
    const bks = (await tx.select({ b: t.eventSeat.bundle }).from(t.eventSeat).where(and(eq(t.eventSeat.eventId, ev.id), inArray(t.eventSeat.seatId, ids)))).map((x) => x.b).filter((b): b is string => !!b);
    if (bks.length) {
      const mem = await tx.select({ id: t.eventSeat.seatId, b: t.eventSeat.bundle }).from(t.eventSeat).where(and(eq(t.eventSeat.eventId, ev.id), inArray(t.eventSeat.bundle, [...new Set(bks)])));
      const value = JSON.stringify(Object.fromEntries(mem.map((m) => [m.id, m.b])));
      await tx.insert(t.appSetting).values({ key: `cashb.${o0.id}`, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
    }
    const { ids: got } = await takeSeats(tx, ev.id, ids, o0.id);
    const each = Math.floor(v.amount / got.length);
    await tx.insert(t.orderSeat).values(got.map((seatId, i) => ({ orderId: o0.id, seatId, unitPrice: each + (i === 0 ? v.amount - each * got.length : 0), holderName: (i === 0 ? name : `${name}${String(i + 1).padStart(2, '0')}`).slice(0, 60), holderId4: '' })));
    const now = new Date();
    const inv = invType === 'none' ? { invType: 'member', invCode: '', invTitle: '' } : { invType, invCode: invType === 'member' ? '' : invCode, invTitle: invType === 'company' ? invTitle : '' };
    const [po] = await tx.insert(t.preorder).values({
      eventId: ev.id, no: orderNo, items: [{ kind: 'zone', id: 0, name: `門票 ${got.length} 張`, price: v.amount, qty: 1 }], amount: v.amount,
      name, phone: v.phone ?? '', email: invType === 'none' ? buyerEmail : invEmail, paidAmount: v.amount, last5: '', status: 'confirmed', linkId: lk.id, source: 'cash',
      confirmedAt: now, confirmedBy: actor, seenAt: now, paidOkAt: now, paidOkBy: `現金・${receiver}`, note, ...inv,
    }).returning();
    const seats = got.map((id) => seatLabel(rows.find((x) => x.id === id)!)).join('、');
    // 12-15 使用者：QR 一律不寄（要給 QR 用「查 QR」或「重寄 QR」）
    await tx.insert(t.auditLog).values({ actor, action: 'cash_sale', target: `order:${o0.id}`, detail: JSON.stringify({ orderNo, name, seats: got, amount: v.amount, receiver, memo: v.memo ?? '', inv: invType, mailTo }) });
    return { orderId: o0.id, orderNo, preorderId: po.id, seats, n: got.length };
  });
  let invoice: { status: string; invoiceNo?: string; error?: string | null } | null = null;
  if (invType !== 'none') {
    const { createForPreorder } = await import('./einvoice');
    const x = await createForPreorder(db, r.preorderId, actor, undefined, !!v.inv.later).catch((e) => ({ status: 'failed', error: String((e as Error).message ?? e) }));
    invoice = x ? { status: x.status, invoiceNo: 'invoiceNo' in x ? x.invoiceNo : undefined, error: 'error' in x ? x.error : null } : { status: 'off' };
  }
  return { ...r, to: mailTo, invoice };
}

/** 現金購票清單（後台看）：誰買、座位、金額、收款人、發票 */
export async function listCash(db: Db) {
  const ev = await ev0(db);
  const pos = await db.select().from(t.preorder).where(and(eq(t.preorder.eventId, ev.id), eq(t.preorder.source, 'cash')));
  if (!pos.length) return [];
  const os = await db.select().from(t.orders).where(inArray(t.orders.linkId, pos.map((p) => p.linkId!).filter(Boolean)));
  const invs = await db.select().from(t.invoice).where(inArray(t.invoice.preorderId, pos.map((p) => p.id)));
  const seats = os.length ? await db.select({ orderId: t.orderSeat.orderId, id: t.venueSeat.id, floor: t.venueSeat.floor, rowNo: t.venueSeat.rowNo, seatNo: t.venueSeat.seatNo, seatType: t.venueSeat.seatType, code: t.venueSeat.code })
    .from(t.orderSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.orderSeat.seatId)).where(inArray(t.orderSeat.orderId, os.map((o) => o.id))) : [];
  return pos.sort((a, b) => b.id - a.id).map((p) => {
    const o = os.find((x) => x.linkId === p.linkId);
    const mine = invs.filter((x) => x.preorderId === p.id);
    const inv = mine.filter((x) => x.status !== 'void').at(-1);
    return {
      orderId: o?.id ?? 0, no: p.no, name: p.name, amount: p.amount, receiver: (p.paidOkBy ?? '').replace(/^現金・/, ''), by: p.confirmedBy ?? '', at: p.createdAt.toISOString(), note: p.note,
      status: o?.status ?? 'cancelled', cat: o?.vipCat ?? '', seats: seats.filter((s) => s.orderId === o?.id).map((s) => seatLabel(s)),
      invoice: !mine.length ? '沒有發票' : inv ? (inv.status === 'issued' ? inv.invoiceNo : inv.status === 'pending' ? '待開' : '開立失敗') : '已作廢',
    };
  });
}

/** 現金購票重寄 QR（12-06）：寄到填的 Email（可以是買方或自己），2 樓、三樓都可；不改訂單資料 */
export async function cashResend(db: Db, actor: string, orderId: number, to: string) {
  const ev = await ev0(db);
  const mail = to.trim().toLowerCase();
  if (!EMAIL.test(mail)) throw new BookingError('INVALID', 'Email 格式不對');
  const [o] = await db.select().from(t.orders).where(and(eq(t.orders.id, orderId), eq(t.orders.eventId, ev.id)));
  const [po] = o ? await db.select().from(t.preorder).where(and(eq(t.preorder.linkId, o.linkId), eq(t.preorder.source, 'cash'))) : [];
  if (!o || !po) throw new BookingError('NOT_FOUND', '找不到這筆現金購票');
  if (o.status !== 'paid') throw new BookingError('INVALID', '這筆已取消，不能寄 QR');
  const seats = (await db.select({ floor: t.venueSeat.floor, rowNo: t.venueSeat.rowNo, seatNo: t.venueSeat.seatNo, seatType: t.venueSeat.seatType, code: t.venueSeat.code })
    .from(t.orderSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.orderSeat.seatId)).where(eq(t.orderSeat.orderId, o.id))).map((s) => seatLabel(s)).join('、');
  await db.insert(t.notification).values({
    orderId: o.id, linkId: o.linkId, channel: 'email', template: 'order_confirmed', recipient: mail,
    content: `【${ev.name}】${o.buyerName ?? ''} 您好，這是您的入場 QR code（${o.orderNo}）。座位：${seats}。入場時出示 QR code 即可，每個 QR code 只能入場一次。`,
  });
  await db.insert(t.auditLog).values({ actor, action: 'cash_resend', target: `order:${o.id}`, detail: JSON.stringify({ orderNo: o.orderNo, to: mail }) });
  return { to: mail, orderNo: o.orderNo };
}

/** 現金購票刪除（12-07）：取消訂單、座位放回可售、QR 失效；已開立的發票要先作廢 */
export async function cashCancel(db: Db, actor: string, orderId: number, reason: string) {
  const why = reason.trim();
  if (why.length < 2) throw new BookingError('INVALID', '請填刪除原因');
  const ev = await ev0(db);
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(t.orders).where(and(eq(t.orders.id, orderId), eq(t.orders.eventId, ev.id))).for('update');
    const [po] = o ? await tx.select().from(t.preorder).where(and(eq(t.preorder.linkId, o.linkId), eq(t.preorder.source, 'cash'))) : [];
    if (!o || !po) throw new BookingError('NOT_FOUND', '找不到這筆現金購票');
    if (o.status !== 'paid') throw new BookingError('INVALID', '這筆已經刪除了');
    const issued = await tx.select({ no: t.invoice.invoiceNo }).from(t.invoice).where(and(eq(t.invoice.preorderId, po.id), eq(t.invoice.status, 'issued')));
    if (issued.length) throw new BookingError('INVALID', `這筆已開立發票（${issued.map((x) => x.no).join('、')}），請先到「十、電子發票」作廢，再刪除。`);
    await tx.update(t.invoice).set({ status: 'void' }).where(and(eq(t.invoice.preorderId, po.id), inArray(t.invoice.status, ['pending', 'failed'])));
    const seats = await tx.select({ seatId: t.orderSeat.seatId }).from(t.orderSeat).where(eq(t.orderSeat.orderId, o.id));
    await tx.update(t.orders).set({ status: 'cancelled', closedReason: 'admin_cancel', holdUntil: null }).where(eq(t.orders.id, o.id));
    await freeSeatsOf(tx, [o.id]);
    const regrouped = await restoreBundles(tx, ev.id, o.id, seats.map((x) => x.seatId));
    await tx.delete(t.notification).where(and(eq(t.notification.orderId, o.id), eq(t.notification.status, 'queued')));
    await tx.update(t.inviteLink).set({ status: 'disabled' }).where(eq(t.inviteLink.id, o.linkId));
    const stamp = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    await tx.update(t.preorder).set({ status: 'cancelled', note: `${po.note ? `${po.note}\n` : ''}${stamp} ${actor} 刪除：${why}`.slice(-1000) }).where(eq(t.preorder.id, po.id));
    await tx.insert(t.auditLog).values({ actor, action: 'cash_cancel', target: `order:${o.id}`, detail: JSON.stringify({ orderNo: o.orderNo, reason: why, seats: seats.map((s) => s.seatId), amount: o.amount }) });
    return { orderNo: o.orderNo, freed: seats.length, regrouped };
  });
}

/** 現金購票改類別（12-08）：一般／網紅／記者 */
export async function cashSetCat(db: Db, actor: string, orderId: number, cat: string) {
  const ev = await ev0(db);
  const c = cashCat(cat);
  const [o] = await db.select().from(t.orders).where(and(eq(t.orders.id, orderId), eq(t.orders.eventId, ev.id)));
  const [po] = o ? await db.select().from(t.preorder).where(and(eq(t.preorder.linkId, o.linkId), eq(t.preorder.source, 'cash'))) : [];
  if (!o || !po || o.vip) throw new BookingError('NOT_FOUND', '找不到這筆現金購票');
  await db.update(t.orders).set({ vipCat: c }).where(eq(t.orders.id, o.id));
  await db.insert(t.auditLog).values({ actor, action: 'cash_cat', target: `order:${o.id}`, detail: JSON.stringify({ orderNo: o.orderNo, from: o.vipCat, to: c }) });
  return { orderNo: o.orderNo, cat: c };
}

/**
 * 放回連座分組（12-08）：現金購票劃位時拆掉的 2 樓分組，刪除後照原樣放回。
 * 先用劃位時記下的（cashb.<orderId>）；舊的（12-08 前）沒記，就用「儲存目前分組」的存檔。
 * 一組的座位全部都空著、而且還沒被重新分組，才放回；有人已經劃走的組不動。
 */
async function restoreBundles(tx: Tx, eventId: number, orderId: number, freed: string[]) {
  const [own] = await tx.select().from(t.appSetting).where(eq(t.appSetting.key, `cashb.${orderId}`));
  let map: Record<string, string> = {};
  try { map = own ? JSON.parse(own.value) : {}; } catch { map = {}; }
  if (!own) {
    const [snap] = await tx.select().from(t.appSetting).where(eq(t.appSetting.key, SNAP_SAVED));
    let all: Record<string, string> = {};
    try { all = snap ? (JSON.parse(snap.value).map ?? {}) : {}; } catch { all = {}; }
    const keys = new Set(freed.map((id) => all[id]).filter(Boolean));
    map = Object.fromEntries(Object.entries(all).filter(([, b]) => keys.has(b)));
  }
  const groups = new Map<string, string[]>();
  for (const [id, b] of Object.entries(map)) groups.set(b, [...(groups.get(b) ?? []), id]);
  let n = 0;
  for (const [b, ids] of groups) {
    if (ids.length < 2) continue;
    const es = await tx.select().from(t.eventSeat).where(and(eq(t.eventSeat.eventId, eventId), inArray(t.eventSeat.seatId, ids)));
    if (es.length !== ids.length || es.some((x) => x.status !== 'free' || (x.bundle && x.bundle !== b))) continue;
    if (es.every((x) => x.bundle === b)) continue; // 已經放回了
    await tx.update(t.eventSeat).set({ bundle: b }).where(and(eq(t.eventSeat.eventId, eventId), inArray(t.eventSeat.seatId, ids)));
    n++;
  }
  if (own) await tx.delete(t.appSetting).where(eq(t.appSetting.key, `cashb.${orderId}`));
  return n;
}

/** 補救（12-08）：12-08 前刪除的現金購票，座位雖然放回可售，但連座分組沒放回；照存檔補回 */
export async function cashRegroupDeleted(db: Db, actor: string) {
  const ev = await ev0(db);
  const logs = await db.select().from(t.auditLog).where(eq(t.auditLog.action, 'cash_cancel'));
  return db.transaction(async (tx) => {
    let groups = 0;
    for (const l of logs) {
      let d: { seats?: string[] } = {};
      try { d = JSON.parse(l.detail ?? '{}'); } catch { continue; }
      const oid = Number((l.target ?? '').replace('order:', ''));
      if (!d.seats?.length || !oid) continue;
      groups += await restoreBundles(tx, ev.id, oid, d.seats);
    }
    await tx.insert(t.auditLog).values({ actor, action: 'cash_regroup', target: `event:${ev.id}`, detail: JSON.stringify({ groups }) });
    return { groups };
  });
}

/**
 * 12-18 使用者：現金購票當時選「不開」的，事後補開發票。
 * 改這筆的發票資料，建立待開發票（放在「十、電子發票」待開清單，核對後再按開立）。
 */
export async function cashInvoiceLater(db: Db, actor: string, orderId: number, v: { type: string; code?: string; title?: string; email?: string }) {
  const [o] = await db.select().from(t.orders).where(eq(t.orders.id, orderId));
  const [po] = o ? await db.select().from(t.preorder).where(and(eq(t.preorder.linkId, o.linkId), eq(t.preorder.source, 'cash'))) : [];
  if (!o || !po) throw new BookingError('NOT_FOUND', '找不到這筆現金購票');
  if (o.status !== 'paid') throw new BookingError('INVALID', '這筆已刪除，不能開發票');
  const live = (await db.select({ status: t.invoice.status }).from(t.invoice).where(eq(t.invoice.preorderId, po.id))).filter((x) => x.status !== 'void');
  if (live.length) throw new BookingError('INVALID', '這筆已經有發票（已開或待開），請到「十、電子發票」處理');
  if (po.amount <= 0) throw new BookingError('INVALID', '金額 0 元不能開發票');
  const invType = v.type;
  if (invType === 'none') throw new BookingError('INVALID', '請選發票種類');
  const invCode = (v.code ?? '').trim().toUpperCase();
  const invTitle = (v.title ?? '').trim().slice(0, 60);
  const invEmail = (v.email ?? '').trim().toLowerCase() || (po.email ?? '');
  const bad = invProblem(invType as never, invCode, invTitle);
  if (bad) throw new BookingError('INVALID', bad);
  if (invType === 'member' && !EMAIL.test(invEmail)) throw new BookingError('INVALID', '發票存 Email 載具：請填 Email');
  await db.update(t.preorder).set({ invType, invCode: invType === 'member' ? '' : invCode, invTitle: invType === 'company' ? invTitle : '', email: invEmail || po.email }).where(eq(t.preorder.id, po.id));
  await db.insert(t.auditLog).values({ actor, action: 'cash_invoice_later', target: `order:${o.id}`, detail: JSON.stringify({ orderNo: o.orderNo, invType, invCode, invTitle, email: invEmail }) });
  const { createForPreorder } = await import('./einvoice');
  const x = await createForPreorder(db, po.id, actor, undefined, true);
  return { orderNo: o.orderNo, status: x?.status ?? 'off' };
}
