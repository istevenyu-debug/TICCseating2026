/**
 * 全場銷售總覽：2M（本系統，即時）＋年代售出明細（2–5 樓，依最後上傳的名單）。
 * 年代各樓層的總席數由後台自己填（sales.caps），填了才算「尚可售」。
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';
import { eraSales, isSideEra, sideSeatIds } from './joinQueue';
import { loadCombos } from './booking';
import { stock2MDetail } from './cardLink';
import { blankName } from './vipCard';
import { isGearUsage } from './gear';
import { expectedTotals } from './checkinBoard';
import { giftCheckRows } from './joinGift';
import { eraFloorOf } from './eraQr';
import { seatLabel } from './layout';

const CAPS_KEY = 'sales.caps';
/** TICC 大會堂座位示意圖（109/11/13）各區總席數；後台可改（sales.caps 同名鍵優先） */
export const HALL_CAPS: Record<string, number> = { '3F': 510, '4F': 748, '5F': 686, '包廂': 480 };
/** 年代明細的樓層／排 → 全場分區：B 開頭的排或寫「包廂」＝包廂；6 樓只有包廂；其餘照樓層數字 */
export function hallKey(floor: string, row: string) {
  const f = (floor || '').trim(), r = (row || '').trim();
  if (/包廂/.test(f) || /^B\d/i.test(r)) return '包廂';
  const m = f.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).match(/\d+/) ?? (/三/.test(f) ? ['3'] : /四/.test(f) ? ['4'] : /五/.test(f) ? ['5'] : /六/.test(f) ? ['6'] : null);
  if (!m) return f || '（未標樓層）';
  const n = Number(m[0]);
  if (n === 6) return '包廂';
  return n === 2 ? '2M' : `${n}F`;
}
/** 台北日期 M/D */
const md = (d: Date) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p; // YYYY-MM-DD
};
/** 樓層排序：2M、2樓、3樓…；看不出數字的放最後 */
const floorKey = (f: string) => { const m = f.match(/\d+/); return m ? Number(m[0]) + (/M/i.test(f) ? 0.5 : 0) : 99; };

