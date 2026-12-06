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
export async function classifySeats(db: Db, eventId: number, floor: '2M' | '3F') {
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
  // 4F／5F：有上傳年代座位圖就用最近一次（全部票點），沒有才用年代名單（只有上傳的票點）
  const maps = await getSeatmaps(db);
  const mapRow = <T extends { key: string; total: number | null; sold: number; left: number | null }>(row: T) => {
    const f = maps[0]?.floors.find((x) => x.key === row.key);
    if (!f) return { ...row, note: '' };
    const when = new Date(maps[0].statAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    return { ...row, total: f.total, sold: f.sold, left: Math.max(0, f.total - f.sold), note: `座位圖 ${when}` };
  };
  const hall = [
    { key: '2M', label: '2M（1–12 排）', by: '本系統', total: m2.length, sold: named(m2), left: m2.length - named(m2) - cnt(m2, 'pending'), refunded: 0, prices: [] as { price: number; n: number }[],
      note: notes(m2, [m2Vip ? `VIP／公益／網紅已填名 ${m2Vip}` : '', m2VipBlank ? `VIP／公益／網紅未填名 ${m2VipBlank}` : '']) },
    { ...mid, note: '' },
    { key: '3F側', label: '3F 兩側（左2／右2）', by: '我們', total: sideSeats.length, sold: named(sideSeats), left: sideSeats.length - named(sideSeats) - cnt(sideSeats, 'pending'), refunded: 0, prices: [] as { price: number; n: number }[],
      note: notes(sideSeats, [sideGift ? `贈席已填名 ${sideGift}` : '', sideVip ? `VIP／公益／網紅已填名 ${sideVip}` : '', sideVipBlank ? `VIP／公益／網紅未填名 ${sideVipBlank}` : '',
        sideVol.length ? `志工席位置 ${sideVol.length} 席（志工已填名 ${sideVolNamed}）` : '']) },
    mapRow(eraRow('4F', '4F（28–41 排）')),
    mapRow(eraRow('5F', '5F（42–55 排）')),
    ...(byKey.has('包廂') ? [{ ...eraRow('包廂', '包廂（B1–B35）'), note: '' }] : []), // 包廂不賣：名單裡有包廂票才顯示
    ...[...byKey.keys()].filter((k) => !['3F', '4F', '5F', '包廂'].includes(k)).map((k) => ({ ...eraRow(k, `${k}（年代）`), note: '樓層看不出來' })),
  ];
  const known = hall.filter((h) => h.total !== null);
  const hallSum = { total: known.reduce((a, h) => a + (h.total ?? 0), 0), sold: hall.reduce((a, h) => a + h.sold, 0), left: known.reduce((a, h) => a + (h.left ?? 0), 0) };

  /* 應入場（＝驗票看板「應驗」，同一個函式算）；和已售差在哪裡 */
  const expected = { ...(await expectedTotals(db)), gear: cnt(m2, 'gear') + cnt(sideSeats, 'gear'), noname: cnt(m2, 'noname') + cnt(sideSeats, 'noname') };

  return { now: now.toISOString(), expected, twoM: { ...twoM, plans, vipSeats }, era, silver, daily, caps, hall, hallSum,
    seatmaps: maps.slice(0, 10).map((m, i) => ({ ...m, thumb: i === 0 ? m.thumb : undefined })),
    hiddenPlans: (await loadCombos(db, ev.id)).filter((c) => hidePlans.includes(c.id)).map((c) => ({ id: c.id, name: c.name })) };
}
export type SalesOverview = NonNullable<Awaited<ReturnType<typeof salesOverview>>>;
