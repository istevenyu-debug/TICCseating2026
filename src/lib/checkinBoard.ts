/**
 * 驗票即時看板：獨立連結（不用登入、只有數字、沒有姓名），每框「已驗／應驗」。
 *
 * 每張票先歸到一個「來源」，再由框的設定決定來源算進哪一框（後台可改，做活的）：
 *  - cz:<方案>:<票種>  我們系統已確認的訂單座位（例：感恩席・金區、感恩席・贈席）
 *  - vip:<類別>        招待（類別：招待／公益／VIP…，空白＝招待）
 *  - viprow            VIP 排的座位（不論哪種訂單，優先）
 *  - gift3f            三樓揪團贈席選 QR 的（序號 JG…）
 *  - gift3fp           三樓揪團贈席拿年代紙本（貴賓券）的：驗票頁搜排號「紙本入場」（序號 JGP…）
 *  - era               年代票（3–5 樓不分樓層，11-25 使用者）：應驗＝年代售出明細已售張數；已驗＝掃到的年代 QR
 */
import { randomBytes } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { isSideEra, sideSeatIds } from './joinQueue';
import { BookingError } from './booking';
import { giftCheckRows, giftPaperSerial } from './joinGift';
import { eraFloorOf } from './eraQr';

const LINK_KEY = 'checkin.board';
const BOX_KEY = 'checkin.boxes';

export type BoxCfg = { boxes: { name: string; hidden?: boolean }[]; assign: Record<string, string> };
type Src = { key: string; label: string; total: number; done: number };

async function ev0(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) throw new BookingError('NO_EVENT', '目前沒有場次');
  return ev;
}
async function getJson<T>(db: Db, key: string, dflt: T): Promise<T> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, key));
  try { return r?.value ? { ...dflt, ...JSON.parse(r.value) } : dflt; } catch { return dflt; }
}
async function putJson(db: Db, key: string, v: unknown) {
  await db.insert(t.appSetting).values({ key, value: JSON.stringify(v) }).onConflictDoUpdate({ target: t.appSetting.key, set: { value: JSON.stringify(v) } });
}

/* ---------- 連結 ---------- */

export async function boardLink(db: Db) {
  return getJson(db, LINK_KEY, { token: '', active: false });
}

/** 建立／換新連結（舊連結立即失效）、啟用、停用 */
export async function updateBoardLink(db: Db, actor: string, v: { renew?: boolean; active?: boolean }) {
  const cur = await boardLink(db);
  const next = { token: v.renew || !cur.token ? randomBytes(15).toString('base64url') : cur.token, active: v.active ?? (v.renew ? true : cur.active) };
  await putJson(db, LINK_KEY, next);
  await db.insert(t.auditLog).values({ actor, action: 'checkin_board_link', target: 'checkin.board', detail: JSON.stringify({ renew: !!v.renew || !cur.token, active: next.active }) });
  return next;
}

/* ---------- 來源與預設框 ---------- */

/** 預設歸屬：尊榮／感恩（買五送一併入感恩）＋「贈席」；招待；VIP 排；3F 贈票；年代各樓 */
export function defaultBox(key: string, label: string): string {
  if (key === 'era') return '年代';
  if (key.startsWith('manual:')) return key.slice(7); // 補登驗票（自己賣）：選的類別
  if (key === 'gift3f' || key === 'gift3fp') return '3F 贈票';
  if (key === 'viprow') return 'VIP';
  if (key === 'vip:VIP') return 'VIP';
  if (key === 'vip:網紅') return '網紅';
  if (key.startsWith('vip:')) return '公益'; // 公益與其他類別（含舊資料的「招待」）
  const [plan, zone] = label.split('・');
  if (key.startsWith('single:')) return `${key.slice(7)} 單賣`;
  const gift = /贈/.test(zone ?? '');
  if (/尊榮/.test(plan)) return gift ? '尊榮贈席' : '尊榮';
  if (/感恩|買五送一/.test(plan)) return gift ? '感恩贈席' : '感恩';
  return '其他';
}
const ORDER = ['尊榮', '尊榮贈席', '感恩', '感恩贈席', '2M 單賣', '3F 單賣', '4F 單賣', '5F 單賣', '公益', '網紅', 'VIP', '3F 贈票', '年代'];
/** 沒有票也一直顯示的框 */
const ALWAYS = new Set(['3F 贈票', '年代']);