export async function getCaps(db: Db): Promise<Record<string, number>> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, CAPS_KEY));
  try { const v = JSON.parse(r?.value ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

export async function setCaps(db: Db, actor: string, raw: unknown) {
  const p = z.record(z.string().max(40), z.number().int().min(0).max(10000)).safeParse(raw);
  if (!p.success) throw new BookingError('INVALID', '總席數格式不正確');
  const caps = Object.fromEntries(Object.entries(p.data).filter(([k, v]) => k.trim() && v > 0).map(([k, v]) => [k.trim(), v]));
  const value = JSON.stringify(caps);
  await db.insert(t.appSetting).values({ key: CAPS_KEY, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
  await db.insert(t.auditLog).values({ actor, action: 'sales_caps', target: 'app_setting', detail: value });
  return caps;
}

/* ---------- 銷售總覽不列入的方案 ---------- */
const HIDE_KEY = 'sales.hidePlans';
export async function getHiddenPlans(db: Db): Promise<number[]> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, HIDE_KEY));
  try { const v = JSON.parse(r?.value ?? '[]'); return Array.isArray(v) ? v.filter((x) => Number.isInteger(x)) : []; } catch { return []; }
}
/** 方案列不列入銷售總覽（只影響這張表的方案列，不影響訂單、座位、發票） */
export async function setPlanHidden(db: Db, actor: string, comboId: number, hidden: boolean) {
  const cur = await getHiddenPlans(db);
  const next = hidden ? [...new Set([...cur, comboId])] : cur.filter((x) => x !== comboId);
  const value = JSON.stringify(next);
  await db.insert(t.appSetting).values({ key: HIDE_KEY, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
  await db.insert(t.auditLog).values({ actor, action: 'sales_hide_plan', target: `combo:${comboId}`, detail: JSON.stringify({ hidden }) });
  return { hidden: next };
}

/* ---------- 年代座位圖（4F／5F 截圖計數） ---------- */
const MAP_KEY = 'sales.seatmap';
const MAP_FLOORS = ['4F', '5F'] as const;
export type SeatmapEntry = { at: string; statAt: string; by: string; floors: { key: string; total: number; sold: number }[]; thumb?: string };

export async function getSeatmaps(db: Db): Promise<SeatmapEntry[]> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, MAP_KEY));
  try { const v = JSON.parse(r?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
async function putSeatmaps(db: Db, list: SeatmapEntry[]) {
  const value = JSON.stringify(list);
  await db.insert(t.appSetting).values({ key: MAP_KEY, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
}

/** 存一次座位圖計數（瀏覽器算好送來）。總席數要等於目前的 4F／5F 總席數才收；留最近 30 筆，縮圖只留最近 5 筆 */
export async function addSeatmap(db: Db, actor: string, raw: unknown, now = new Date()) {
  const p = z.object({
    statAt: z.string().max(40),
    floors: z.array(z.object({ key: z.enum(MAP_FLOORS), total: z.number().int().min(1).max(5000), sold: z.number().int().min(0).max(5000) })).length(2),
    thumb: z.string().max(200_000).regex(/^data:image\/(jpeg|png|webp);base64,/).optional(),
  }).safeParse(raw);
  if (!p.success) throw new BookingError('INVALID', '座位圖資料不正確，請重新上傳');
  const statAt = new Date(p.data.statAt);
  if (Number.isNaN(statAt.getTime())) throw new BookingError('INVALID', '統計時間不正確');
  if (statAt.getTime() > now.getTime() + 10 * 60_000) throw new BookingError('INVALID', '統計時間不能在未來');
  const caps = await getCaps(db);
  for (const f of p.data.floors) {
    const cap = caps[f.key] ?? HALL_CAPS[f.key];
    if (f.total !== cap) throw new BookingError('INVALID', `${f.key} 座位數 ${f.total} 跟總席數 ${cap} 對不上，沒有存。`);
    if (f.sold > f.total) throw new BookingError('INVALID', `${f.key} 已售大於總席數，沒有存。`);
  }
  const entry: SeatmapEntry = { at: now.toISOString(), statAt: statAt.toISOString(), by: actor, floors: p.data.floors, thumb: p.data.thumb };
  const list = [entry, ...(await getSeatmaps(db))].slice(0, 30).map((x, i) => (i < 5 ? x : { ...x, thumb: undefined }));
  await putSeatmaps(db, list);
  await db.insert(t.auditLog).values({ actor, action: 'sales_seatmap', target: MAP_KEY, detail: JSON.stringify({ statAt: entry.statAt, floors: entry.floors }) });
  return { ok: true };
}

/** 刪掉最近一次（上傳錯圖時） */
export async function undoSeatmap(db: Db, actor: string) {
  const [first, ...rest] = await getSeatmaps(db);
  if (!first) throw new BookingError('INVALID', '還沒有上傳過座位圖');
  await putSeatmaps(db, rest);
  await db.insert(t.auditLog).values({ actor, action: 'sales_seatmap_undo', target: MAP_KEY, detail: JSON.stringify({ statAt: first.statAt, floors: first.floors }) });
  return { ok: true };
}

/**
 * 2M、3F 兩側「已售」怎麼算（使用者 2026-11-29）：
 * - 座位用途是器材（攝影／器材／設備、不開放）→ 算已售（小字註明）。
 * - 一般買方賣出的票（持票人同名加 01、02…）算已售（11/29 10:42）。
 * - 12-06 使用者改：劃了位就算已售（VIP、公益、網紅、3F 贈席沒填名也算），也都要入場驗票；
 *   'noname' 只是提醒還沒填名（算已售）。保留席空著（沒劃位）是未售。
 * 姓名：有訂單看訂單座位的持票人；3F 揪團贈席看入座者（預設負責人）。
 */
export type SeatClass = 'sold' | 'pending' | 'gear' | 'noname' | 'unsold';
export async function classifySeats(db: Db, eventId: number, floor: '2M' | '3F' | '4F' | '5F') {
  const rows = await db.select({
    id: t.eventSeat.seatId, status: t.eventSeat.status, orderId: t.eventSeat.orderId, seatType: t.venueSeat.seatType, block: t.venueSeat.block,
    code: t.seatUsage.code, uname: t.seatUsage.name, holder: t.orderSeat.holderName, vip: t.orders.vip,
  }).from(t.eventSeat)
    .innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
    .innerJoin(t.seatUsage, eq(t.seatUsage.id, t.eventSeat.usageId))
    .leftJoin(t.orderSeat, and(eq(t.orderSeat.orderId, t.eventSeat.orderId), eq(t.orderSeat.seatId, t.eventSeat.seatId)))
    .leftJoin(t.orders, eq(t.orders.id, t.eventSeat.orderId))
    .where(and(eq(t.eventSeat.eventId, eventId), eq(t.venueSeat.floor, floor)));
  // 3F 揪團贈席（沒有訂單）：入座者姓名，沒有取票資料時＝負責人
  const gift = new Map<string, string>();
  if (floor === '3F') {
    const g = await db.select({ seatId: t.joinSlot.seatId, name: t.joinGift.name, head: t.joinReg.headName }).from(t.joinSlot)
      .innerJoin(t.joinReg, eq(t.joinReg.id, t.joinSlot.regId)).leftJoin(t.joinGift, eq(t.joinGift.slotId, t.joinSlot.id))
      .where(and(eq(t.joinSlot.eventId, eventId), eq(t.joinSlot.status, 'done')));
    for (const x of g) if (x.seatId) gift.set(x.seatId, x.name ?? x.head ?? '');
  }
  return rows.map((r) => {
    let cls: SeatClass;
    if (isGearUsage({ code: r.code, name: r.uname })) cls = 'gear';
    else if (r.status === 'sold' || r.status === 'pending') {
      // 一般買方（付費訂單）：賣出就算，持票人「王小明01、02…」或還沒填都算已售；VIP／公益要有姓名
      const paid = !!r.orderId && !r.vip;
      const name = r.orderId ? r.holder : gift.get(r.id);
      cls = !paid && blankName(name) ? 'noname' : r.status === 'sold' ? 'sold' : 'pending';
    } else cls = 'unsold';
    return { ...r, cls };
  });
}

export async function salesOverview(db: Db, now = new Date()) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) return null;

  /* 2M：本系統座位，依票種 */
  const seats = await db.select({
    status: t.eventSeat.status, seatType: t.venueSeat.seatType, zone: t.priceZone.name, price: t.priceZone.price, sort: t.priceZone.sort, zoneId: t.priceZone.id,
    sellable: t.seatUsage.sellable, orderId: t.eventSeat.orderId,
  }).from(t.eventSeat)
    .innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
    .innerJoin(t.priceZone, eq(t.priceZone.id, t.eventSeat.zoneId))
    .innerJoin(t.seatUsage, eq(t.seatUsage.id, t.eventSeat.usageId))
    .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, '2M')));
  const inst = seats.filter((s) => s.seatType !== 'vip' || ev.vipInstalled);
  const zmap = new Map<number, { name: string; price: number; sort: number; total: number; sold: number; pending: number; reserved: number; free: number }>();
  for (const s of inst) {
    let z = zmap.get(s.zoneId);
    if (!z) { z = { name: s.zone || '票區', price: s.price, sort: s.sort, total: 0, sold: 0, pending: 0, reserved: 0, free: 0 }; zmap.set(s.zoneId, z); }
    z.total++;
    if (s.status === 'sold') z.sold++;
    else if (s.status === 'pending' || s.status === 'held') z.pending++;
    else if (!s.sellable) z.reserved++;
    else z.free++;
  }
  const zones = [...zmap.values()].sort((a, b) => a.sort - b.sort || b.price - a.price);
  const sum = <K extends 'total' | 'sold' | 'pending' | 'reserved' | 'free'>(k: K) => zones.reduce((a, z) => a + z[k], 0);
  const twoM = { zones, total: sum('total'), sold: sum('sold'), pending: sum('pending'), reserved: sum('reserved'), free: sum('free') };

  /* 年代：逐張票，依樓層、票價 */
  const side = await sideSeatIds(db);
  // 三樓兩側是我們的座位：年代名單裡的那些（貴賓券、0 元）不算年代（12-05，不然 3F 小字、每日年代售出、應入場會重複）
  const tkAll = (await db.select({ floor: t.joinEraTicket.floor, row: t.joinEraTicket.rowNo, seat: t.joinEraTicket.seatNo, price: t.joinEraTicket.price, status: t.joinEraTicket.status, soldAt: t.joinEraTicket.soldAt, at: t.joinEraTicket.updatedAt })
    .from(t.joinEraTicket).where(eq(t.joinEraTicket.eventId, ev.id))).filter((x) => !isSideEra(side, x));
  const tk = tkAll;
  const caps = await getCaps(db);
  const fmap = new Map<string, Map<number, { sold: number; refunded: number }>>();
  let eraAt: Date | null = null;
  for (const x of tk) {
    const f = x.floor || '（未標樓層）';
    if (!fmap.has(f)) fmap.set(f, new Map());
    const pm = fmap.get(f)!;
    const p = pm.get(x.price) ?? { sold: 0, refunded: 0 };
    if (x.status === 'sold') p.sold++; else p.refunded++;
    pm.set(x.price, p);
    if (!eraAt || x.at > eraAt) eraAt = x.at;
  }
  const floors = [...new Set([...fmap.keys(), ...Object.keys(caps)])].sort((a, b) => floorKey(a) - floorKey(b) || a.localeCompare(b)).map((floor) => {
    const pm = fmap.get(floor) ?? new Map();
    const prices = [...pm.entries()].sort((a, b) => b[0] - a[0]).map(([price, v]) => ({ price, ...v }));
    const sold = prices.reduce((a, x) => a + x.sold, 0), refunded = prices.reduce((a, x) => a + x.refunded, 0);
    const cap = caps[floor] ?? null;
    return { floor, prices, sold, refunded, cap, left: cap === null ? null : Math.max(0, cap - sold) };
  });
  const era = { at: eraAt ? new Date(eraAt).toISOString() : null, floors, sold: floors.reduce((a, f) => a + f.sold, 0), refunded: floors.reduce((a, f) => a + f.refunded, 0), tickets: tk.length };

  /* 每天售出：2M（訂單建立日，已售＋待確認的座位）＋年代（售出時間） */
  const day = new Map<string, { twoM: number; era: number }>();
  const add = (d: Date | null, k: 'twoM' | 'era') => { if (!d) return; const key = md(d); const v = day.get(key) ?? { twoM: 0, era: 0 }; v[k]++; day.set(key, v); };
  const oids = [...new Set(inst.filter((s) => s.orderId && (s.status === 'sold' || s.status === 'pending')).map((s) => s.orderId!))];
  const odate = new Map<number, Date>();
  for (let i = 0; i < oids.length; i += 1000) {
    for (const o of await db.select({ id: t.orders.id, at: t.orders.createdAt }).from(t.orders).where(inArray(t.orders.id, oids.slice(i, i + 1000)))) odate.set(o.id, o.at);
  }
  for (const s of inst) if (s.orderId && (s.status === 'sold' || s.status === 'pending')) add(odate.get(s.orderId) ?? null, 'twoM');
  for (const x of tk) if (x.status === 'sold') add(x.soldAt, 'era');
  const daily = [...day.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 14).map(([d, v]) => ({ day: `${+d.slice(5, 7)}/${+d.slice(8, 10)}`, ...v }));

  const silver = await eraSales(db, ev.id);

  /* 2M 依組合方案（尊榮席、感恩席…）：已售組、待確認組、已付未劃、VIP／公益／網紅佔用、還可賣幾組 */
  const vipRows = await db.select({ zoneId: t.eventSeat.zoneId, n: sql<number>`count(*)::int` }).from(t.eventSeat)
    .innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId)).innerJoin(t.orders, eq(t.orders.id, t.eventSeat.orderId))
    .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, '2M'), eq(t.orders.vip, true), inArray(t.eventSeat.status, ['sold', 'pending'])))
    .groupBy(t.eventSeat.zoneId);
  const vipSeats = vipRows.reduce((a, r) => a + Number(r.n), 0);
  const st = await stock2MDetail(db, ev.id, now);
  const stV = await stock2MDetail(db, ev.id, now, new Map(vipRows.map((r) => [r.zoneId, Number(r.n)])));
  const ordRows = await db.select({ comboId: t.orders.comboId, status: t.orders.status, n: sql<number>`coalesce(sum(${t.orders.sets}), 0)::int` }).from(t.orders)
    .where(and(eq(t.orders.eventId, ev.id), eq(t.orders.vip, false), inArray(t.orders.status, ['held', 'pending', 'paid']))).groupBy(t.orders.comboId, t.orders.status);
  const hidePlans = await getHiddenPlans(db); // 後台按「不列入」的方案（例如買五送一）
  const plans = (await loadCombos(db, ev.id)).filter((c) => c.floor === '2M' && !c.isSingle && c.price > 0 && !hidePlans.includes(c.id)).map((c) => {
    const of = (ss: string[]) => ordRows.filter((r) => r.comboId === c.id && ss.includes(r.status)).reduce((a, r) => a + Number(r.n), 0);
    const left = st.left[c.id] ?? 0;
    return { id: c.id, name: c.name, size: c.items.reduce((a, i) => a + i.qty, 0), sold: of(['paid']), pending: of(['held', 'pending']), owed: st.owed[c.id] ?? 0,
      vip: Math.max(0, (stV.left[c.id] ?? 0) - left), left, limit: c.limitSets || null };
  });

  /* 全場（依 TICC 大會堂座位示意圖 109/11/13）：2M、3F 中間（年代）、3F 兩側（我們）、4F、5F、包廂
     2M、3F 兩側：有姓名才算已售；器材位算已售；其他（沒名字、保留空位、志工席沒名字）＝未售 */
  const cnt = (xs: { cls: SeatClass }[], c: SeatClass) => xs.filter((x) => x.cls === c).length;
  const m2 = (await classifySeats(db, ev.id, '2M')).filter((s) => s.seatType !== 'vip' || ev.vipInstalled);
  const m2Vip = m2.filter((x) => x.vip && x.cls === 'sold').length, m2VipBlank = m2.filter((x) => x.vip && x.cls === 'noname').length;
  const sideSeats = (await classifySeats(db, ev.id, '3F')).filter((x) => x.block === 'L2' || x.block === 'R2'); // 兩側斜區 214 席
  // 12-15：4F／5F 我們現金補劃的（含公益）：只算有劃的
  const up = { '4F': (await classifySeats(db, ev.id, '4F')).filter((x) => x.cls !== 'unsold'), '5F': (await classifySeats(db, ev.id, '5F')).filter((x) => x.cls !== 'unsold') };
  const sideGift = sideSeats.filter((x) => x.code === 'join-gift' && x.cls === 'sold').length;
  const sideVol = sideSeats.filter((x) => x.code === 'join-vol');
  const sideVolNamed = sideVol.filter((x) => x.cls === 'sold' && !x.vip).length; // 志工本人（VIP／公益坐在志工席的另外算）
  const sideVip = sideSeats.filter((x) => x.vip && x.cls === 'sold').length, sideVipBlank = sideSeats.filter((x) => x.vip && x.cls === 'noname').length;
  const named = (xs: { cls: SeatClass }[]) => cnt(xs, 'sold') + cnt(xs, 'gear') + cnt(xs, 'noname');
  const notes = (xs: { cls: SeatClass }[], extra: string[] = []) => [
    cnt(xs, 'pending') ? `待確認 ${cnt(xs, 'pending')}` : '', ...extra,
    cnt(xs, 'gear') ? `器材 ${cnt(xs, 'gear')}（算已售）` : '',
    cnt(xs, 'noname') ? `已劃位未填名 ${cnt(xs, 'noname')}（算已售）` : '',
  ].filter(Boolean).join('・');
  const byKey = new Map<string, { sold: number; refunded: number; prices: Map<number, number> }>();
  for (const x of tkAll) {
    const k = hallKey(x.floor, x.row);
    const v = byKey.get(k) ?? { sold: 0, refunded: 0, prices: new Map() };
    if (x.status === 'sold') { v.sold++; v.prices.set(x.price, (v.prices.get(x.price) ?? 0) + 1); } else v.refunded++;
    byKey.set(k, v);
  }
  const eraRow = (key: string, label: string) => {
    const v = byKey.get(key);
    const total = caps[key] ?? HALL_CAPS[key] ?? null;
    const sold = v?.sold ?? 0;
    return { key, label, by: '年代', total, sold, left: total === null ? null : Math.max(0, total - sold), refunded: v?.refunded ?? 0,
      prices: [...(v?.prices ?? new Map()).entries()].sort((a, b) => b[0] - a[0]).map(([price, n]) => ({ price, n })) };
  };
  const mid = { key: '3F', label: '3F 中間（13–27 排）', by: '年代', total: silver.cap || HALL_CAPS['3F'], sold: silver.sold, left: Math.max(0, (silver.cap || HALL_CAPS['3F']) - silver.sold), refunded: byKey.get('3F')?.refunded ?? 0,
    prices: [...(byKey.get('3F')?.prices ?? new Map()).entries()].sort((a, b) => b[0] - a[0]).map(([price, n]) => ({ price, n })) };
  // 4F／5F：一律用年代售出明細（12-07 使用者：不要用截圖）；座位圖上傳過的紀錄還留著，但不算數
  const maps = await getSeatmaps(db);
  const mapRow = <T extends { key: string }>(row: T) => ({ ...row, note: '' });
  const hall = [
    { key: '2M', label: '2M（1–12 排）', by: '本系統', total: m2.length, sold: named(m2), left: m2.length - named(m2) - cnt(m2, 'pending'), refunded: 0, prices: [] as { price: number; n: number }[],
      note: notes(m2, [m2Vip ? `VIP／公益／網紅已填名 ${m2Vip}` : '', m2VipBlank ? `VIP／公益／網紅未填名 ${m2VipBlank}` : '']) },
    { ...mid, note: '' },
    { key: '3F側', label: '3F 兩側（左2／右2）', by: '我們', total: sideSeats.length, sold: named(sideSeats), left: sideSeats.length - named(sideSeats) - cnt(sideSeats, 'pending'), refunded: 0, prices: [] as { price: number; n: number }[],
      note: notes(sideSeats, [sideGift ? `贈席已填名 ${sideGift}` : '', sideVip ? `VIP／公益／網紅已填名 ${sideVip}` : '', sideVipBlank ? `VIP／公益／網紅未填名 ${sideVipBlank}` : '',
        sideVol.length ? `志工席位置 ${sideVol.length} 席（志工已填名 ${sideVolNamed}）` : '']) },
    ...(['4F', '5F'] as const).map((f) => {
      const r = eraRow(f, `${f}（${f === '4F' ? '28–41' : '42–55'} 排）`);
      const ours = up[f].length;
      return { ...r, by: ours ? '年代＋我們' : r.by, sold: r.sold + ours, left: r.total === null ? null : Math.max(0, r.total - r.sold - ours), ours,
        note: ours ? `年代 ${r.sold}、我們現金補劃 ${ours}` : '' };
    }),
    ...(byKey.has('包廂') ? [{ ...eraRow('包廂', '包廂（B1–B35）'), note: '' }] : []), // 包廂不賣：名單裡有包廂票才顯示
    ...[...byKey.keys()].filter((k) => !['3F', '4F', '5F', '包廂'].includes(k)).map((k) => /輪椅/.test(k)
      // 輪椅席（12-07）：年代名單沒有樓層、排號；總席數就用賣出張數（不另算尚可售），也算應入場
      ? { ...eraRow(k, `${k}（年代）`), total: byKey.get(k)!.sold, left: 0, note: '年代名單沒有樓層，總席數＝賣出張數' }
      : { ...eraRow(k, `${k}（年代）`), note: '樓層看不出來' }),
  ];
  const known = hall.filter((h) => h.total !== null);
  const hallSum = { total: known.reduce((a, h) => a + (h.total ?? 0), 0), sold: hall.reduce((a, h) => a + h.sold, 0), left: known.reduce((a, h) => a + (h.left ?? 0), 0) };

  /* 應入場（＝驗票看板「應驗」，同一個函式算）；和已售差在哪裡 */
  const expected = { ...(await expectedTotals(db)), gear: cnt(m2, 'gear') + cnt(sideSeats, 'gear'), noname: cnt(m2, 'noname') + cnt(sideSeats, 'noname') };

  const recon = await reconcile(db, ev, { m2, sideSeats, tkAll, hall, expected, eraSoldIds: await eraSoldSet(db, ev.id) });

  const detail = await breakdown(db, ev.id, [...m2.map((x) => ({ ...x, area: '2M' })), ...sideSeats.map((x) => ({ ...x, area: '3F 兩側' })), ...up['4F'].map((x) => ({ ...x, area: '4F' })), ...up['5F'].map((x) => ({ ...x, area: '5F' }))], tkAll);

  return { now: now.toISOString(), expected, recon, detail, twoM: { ...twoM, plans, vipSeats }, era, silver, daily, caps, hall, hallSum,
    seatmaps: maps.slice(0, 10).map((m, i) => ({ ...m, thumb: i === 0 ? m.thumb : undefined })),
    hiddenPlans: (await loadCombos(db, ev.id)).filter((c) => hidePlans.includes(c.id)).map((c) => ({ id: c.id, name: c.name })) };
}
export type SalesOverview = NonNullable<Awaited<ReturnType<typeof salesOverview>>>;

