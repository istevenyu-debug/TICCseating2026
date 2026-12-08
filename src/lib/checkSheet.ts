/**
 * 驗票打勾圖（11/20）：依 TICC 座位實際位置畫圖，門口人工打勾用。
 * 2M、3F 共 8 張（另加 4F、5F 各 5 張，見下）：2M 第 1–3 排（直印，左／中／右區由上而下）；2M 第 4–12 排 各區一張（左側、左、中、右、右側）；三樓銀區極左、極右各一張（直印，揪團贈席）。
 * 只有持本系統 QR 的座位有 ☐（已入場的印 ✓）；同一位買方（三樓：同一群）相鄰的座位框成一組、標一個名字。
 */
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { ticketData } from './admin';
import { giftCheckRows } from './joinGift';
import { eraFloorOf } from './eraQr';

type Kind = 'qr' | 'paper' | 'none';
export interface SheetSeat { id: string; x: number; y: number; rowNo: number | null; seatNo: string; block: string; kind: Kind; key: string; name: string; entered: boolean }
export interface Sheet { key: string; title: string; orient: 'land' | 'port'; stack: boolean; seats: SheetSeat[]; minX: number; maxX: number; qr: number; entered: number; era?: { at: string | null } }

/**
 * 12-08：4F、5F 紙本驗票（年代票）。系統沒有 4F／5F 座位圖，照年代售出明細的「排、號」排位置：
 * TICC 編號＝1 號在中間，單號往左、雙號往右。每層分 5 張：左側區（35 以上單號）、左區（11–33 單號）、中區（1–10）、右區（12–34 雙號）、右側區（36 以上雙號）。
 * 年代賣出的座位印△（入場後打勾）；沒賣的也印格子＋座號（灰底，12-09）；同一張年代訂單相鄰的框起來、標訂單末 4 碼。年代 QR 不含座位，所以不印「列印時已入場」。
 */
const ERA_BLOCKS: { b: string; name: string; has: (n: number) => boolean; x: (n: number) => number }[] = [
  { b: 'L2', name: '左側區（35 號以上單號）', has: (n) => n % 2 === 1 && n >= 35, x: (n) => 200 - (n - 35) / 2 },
  { b: 'L1', name: '左區（11–33 單號）', has: (n) => n % 2 === 1 && n >= 11 && n <= 33, x: (n) => 300 + (33 - n) / 2 },
  { b: 'C0', name: '中區（1–10 號）', has: (n) => n >= 1 && n <= 10, x: (n) => 400 + [9, 7, 5, 3, 1, 2, 4, 6, 8, 10].indexOf(n) },
  { b: 'R1', name: '右區（12–34 雙號）', has: (n) => n % 2 === 0 && n >= 12 && n <= 34, x: (n) => 500 + (n - 12) / 2 },
  { b: 'R2', name: '右側區（36 號以上雙號）', has: (n) => n % 2 === 0 && n >= 36, x: (n) => 600 + (n - 36) / 2 },
];
async function eraSheets(db: Db, eventId: number): Promise<Sheet[]> {
  const rows = await db.select().from(t.joinEraTicket).where(and(eq(t.joinEraTicket.eventId, eventId), eq(t.joinEraTicket.status, 'sold')));
  const at = rows.reduce<Date | null>((a, x) => (!a || x.updatedAt > a ? x.updatedAt : a), null);
  const num = (v: string) => { const m = v.match(/\d+/); return m ? +m[0] : NaN; };
  const out: Sheet[] = [];
  // 12-09：沒賣的座位也要印格子＋座號（灰底、不打勾）。系統沒有 4F／5F 座位圖，
  // 每排每區的範圍＝這區起始號到「這排在這區出現過的最大號」（含已退的票）；這排這區一張都沒有就用最近一排的。
  const everAll = await db.select({ floor: t.joinEraTicket.floor, rowNo: t.joinEraTicket.rowNo, seatNo: t.joinEraTicket.seatNo }).from(t.joinEraTicket).where(eq(t.joinEraTicket.eventId, eventId));
  for (const fl of ['4F', '5F']) {
    const ok = (r: { floor: string; rowNo: string; seatNo: string }) => eraFloorOf(r.floor) === fl && Number.isFinite(num(r.rowNo)) && Number.isFinite(num(r.seatNo)) && !/輪椅/.test(r.floor + r.seatNo);
    const mine = rows.filter(ok);
    const ever = everAll.filter(ok);
    const allRows = [...new Set(ever.map((r) => num(r.rowNo)))].sort((a, b) => a - b);
    for (const eb of ERA_BLOCKS) {
      const seats: SheetSeat[] = mine.filter((r) => eb.has(num(r.seatNo))).map((r) => ({
        id: `${fl}-${num(r.rowNo)}-${num(r.seatNo)}`, x: eb.x(num(r.seatNo)), y: num(r.rowNo), rowNo: num(r.rowNo), seatNo: String(num(r.seatNo)), block: eb.b,
        kind: 'qr' as Kind, key: `e${r.orderNo}`, name: `…${r.orderNo.slice(-4)}`, entered: false,
      }));
      const seen = new Map<number, number>(); // 排 → 這區最大號
      for (const r of ever) if (eb.has(num(r.seatNo))) seen.set(num(r.rowNo), Math.max(seen.get(num(r.rowNo)) ?? 0, num(r.seatNo)));
      if (!seen.size) continue;
      const start = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 35, 36].find((n) => eb.has(n))!;
      const have = new Set(seats.map((x) => x.id));
      for (const rn of allRows) {
        const near = [...seen.keys()].sort((a, b) => Math.abs(a - rn) - Math.abs(b - rn) || a - b)[0];
        const max = seen.get(rn) ?? seen.get(near)!;
        for (let n = start; n <= max; n++) {
          if (!eb.has(n) || have.has(`${fl}-${rn}-${n}`)) continue;
          seats.push({ id: `${fl}-${rn}-${n}`, x: eb.x(n), y: rn, rowNo: rn, seatNo: String(n), block: eb.b, kind: 'none', key: '', name: '', entered: false });
        }
      }
      if (!seats.some((x) => x.kind === 'qr')) continue;
      out.push({ key: `${fl.toLowerCase()}-${eb.b}`, title: `${fl}・${eb.name}`, orient: 'port', stack: false, seats,
        minX: Math.min(...seats.map((s) => s.x)), maxX: Math.max(...seats.map((s) => s.x)), qr: seats.filter((x) => x.kind === 'qr').length, entered: 0, era: { at: at ? at.toISOString() : null } });
    }
  }
  return out;
}