async function sources(db: Db) {
  const ev = await ev0(db);
  const seats = await db.select({
    orderId: t.orders.id, seatId: t.orderSeat.seatId, vip: t.orders.vip, cat: t.orders.vipCat, comboId: t.orders.comboId,
    type: t.venueSeat.seatType, floor: t.venueSeat.floor, zoneId: t.eventSeat.zoneId,
  }).from(t.orderSeat).innerJoin(t.orders, eq(t.orders.id, t.orderSeat.orderId)).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.orderSeat.seatId))
    .leftJoin(t.eventSeat, and(eq(t.eventSeat.eventId, ev.id), eq(t.eventSeat.seatId, t.orderSeat.seatId)))
    .where(and(eq(t.orders.eventId, ev.id), eq(t.orders.status, 'paid')));
  const combos = await db.select({ id: t.combo.id, name: t.combo.name }).from(t.combo).where(eq(t.combo.eventId, ev.id));
  const zones = await db.select({ id: t.priceZone.id, name: t.priceZone.name }).from(t.priceZone).where(eq(t.priceZone.eventId, ev.id));
  const src = new Map<string, Src>();
  const add = (key: string, label: string, total: number) => { const s = src.get(key) ?? { key, label, total: 0, done: 0 }; s.total += total; src.set(key, s); };
  const seatKey = new Map<string, string>(); // orderId|seatId → 來源
  const seatFloor = new Map<string, string>(); // orderId|seatId → 樓層（入場統計用）
  for (const s of seats) {
    let key: string, label: string;
    if (s.type === 'vip') { key = 'viprow'; label = 'VIP 排'; }
    else if (s.vip) { const c = s.cat || '招待'; key = `vip:${c}`; label = c; }
    else {
      const cn = combos.find((c) => c.id === s.comboId)?.name || `方案 ${s.comboId}`;
      const zn = zones.find((z) => z.id === s.zoneId)?.name || '';
      // 現金購票不另外標：依樓層算「2M 單賣」「3F 單賣」（12-01 使用者）
      // 12-15：現金購票類別「公益」算進公益（4F 公益 3 席）
      if (/現金購票/.test(cn) && s.cat === '公益') { key = 'vip:公益'; label = '公益'; }
      else if (/現金購票/.test(cn)) { key = `single:${s.floor}`; label = `${s.floor} 單賣`; }
      else { key = `cz:${s.comboId}:${s.zoneId ?? 0}`; label = zn ? `${cn}・${zn}` : cn; }
    }
    add(key, label, 1);
    seatKey.set(`${s.orderId}|${s.seatId}`, key);
    seatFloor.set(`${s.orderId}|${s.seatId}`, s.floor);
  }
  const allGifts = await giftCheckRows(db, ev.id);
  const gifts = allGifts.filter((x) => x.serial);
  add('gift3f', '三樓揪團贈席（QR）', gifts.length);
  // 紙本（年代貴賓券）：驗票頁搜排號 →「紙本入場」，序號 JGP…（11-29）
  const papers = allGifts.filter((x) => !x.serial);
  add('gift3fp', '三樓揪團贈席（紙本）', papers.length);
  const giftSerials = new Set(gifts.map((x) => x.serial));
  const paperSerials = new Set(papers.map((x) => giftPaperSerial(x.no)));
  // 年代：售出明細依樓層（已退不算）
  // 三樓兩側是我們的座位（年代也開了貴賓券給我們）：名單裡的那些不算年代，已經算在我們的票（12-05）
  const side = await sideSeatIds(db);
  const era = (await db.select({ floor: t.joinEraTicket.floor, row: t.joinEraTicket.rowNo, seat: t.joinEraTicket.seatNo, at: t.joinEraTicket.updatedAt }).from(t.joinEraTicket)
    .where(and(eq(t.joinEraTicket.eventId, ev.id), eq(t.joinEraTicket.status, 'sold')))).filter((x) => !isSideEra(side, x));
  // 只算 3–5 樓（年代賣的樓層）；名單裡若有別的樓層（例如 2M）不算
  add('era', '年代', 0);
  for (const x of era) { if (['3F', '4F', '5F'].includes(eraFloorOf(x.floor)) || /輪椅/.test(x.floor)) add('era', '年代', 1); } // 輪椅席也要入場（12-07）
  const eraAt = era.reduce<Date | null>((a, x) => (!a || x.at > a ? x.at : a), null);
  // 12-14：年代紙本人工補登算已驗
  const man = await (await import('./eraManual')).eraManualTotal(db);
  src.get('era')!.done += man.total;
  // 自己賣補登：照選的類別算進那一框（例：公益）；沒選的算「其他」
  for (const x of man.ownBox) { const k = `manual:${x.box}`; add(k, `補登驗票（${x.box}）`, 0); src.get(k)!.done += x.n; }
  // 已驗
  const ck = await db.select({ serial: t.checkin.serial, orderId: t.checkin.orderId, seatId: t.checkin.seatId, gateId: t.checkin.gateId })
    .from(t.checkin).where(eq(t.checkin.eventId, ev.id));
  for (const c of ck) {
    let key: string | undefined;
    if (c.serial.startsWith('ERA:')) key = 'era';
    else if (c.serial.startsWith('JG')) key = giftSerials.has(c.serial) ? 'gift3f' : paperSerials.has(c.serial) ? 'gift3fp' : undefined;
    else key = seatKey.get(`${c.orderId}|${c.seatId}`);
    if (!key) { key = 'other'; if (!src.has(key)) add(key, '其他（已取消或已改的票）', 0); }
    src.get(key)!.done++;
  }
  return { ev, src: [...src.values()], ck, eraAt, seatKey, seatFloor };
}