async function eraSoldSet(db: Db, eventId: number) {
  const r = await db.select({ id: t.eventSeat.seatId }).from(t.eventSeat).innerJoin(t.seatUsage, eq(t.seatUsage.id, t.eventSeat.usageId))
    .where(and(eq(t.eventSeat.eventId, eventId), eq(t.seatUsage.code, 'era-sold')));
  return new Set(r.map((x) => x.id));
}

/**
 * 對帳明細（12-07）：「已售」和「應入場」逐區比，差在哪幾個座位／幾張票，一個一個列出來。
 * 2M、3F 兩側用座位比（已售的座位 vs 要入場的座位）；年代用張數比（都用年代售出明細）。
 */
type ReconItem = { why: string; n: number; list: string[] };
type ReconRow = { area: string; sold: number; expected: number; items: ReconItem[] };
async function reconcile(db: Db, ev: typeof t.event.$inferSelect, d: {
  m2: (Awaited<ReturnType<typeof classifySeats>>[number])[]; sideSeats: (Awaited<ReturnType<typeof classifySeats>>[number])[];
  tkAll: { floor: string; row: string; seat: string; price: number; status: string }[];
  hall: { key: string; label: string; total: number | null; sold: number; left: number | null }[];
  expected: { total: number; ours: number; era: number }; eraSoldIds: Set<string>;
}) {
  const vs = await db.select({ id: t.venueSeat.id, floor: t.venueSeat.floor, block: t.venueSeat.block, rowNo: t.venueSeat.rowNo, seatNo: t.venueSeat.seatNo, seatType: t.venueSeat.seatType }).from(t.venueSeat);
  const vmap = new Map(vs.map((v) => [v.id, v]));
  const lab = (id: string) => { const v = vmap.get(id); return v ? `${v.floor} ${seatLabel(v)}` : id; };
  const paid = await db.select({ seatId: t.orderSeat.seatId, orderNo: t.orders.orderNo, vip: t.orders.vip, holder: t.orderSeat.holderName }).from(t.orderSeat)
    .innerJoin(t.orders, eq(t.orders.id, t.orderSeat.orderId)).where(and(eq(t.orders.eventId, ev.id), eq(t.orders.status, 'paid')));
  const gifts = await giftCheckRows(db, ev.id);
  const isSide = (id: string) => { const v = vmap.get(id); return v?.floor === '3F' && (v.block === 'L2' || v.block === 'R2'); };
  const counted = <X extends { id: string; cls: SeatClass }>(xs: X[]) => new Map(xs.filter((x) => x.cls !== 'pending' && x.cls !== 'unsold').map((x) => [x.id, x]));
  const group = (pairs: [string, string][]): ReconItem[] => {
    const m = new Map<string, string[]>();
    for (const [why, l] of pairs) m.set(why, [...(m.get(why) ?? []), l]);
    return [...m.entries()].map(([why, list]) => ({ why, n: list.length, list: list.slice(0, 60) }));
  };
  const clsWhy: Record<string, string> = { pending: '劃了位、還沒確認收款（不算已售，也還不用入場）', unsold: '座位表是空位（沒劃位）' };
  const seatRow = (area: string, xs: (Awaited<ReturnType<typeof classifySeats>>[number])[], exp: Map<string, string>) => {
    const sold = counted(xs);
    const all = new Map(xs.map((x) => [x.id, x]));
    const pairs: [string, string][] = [];
    for (const [id, x] of sold) if (!exp.has(id)) pairs.push([x.cls === 'gear' ? '器材位：算已售、不用入場（−）' : !x.orderId ? '座位已佔用但沒有訂單、也不是贈席（−）' : '座位已佔用，但訂單不是「已付款」（−）', `${lab(id)}${x.holder ? ` ${x.holder}` : ''}`]);
    for (const [id, who] of exp) if (!sold.has(id)) { const x = all.get(id); pairs.push([`要入場、但不算已售：${x ? clsWhy[x.cls] ?? '' : '不在這區的座位表'}（＋）`, `${lab(id)}${who ? ` ${who}` : ''}`]); }
    return { area, sold: sold.size, expected: exp.size, items: group(pairs) };
  };
  const rows: ReconRow[] = [];
  // 2M
  const exp2 = new Map(paid.filter((p) => vmap.get(p.seatId)?.floor === '2M').map((p) => [p.seatId, p.holder ?? '']));
  rows.push(seatRow('2M', d.m2, exp2));
  // 3F 兩側：已付款訂單＋揪團贈席
  const expS = new Map(paid.filter((p) => isSide(p.seatId)).map((p) => [p.seatId, p.holder ?? '']));
  for (const g of gifts) if (g.seatId) expS.set(g.seatId, g.holderName || g.headName || '');
  rows.push(seatRow('3F 兩側', d.sideSeats, expS));
  // 3F 中間我們的票（應該沒有；有的話會多出來）
  const midOurs = paid.filter((p) => vmap.get(p.seatId)?.floor === '3F' && !isSide(p.seatId));
  const midGift = gifts.filter((g) => g.seatId && !isSide(g.seatId));
  if (midOurs.length || midGift.length) rows.push({ area: '3F 中間（我們的票）', sold: 0, expected: midOurs.length + midGift.length,
    items: group([...midOurs.map((p) => ['3F 中間有我們的訂單座位：要入場，但已售欄沒算（＋）', `${lab(p.seatId)} ${p.holder ?? ''}`] as [string, string]), ...midGift.map((g) => ['3F 中間有揪團贈席：要入場，但已售欄沒算（＋）', `${lab(g.seatId)} ${g.holderName || g.headName}`] as [string, string])]) });
  // 年代：3F 中間、4F、5F、其他樓層
  const sold = d.tkAll.filter((x) => x.status === 'sold');
  const tkLab = (x: { floor: string; row: string; seat: string }) => `${x.floor} ${x.row} ${x.seat}`.trim();
  const hallOf = (k: string) => d.hall.find((h) => h.key === k);
  const e3 = sold.filter((x) => eraFloorOf(x.floor) === '3F');
  const id3 = (x: { row: string; seat: string }) => { const n = (s: string) => (s.match(/\d+/) ?? [''])[0]; return n(x.row) && n(x.seat) ? `${+n(x.row)}-${+n(x.seat)}` : ''; };
  const seen = new Map<string, number>();
  for (const x of e3) { const k = id3(x); if (k) seen.set(k, (seen.get(k) ?? 0) + 1); }
  rows.push({ area: '年代 3F 中間', sold: hallOf('3F')?.sold ?? 0, expected: e3.length, items: group([
    ...e3.filter((x) => !d.eraSoldIds.has(id3(x))).map((x) => [id3(x) ? '年代名單有這張，但座位表這格不是「年代售出」：要入場、已售欄沒算（＋）' : '年代名單排號看不懂：要入場、已售欄沒算（＋）', tkLab(x)] as [string, string]),
    ...[...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => ['年代名單同一個座位出現兩次以上：應入場多算（＋）', `${lab(k)} ×${n}`] as [string, string]),
  ]) });
  for (const f of ['4F', '5F'] as const) {
    const h = hallOf(f) as { sold: number; note?: string } | undefined;
    const e = sold.filter((x) => eraFloorOf(x.floor) === f).length;
    const diff = (h?.sold ?? 0) - ((h as { ours?: number } | undefined)?.ours ?? 0) - e;
    rows.push({ area: `年代 ${f}`, sold: (h?.sold ?? 0) - ((h as { ours?: number } | undefined)?.ours ?? 0), expected: e, items: diff === 0 ? [] : [{ why: '已售和應入場都用年代售出明細，不應該不同，請截圖給我查', n: Math.abs(diff), list: [] }] });
  }
  const wc = sold.filter((x) => /輪椅/.test(x.floor));
  if (wc.length) rows.push({ area: '年代 輪椅席', sold: wc.length, expected: wc.length, items: [] });
  const other = sold.filter((x) => !['3F', '4F', '5F'].includes(eraFloorOf(x.floor)) && !/輪椅/.test(x.floor));
  if (other.length) rows.push({ area: '年代 其他（看不出 3–5 樓）', sold: other.length, expected: 0, items: group(other.map((x) => [`年代名單的樓層看不出是 3–5 樓：已售欄有算，應入場沒算（−）`, tkLab(x)] as [string, string])) });
  // 全場合計：沒有總席數的列、已售超過總席數的列
  const checks: string[] = [];
  for (const h of d.hall) {
    if (h.total === null) checks.push(`「${h.label}」沒有總席數：已售 ${h.sold} 有加進全場已售，但全場總席數、尚可售沒有它，所以「已售＋尚可售」會比「總席數」多 ${h.sold}`);
    else if (h.sold > h.total) checks.push(`「${h.label}」已售 ${h.sold} 超過總席數 ${h.total}（多 ${h.sold - h.total}）：尚可售算 0，所以「已售＋尚可售」會比「總席數」多 ${h.sold - h.total}`);
  }
  const pend = d.m2.filter((x) => x.cls === 'pending').length + d.sideSeats.filter((x) => x.cls === 'pending').length;
  if (pend) checks.push(`待確認 ${pend} 席：不算已售、也不算尚可售，所以「已售＋尚可售」會比「總席數」少 ${pend}`);
  const sumSold = rows.reduce((a, r) => a + r.sold, 0), sumExp = rows.reduce((a, r) => a + r.expected, 0);
  return { rows, checks, sumSold, sumExp, expTotal: d.expected.total };
}