const BLOCK_NAME: Record<string, string> = { L2: '左側區', L1: '左區', C0: '中區', R1: '右區', R2: '右側區' };

export async function checkSheets(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  const seats = await db.select().from(t.venueSeat);
  const info = new Map<string, { kind: Kind; key: string; name: string; entered: boolean }>();
  const used = new Set((await db.select({ serial: t.checkin.serial }).from(t.checkin).where(eq(t.checkin.eventId, ev.id))).map((r) => r.serial));

  // 2M：已付款訂單（含招待、買五送一、刷卡）＝本系統 QR
  const paid = await db.select({ id: t.orders.id, buyer: t.orders.buyerName }).from(t.orders).where(and(eq(t.orders.eventId, ev.id), eq(t.orders.status, 'paid')));
  const { tickets } = await ticketData(db, paid.map((o) => o.id));
  for (const tk of tickets) {
    info.set(tk.seatId, { kind: 'qr', key: `o${tk.orderId}`, name: paid.find((o) => o.id === tk.orderId)?.buyer ?? '', entered: used.has(tk.serial) });
  }
  // 三樓：揪團贈席（選 QR 的有 ☐；紙本的標「紙」）
  const byCode = new Map(seats.map((s) => [s.code, s.id]));
  for (const g of await giftCheckRows(db, ev.id)) {
    const id = byCode.get(g.code);
    if (!id) continue;
    info.set(id, { kind: g.serial ? 'qr' : g.paper && g.paper !== '尚未選擇' ? 'paper' : 'none', key: `g${g.group}`, name: g.group, entered: !!g.serial && used.has(g.serial) });
  }

  const mk = (key: string, title: string, pick: (s: typeof seats[number]) => boolean, orient: 'land' | 'port' = 'land', stack = false): Sheet => {
    const list = seats.filter(pick).map((s) => {
      const i = info.get(s.id);
      return { id: s.id, x: s.x, y: s.y, rowNo: s.rowNo, seatNo: s.seatNo, block: s.block, kind: i?.kind ?? 'none', key: i?.key ?? '', name: i?.name ?? '', entered: i?.entered ?? false } as SheetSeat;
    });
    return {
      key, title, orient, stack, seats: list, minX: Math.min(...list.map((s) => s.x)), maxX: Math.max(...list.map((s) => s.x)),
      qr: list.filter((s) => s.kind === 'qr').length, entered: list.filter((s) => s.kind === 'qr' && s.entered).length,
    };
  };
  const front = (s: typeof seats[number]) => s.floor === '2M' && s.y <= 4 && (s.block === 'L1' || s.block === 'C0' || s.block === 'R1');
  const sheets: Sheet[] = [mk('2m-1', '2M 第 1–3 排（含 VIP 排）', front, 'port', true)];
  for (const b of ['L2', 'L1', 'C0', 'R1', 'R2']) sheets.push(mk(`2m-${b}`, `2M 第 4–12 排・${BLOCK_NAME[b]}`, (s) => s.floor === '2M' && s.block === b && !front(s)));
  sheets.push(mk('3f-L2', '三樓銀區・極左（左側區）', (s) => s.floor === '3F' && s.block === 'L2', 'port'));
  sheets.push(mk('3f-R2', '三樓銀區・極右（右側區）', (s) => s.floor === '3F' && s.block === 'R2', 'port'));
  sheets.push(...(await eraSheets(db, ev.id)));
  return { event: { name: ev.name, showAt: ev.showAt.toISOString() }, sheets: sheets.filter((s) => s.seats.length) };
}