/**
 * 12-12：入場統計（活動後看）：每種票、每個樓層「應入場／已入場」。
 * 我們的票照座位所在樓層；三樓揪團贈席算 3F；年代票的 QR 沒有座位，只有一行總數。
 */
export async function entryReport(db: Db) {
  const { src, ck, seatKey, seatFloor } = await sources(db);
  const rows = new Map<string, { label: string; floor: string; total: number; done: number }>();
  const put = (label: string, floor: string, total: number, done: number) => {
    const k = `${label}|${floor}`; const r = rows.get(k) ?? { label, floor, total: 0, done: 0 };
    r.total += total; r.done += done; rows.set(k, r);
  };
  const labelOf = new Map(src.map((x) => [x.key, x.label]));
  for (const [k, key] of seatKey) put(labelOf.get(key) ?? key, seatFloor.get(k) ?? '', 1, 0);
  for (const c of ck) {
    const k = `${c.orderId}|${c.seatId}`;
    if (seatKey.has(k)) put(labelOf.get(seatKey.get(k)!)!, seatFloor.get(k) ?? '', 0, 1);
  }
  for (const x of src) if (['gift3f', 'gift3fp'].includes(x.key)) put(x.label, '3F', x.total, x.done);
  // 補登驗票（自己賣）：照補登時選的類別、樓層（例：公益 4F）
  for (const x of (await (await import('./eraManual')).eraManualTotal(db)).ownBox) put(x.box === '其他' ? '補登驗票（其他）' : x.box, x.floor, 0, x.n);
  const era = src.find((x) => x.key === 'era');
  if (era) put('年代', '3–5F', era.total, era.done);
  const fo = (f: string) => ['2M', '2F', '3F', '3–5F', '4F', '5F'].indexOf(f);
  const order = ['尊榮', '感恩', '單賣', '公益', '網紅', 'VIP', '招待', '贈席', '年代'];
  const lo = (l: string) => { const i = order.findIndex((o) => l.includes(o)); return i < 0 ? 99 : i; };
  return [...rows.values()].filter((r) => r.total || r.done).sort((a, b) => lo(a.label) - lo(b.label) || a.label.localeCompare(b.label) || fo(a.floor) - fo(b.floor));
}

export async function getBoxCfg(db: Db): Promise<BoxCfg> {
  return getJson<BoxCfg>(db, BOX_KEY, { boxes: [], assign: {} });
}

/** 依設定把來源分到框；設定沒提到的來源用預設 */
function group(src: Src[], cfg: BoxCfg) {
  const boxOf = (s: Src) => cfg.assign[s.key] || defaultBox(s.key, s.label);
  const names = [...cfg.boxes.map((b) => b.name)];
  // 還沒存過設定：用預設順序；存過就照設定（改名後舊名字不再出現）
  for (const n of [...(cfg.boxes.length ? [] : ORDER), ...src.map(boxOf)]) if (!names.includes(n)) names.push(n);
  return names.map((name) => {
    const list = src.filter((s) => boxOf(s) === name);
    return {
      name, hidden: !!cfg.boxes.find((b) => b.name === name)?.hidden,
      total: list.reduce((a, s) => a + s.total, 0), done: list.reduce((a, s) => a + s.done, 0),
      lines: list.map((s) => ({ key: s.key, label: s.label, total: s.total, done: s.done })),
    };
  });
}

/** 應驗人數（給銷售總表對照，和看板同一套算法）：我們的票、年代、合計 */
export async function expectedTotals(db: Db) {
  const { src } = await sources(db);
  const era = src.filter((s) => s.key === 'era').reduce((a, s) => a + s.total, 0);
  const total = src.reduce((a, s) => a + s.total, 0);
  return { ours: total - era, era, total };
}