/**
 * 分類明細＋單價報表（12-08 使用者）：
 * - 2M、3F 兩側逐席分類：尊榮席、感恩席…（付費方案）、現金購票、VIP、公益、網紅、記者、揪團贈席、志工；器材、待確認另列。
 * - 年代（3F 中間、4F、5F、輪椅席）照售出明細。
 * - 每一類分收費／未收費、年代收／自己收；單價報表＝收款方 × 樓層 × 類別 × 單價。
 */
type BRow = { area: string; cat: string; payer: '自己收' | '年代收' | ''; paid: boolean; n: number; amount: number };
type PRow = { payer: '自己收' | '年代收'; area: string; cat: string; price: number; n: number; amount: number };
const AREA_ORDER = ['2M', '3F 兩側', '3F 中間', '4F', '5F', '輪椅席'];
async function breakdown(db: Db, eventId: number,
  seats: { id: string; area: string; cls: SeatClass; orderId: number | null; code: string; vip: boolean | null }[],
  tkAll: { floor: string; row: string; price: number; status: string }[]) {
  const oids = [...new Set(seats.filter((x) => x.orderId).map((x) => x.orderId!))];
  const info = new Map<string, { vip: boolean; cat: string; combo: string; cash: boolean; unit: number }>();
  for (let i = 0; i < oids.length; i += 1000) {
    for (const r of await db.select({ seatId: t.orderSeat.seatId, orderId: t.orders.id, vip: t.orders.vip, cat: t.orders.vipCat, combo: t.combo.name, kind: t.inviteLink.kind, unit: t.orderSeat.unitPrice })
      .from(t.orderSeat).innerJoin(t.orders, eq(t.orders.id, t.orderSeat.orderId)).leftJoin(t.combo, eq(t.combo.id, t.orders.comboId)).leftJoin(t.inviteLink, eq(t.inviteLink.id, t.orders.linkId))
      .where(inArray(t.orderSeat.orderId, oids.slice(i, i + 1000)))) {
      info.set(`${r.orderId}|${r.seatId}`, { vip: r.vip, cat: r.cat, combo: r.combo ?? '', cash: r.kind === 'cash', unit: r.unit });
    }
  }
  const rows = new Map<string, BRow>(), prices = new Map<string, PRow>();
  const gear = new Map<string, number>(), pending = new Map<string, number>();
  const put = (area: string, cat: string, payer: BRow['payer'], price: number) => {
    const paid = price > 0;
    const k = `${area}|${cat}|${payer}|${paid}`;
    const r = rows.get(k) ?? { area, cat, payer, paid, n: 0, amount: 0 };
    r.n++; r.amount += price; rows.set(k, r);
    if (paid && payer) {
      const pk = `${payer}|${area}|${cat}|${price}`;
      const p = prices.get(pk) ?? { payer, area, cat, price, n: 0, amount: 0 };
      p.n++; p.amount += price; prices.set(pk, p);
    }
  };
  for (const x of seats) {
    if (x.cls === 'gear') { gear.set(x.area, (gear.get(x.area) ?? 0) + 1); continue; }
    if (x.cls === 'pending') { pending.set(x.area, (pending.get(x.area) ?? 0) + 1); continue; }
    if (x.cls === 'unsold') continue;
    const o = x.orderId ? info.get(`${x.orderId}|${x.id}`) : undefined;
    if (!o) { put(x.area, x.code === 'join-gift' ? '揪團贈席' : x.code === 'join-vol' ? '志工' : '其他佔用', '', 0); continue; }
    if (o.vip) { put(x.area, !o.cat || o.cat === '招待' ? 'VIP' : o.cat, '', 0); continue; }
    if (o.cash) { put(x.area, o.cat || (o.unit > 0 ? '現金購票' : '現金 0 元（未分類）'), o.unit > 0 ? '自己收' : '', o.unit); continue; }
    put(x.area, o.unit > 0 ? (o.combo || '付費') : `${o.combo || '付費'}（贈）`, o.unit > 0 ? '自己收' : '', o.unit);
  }
  for (const x of tkAll) {
    if (x.status !== 'sold') continue;
    const k = hallKey(x.floor, x.row);
    const area = /輪椅/.test(k) ? '輪椅席' : k === '3F' ? '3F 中間' : k;
    put(area, x.price > 0 ? '年代售票' : '年代 0 元', x.price > 0 ? '年代收' : '', x.price);
  }
  const ai = (a: string) => { const i = AREA_ORDER.indexOf(a); return i < 0 ? 99 : i; };
  const areas = [...new Set([...rows.values()].map((r) => r.area).concat([...gear.keys(), ...pending.keys()]))].sort((a, b) => ai(a) - ai(b) || a.localeCompare(b));
  const list = [...rows.values()];
  const byArea = areas.map((area) => {
    const rs = list.filter((r) => r.area === area).sort((a, b) => Number(b.paid) - Number(a.paid) || b.n - a.n);
    const paid = rs.filter((r) => r.paid), free = rs.filter((r) => !r.paid);
    const sumN = (xs: BRow[]) => xs.reduce((a, r) => a + r.n, 0);
    return { area, rows: rs, paidN: sumN(paid), freeN: sumN(free), amount: paid.reduce((a, r) => a + r.amount, 0),
      era: sumN(rs.filter((r) => r.payer === '年代收')), ours: sumN(rs.filter((r) => r.payer === '自己收')), gear: gear.get(area) ?? 0, pending: pending.get(area) ?? 0 };
  });
  const plist = [...prices.values()].sort((a, b) => (a.payer === b.payer ? 0 : a.payer === '年代收' ? 1 : -1) || ai(a.area) - ai(b.area) || b.price - a.price);
  const payers = (['自己收', '年代收'] as const).map((payer) => {
    const xs = plist.filter((p) => p.payer === payer);
    return { payer, rows: xs, n: xs.reduce((a, p) => a + p.n, 0), amount: xs.reduce((a, p) => a + p.amount, 0) };
  });
  const tot = (k: 'paidN' | 'freeN' | 'amount' | 'gear' | 'pending') => byArea.reduce((a, r) => a + r[k], 0);
  const vsHome = await homeRecon(db, eventId, payers[0].amount, seats, info);
  const money = await moneyRecon(db, eventId, seats, info);
  return { byArea, payers, vsHome, money, total: { paidN: tot('paidN'), freeN: tot('freeN'), amount: tot('amount'), gear: tot('gear'), pending: tot('pending') } };
}

/**
 * 「自己收」和首頁「已到帳金額」對帳（12-28 使用者）：
 * - 首頁＝2 樓劃位連結的已付款訂單，用核帳時填的「實際入帳金額」（沒填就用訂單金額）。
 * - 自己收＝座位表上逐席加總的「訂單金額」（2M、3F 兩側、4F、5F，含現金購票）。
 * 差在：① 2 樓以外的現金購票（首頁沒算）② 入帳金額和訂單金額不同的訂單 ③ 其他（座位不在座位表上…）。
 */
async function homeRecon(db: Db, eventId: number, ours: number,
  seats: { id: string; area: string; cls: SeatClass; orderId: number | null }[],
  info: Map<string, { vip: boolean; cash: boolean; unit: number }>) {
  const os = await db.select({ id: t.orders.id, no: t.orders.orderNo, amount: t.orders.amount, floor: t.inviteLink.floor, buyer: t.orders.buyerName, conf: t.payment.confirmedAmount })
    .from(t.orders).innerJoin(t.inviteLink, eq(t.inviteLink.id, t.orders.linkId)).leftJoin(t.payment, eq(t.payment.orderId, t.orders.id))
    .where(and(eq(t.orders.eventId, eventId), eq(t.orders.status, 'paid')));
  const home = os.filter((o) => o.floor === '2M').reduce((a, o) => a + (o.conf ?? o.amount), 0);
  const items: { why: string; amount: number; list: string[] }[] = [];
  // ① 自己收裡、首頁沒算的（劃位連結不是 2 樓）
  const byOrder = new Map<number, number>();
  for (const x of seats) {
    if (!x.orderId || x.cls === 'gear' || x.cls === 'pending' || x.cls === 'unsold') continue;
    const o = info.get(`${x.orderId}|${x.id}`);
    if (!o || o.vip || o.unit <= 0) continue;
    byOrder.set(x.orderId, (byOrder.get(x.orderId) ?? 0) + o.unit);
  }
  const notHome = os.filter((o) => o.floor !== '2M' && byOrder.has(o.id));
  if (notHome.length) items.push({ why: '2 樓以外的現金購票（3F 兩側、4F、5F）：自己收有算，首頁沒算', amount: notHome.reduce((a, o) => a + byOrder.get(o.id)!, 0), list: notHome.map((o) => `${o.no} ${o.buyer ?? ''} ${byOrder.get(o.id)!.toLocaleString('en-US')}`) });
  // ② 核帳時的實際入帳金額 ≠ 訂單金額
  const diff = os.filter((o) => o.floor === '2M' && o.conf !== null && o.conf !== o.amount);
  if (diff.length) items.push({ why: '核帳時填的實際入帳金額和訂單金額不同：自己收用訂單金額，首頁用入帳金額', amount: diff.reduce((a, o) => a + (o.amount - o.conf!), 0), list: diff.map((o) => `${o.no} ${o.buyer ?? ''} 訂單 ${o.amount.toLocaleString('en-US')}、入帳 ${o.conf!.toLocaleString('en-US')}`) });
  // ③ 2 樓已付款訂單，座位表上沒算到自己收的（或多算的）
  const twoM = os.filter((o) => o.floor === '2M');
  const miss = twoM.filter((o) => (byOrder.get(o.id) ?? 0) !== o.amount && o.amount > 0);
  if (miss.length) items.push({ why: '2 樓訂單金額和座位表上加總不同（座位換過、取消部分座位…）', amount: miss.reduce((a, o) => a + ((byOrder.get(o.id) ?? 0) - o.amount), 0), list: miss.map((o) => `${o.no} ${o.buyer ?? ''} 訂單 ${o.amount.toLocaleString('en-US')}、座位加總 ${(byOrder.get(o.id) ?? 0).toLocaleString('en-US')}`) });
  const explained = items.reduce((a, x) => a + x.amount, 0);
  return { home, ours, diff: ours - home, items, rest: ours - home - explained };
}