/** 看板資料（公開連結用：只有數字） */
export async function boardData(db: Db) {
  const { ev, src, ck, eraAt } = await sources(db);
  const boxes = group(src, await getBoxCfg(db)).filter((b) => !b.hidden && (b.total > 0 || b.done > 0 || ALWAYS.has(b.name)))
    .map((b) => ({ name: b.name, total: b.total, done: b.done, lines: b.lines.length > 1 ? b.lines.filter((l) => l.total || l.done).map(({ label, total, done }) => ({ label, total, done })) : [] }));
  const gates = await db.select({ id: t.gate.id, name: t.gate.name }).from(t.gate).where(eq(t.gate.eventId, ev.id)).orderBy(t.gate.sort, t.gate.id);
  return {
    event: ev.name, showAt: ev.showAt.toISOString(), at: new Date().toISOString(), eraAt: eraAt?.toISOString() ?? null,
    // 12-15：總已驗＝各來源加總（含補登驗票），不只掃描紀錄
    boxes, total: src.reduce((a, s) => a + s.total, 0), done: src.reduce((a, s) => a + s.done, 0),
    gates: [...gates.map((g) => ({ name: g.name, n: ck.filter((c) => c.gateId === g.id).length })), ...(ck.some((c) => !c.gateId) ? [{ name: '後台', n: ck.filter((c) => !c.gateId).length }] : []),
      { name: '補登驗票', n: src.reduce((a, s) => a + s.done, 0) - ck.length }].filter((g) => g.n > 0),
  };
}

export async function boardByToken(db: Db, token: string) {
  const l = await boardLink(db);
  if (!l.token || token !== l.token) throw new BookingError('LINK_NOT_FOUND', '看板連結不存在或已換新，請向主辦方索取新連結。');
  if (!l.active) throw new BookingError('LINK_DISABLED', '看板連結已停用。');
  return boardData(db);
}

/** 後台：連結＋每個來源目前歸哪一框（設定用） */
export async function boardAdminState(db: Db) {
  const { src } = await sources(db);
  const cfg = await getBoxCfg(db);
  return {
    link: await boardLink(db),
    boxes: group(src, cfg).map((b) => ({ name: b.name, hidden: b.hidden, total: b.total, done: b.done })),
    sources: src.map((s) => ({ key: s.key, label: s.label, total: s.total, done: s.done, box: cfg.assign[s.key] || defaultBox(s.key, s.label) })),
  };
}

/** 存框設定：框的順序／名稱／隱藏、每個來源算哪一框 */
export async function saveBoxCfg(db: Db, actor: string, v: BoxCfg) {
  const names = v.boxes.map((b) => b.name.trim()).filter(Boolean);
  if (new Set(names).size !== names.length) throw new BookingError('INVALID', '框的名稱不能重複');
  const clean: BoxCfg = { boxes: v.boxes.filter((b) => b.name.trim()).map((b) => ({ name: b.name.trim(), hidden: !!b.hidden })), assign: {} };
  for (const [k, n] of Object.entries(v.assign)) if (n.trim()) clean.assign[k] = n.trim();
  await putJson(db, BOX_KEY, clean);
  await db.insert(t.auditLog).values({ actor, action: 'checkin_board_boxes', target: 'checkin.boxes', detail: JSON.stringify(clean) });
  return { ok: true };
}

/** 招待類別清單（新增招待時可選；之後可再加） */
const CAT_KEY = 'vip.cats';
export const DEFAULT_CATS = ['VIP', '公益', '網紅'];
export async function getVipCats(db: Db) {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, CAT_KEY));
  const list = (r?.value ?? '').split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean);
  return list.length ? [...new Set(list)] : DEFAULT_CATS;
}
export async function setVipCats(db: Db, actor: string, text: string) {
  const list = [...new Set(text.split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean))];
  if (!list.length) throw new BookingError('INVALID', '至少要有一個類別');
  if (list.some((x) => x.length > 10)) throw new BookingError('INVALID', '類別名稱最多 10 個字');
  await db.insert(t.appSetting).values({ key: CAT_KEY, value: list.join('、') }).onConflictDoUpdate({ target: t.appSetting.key, set: { value: list.join('、') } });
  await db.insert(t.auditLog).values({ actor, action: 'vip_cats', target: CAT_KEY, detail: list.join('、') });
  return { cats: list };
}

/** 指定訂單是否都在 VIP 排（新增招待時自動帶 VIP 用） */
export async function allVipRow(db: Db, seatIds: string[]) {
  if (!seatIds.length) return false;
  const rows = await db.select({ type: t.venueSeat.seatType }).from(t.venueSeat).where(inArray(t.venueSeat.id, seatIds));
  return rows.length === seatIds.length && rows.every((r) => r.type === 'vip');
}

/**
 * 12-16：看板某一框的明細（後台）：每一席的座位、持票人、買方、電話、訂單、方案、入場時間與驗票口；
 * 三樓揪團贈席列群主；補登驗票列張數；年代只有總數（QR 沒有座位）。
 */
export async function boxDetail(db: Db, name: string) {
  const { ev, src, seatKey } = await sources(db);
  const cfg = await getBoxCfg(db);
  const keys = new Set(src.filter((s) => (cfg.assign[s.key] || defaultBox(s.key, s.label)) === name).map((s) => s.key));
  const labelOf = new Map(src.map((s) => [s.key, s.label]));
  const pairs = [...seatKey.entries()].filter(([, k]) => keys.has(k)).map(([p, k]) => { const [o, s] = p.split('|'); return { orderId: +o, seatId: s, key: k }; });
  const oids = [...new Set(pairs.map((p) => p.orderId))];
  const orders = oids.length ? await db.select({ id: t.orders.id, no: t.orders.orderNo, name: t.orders.buyerName, phone: t.orders.buyerPhone, email: t.orders.buyerEmail })
    .from(t.orders).where(inArray(t.orders.id, oids)) : [];
  const os = oids.length ? await db.select({ orderId: t.orderSeat.orderId, seatId: t.orderSeat.seatId, holder: t.orderSeat.holderName, row: t.venueSeat.rowNo, seat: t.venueSeat.seatNo, type: t.venueSeat.seatType, floor: t.venueSeat.floor })
    .from(t.orderSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.orderSeat.seatId)).where(inArray(t.orderSeat.orderId, oids)) : [];
  const ck = await db.select({ orderId: t.checkin.orderId, seatId: t.checkin.seatId, serial: t.checkin.serial, at: t.checkin.at, gateId: t.checkin.gateId }).from(t.checkin).where(eq(t.checkin.eventId, ev.id));
  const gates = await db.select({ id: t.gate.id, name: t.gate.name }).from(t.gate).where(eq(t.gate.eventId, ev.id));
  const gname = (id: number | null) => (id ? gates.find((g) => g.id === id)?.name ?? '' : '後台');
  const rows = pairs.map((p) => {
    const o = orders.find((x) => x.id === p.orderId);
    const s = os.find((x) => x.orderId === p.orderId && x.seatId === p.seatId);
    const c = ck.find((x) => x.orderId === p.orderId && x.seatId === p.seatId);
    return {
      floor: s?.floor ?? '', seat: s ? `${s.row ?? ''} 排 ${s.seat} 號` : p.seatId, row: s?.row ?? 0, no: +(s?.seat ?? 0),
      holder: s?.holder ?? '', buyer: o?.name ?? '', phone: o?.phone ?? '', email: o?.email ?? '', orderNo: o?.no ?? '', plan: labelOf.get(p.key) ?? '',
      at: c?.at.toISOString() ?? null, gate: c ? gname(c.gateId) : '',
    };
  }).sort((a, b) => a.floor.localeCompare(b.floor) || a.row - b.row || a.no - b.no);
  // 三樓揪團贈席
  if (keys.has('gift3f') || keys.has('gift3fp')) {
    for (const g of await giftCheckRows(db, ev.id)) {
      const k = g.serial ? 'gift3f' : 'gift3fp';
      if (!keys.has(k)) continue;
      const c = ck.find((x) => x.serial === (g.serial || giftPaperSerial(g.no)));
      rows.push({ floor: '3F', seat: g.label, row: 0, no: 0, holder: g.holderName, buyer: `群主 ${g.headName}`, phone: g.headPhone, email: '', orderNo: g.group,
        plan: g.serial ? '揪團贈席（QR）' : '揪團贈席（紙本）', at: c?.at.toISOString() ?? null, gate: c ? gname(c.gateId) : '' });
    }
  }
  const m = await import('./eraManual');
  const manual = (await m.listEraManual(db)).filter((x) => (m.kindOf(x) === 'era' ? keys.has('era') : keys.has(`manual:${m.boxOf(x.box, x.floor)}`)));
  const era = keys.has('era') ? src.find((s) => s.key === 'era') : undefined;
  return { name, rows, manual, era: era ? { total: era.total, done: era.done } : null };
}