/**
 * 三個金額對帳表（12-29 使用者）：一筆一列，三欄並排——
 *   入帳＝首頁「已到帳金額」（2 樓劃位連結的已付款訂單，用核帳時的實際入帳金額）
 *   座位＝銷售總表「自己收」（座位表上每席的訂單金額）
 *   發票＝正式已開立的發票金額
 * 一列＝一張認購單（含它劃位連結下的訂單）；沒有認購單的已付款訂單自成一列。三欄合計＝三個數字。
 */
type MoneyRow = { key: string; no: string; buyer: string; plan: string; home: number; seat: number; inv: number; notes: string[] };
async function moneyRecon(db: Db, eventId: number,
  seats: { id: string; cls: SeatClass; orderId: number | null }[],
  info: Map<string, { vip: boolean; cash: boolean; unit: number }>) {
  const seatBy = new Map<number, number>();
  for (const x of seats) {
    if (!x.orderId || x.cls === 'gear' || x.cls === 'pending' || x.cls === 'unsold') continue;
    const o = info.get(`${x.orderId}|${x.id}`);
    if (!o || o.vip || o.unit <= 0) continue;
    seatBy.set(x.orderId, (seatBy.get(x.orderId) ?? 0) + o.unit);
  }
  const os = await db.select({ id: t.orders.id, no: t.orders.orderNo, amount: t.orders.amount, linkId: t.orders.linkId, floor: t.inviteLink.floor, buyer: t.orders.buyerName, vip: t.orders.vip, conf: t.payment.confirmedAmount, combo: t.combo.name })
    .from(t.orders).innerJoin(t.inviteLink, eq(t.inviteLink.id, t.orders.linkId)).leftJoin(t.payment, eq(t.payment.orderId, t.orders.id)).leftJoin(t.combo, eq(t.combo.id, t.orders.comboId))
    .where(and(eq(t.orders.eventId, eventId), eq(t.orders.status, 'paid')));
  const pos = await db.select().from(t.preorder).where(eq(t.preorder.eventId, eventId));
  const invs = await db.select().from(t.invoice);
  const invBy = new Map<number, (typeof invs)[number][]>();
  for (const i of invs) if (i.preorderId) invBy.set(i.preorderId, [...(invBy.get(i.preorderId) ?? []), i]);
  const n = (v: number) => v.toLocaleString('en-US');
  const rows: MoneyRow[] = [];
  const used = new Set<number>();
  const add = (key: string, no: string, buyer: string, plan: string, ords: typeof os, po: (typeof pos)[number] | null) => {
    for (const o of ords) used.add(o.id);
    const home = ords.filter((o) => o.floor === '2M').reduce((a, o) => a + (o.conf ?? o.amount), 0);
    const seat = ords.reduce((a, o) => a + (seatBy.get(o.id) ?? 0), 0);
    const iv = po ? invBy.get(po.id) ?? [] : [];
    const inv = iv.filter((i) => i.status === 'issued' && i.env === 'prod').reduce((a, i) => a + i.amount, 0);
    if (!home && !seat && !inv && !(po && po.amount > 0 && po.status !== 'cancelled' && (po.paidOkAt || po.status === 'confirmed'))) return;
    const notes: string[] = [];
    const ordAmt = ords.reduce((a, o) => a + o.amount, 0);
    // 入帳 vs 座位
    const off2 = ords.filter((o) => o.floor !== '2M' && (seatBy.get(o.id) ?? 0) > 0);
    if (off2.length) notes.push('2 樓以外的現金購票：首頁不算');
    for (const o of ords) if (o.floor === '2M' && o.conf !== null && o.conf !== o.amount) notes.push(`實際入帳 ${n(o.conf)}，訂單 ${n(o.amount)}（${o.conf < o.amount ? '少' : '多'} ${n(Math.abs(o.amount - o.conf))}）`);
    if (ords.length && seat !== ordAmt) notes.push(`座位上加總 ${n(seat)}，訂單 ${n(ordAmt)}（座位換過、部分取消或還沒劃完）`);
    if (po && !ords.length && po.status !== 'cancelled') notes.push(po.paidOkAt || po.status === 'confirmed' ? '已匯款、還沒劃位：首頁和座位都還沒算' : '還沒確認收款');
    // 發票
    if (po && po.status !== 'cancelled' && po.amount > 0) {
      const pend = iv.filter((i) => i.status === 'pending' || i.status === 'failed');
      const test = iv.filter((i) => i.status === 'issued' && i.env !== 'prod');
      if (pend.length) notes.push(`發票${pend.some((i) => i.status === 'failed') ? '開立失敗' : '待開立'} ${n(pend.reduce((a, i) => a + i.amount, 0))}`);
      if (test.length) notes.push(`發票用測試模式開的 ${test.map((i) => i.invoiceNo).join('、')}（不算）`);
      if (!iv.length) notes.push(po.source === 'cash' ? '現金購票選「不開發票」' : '沒有發票');
      else if (!pend.length && !test.length && !inv) notes.push('發票已作廢、沒有重開');
      if (inv && inv !== po.amount) notes.push(`發票 ${n(inv)}，認購單 ${n(po.amount)}`);
    } else if (po && po.status === 'cancelled' && inv) notes.push('認購單已取消，但發票還沒作廢');
    if (!po && ords.some((o) => !o.vip && o.amount > 0)) notes.push('沒有認購單（沒有發票）');
    rows.push({ key, no, buyer, plan, home, seat, inv, notes });
  };
  for (const po of pos) {
    const ords = po.linkId ? os.filter((o) => o.linkId === po.linkId) : [];
    add(`p${po.id}`, po.no, po.name, (po.items ?? []).map((i) => i.name ?? '').filter(Boolean).join('、') || ords.map((o) => o.combo ?? '').join('、'), ords, po);
  }
  for (const o of os) if (!used.has(o.id) && !o.vip) add(`o${o.id}`, o.no ?? '', o.buyer ?? '', o.combo ?? '', [o], null);
  const sum = (k: 'home' | 'seat' | 'inv') => rows.reduce((a, r) => a + r[k], 0);
  const diff = rows.filter((r) => r.home !== r.seat || r.seat !== r.inv || r.notes.length);
  return { rows: rows.sort((a, b) => a.no.localeCompare(b.no)), diffN: diff.length, total: { home: sum('home'), seat: sum('seat'), inv: sum('inv') } };
}
