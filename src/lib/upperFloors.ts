/**
 * 12-15 使用者：現金購票補 4F、5F 劃位（活動後補登帳務；4F 有 3 席公益）。
 * 4F／5F 座位照 TICC 座位示意圖（驗票打勾圖同一份），只給現金購票用：
 * 票種 open=false（買方頁面不會出現），年代售出名單上的座位不能劃（動態對照，不改座位狀態）。
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { UPPER } from './checkSheet';

export const UPPER_FLOORS = ['4F', '5F'] as const;
const C10 = [9, 7, 5, 3, 1, 2, 4, 6, 8, 10];
/** 位置：左側區（大號在外）→ 左區（33→11）→ 中區 → 右區（12→34）→ 右側區（小號在內） */
const xOf = (b: string, n: number) => b === 'L2' ? 20 - (n - 35) / 2 : b === 'L1' ? 22 + (33 - n) / 2 : b === 'C0' ? 35 + C10.indexOf(n) : b === 'R1' ? 46 + (n - 12) / 2 : 59 + (n - 36) / 2;
const SECTION: Record<string, string> = { L2: 'WL', L1: 'L', C0: 'C', R1: 'R', R2: 'WR' };

export function buildUpperSeats() {
  const out: { id: string; section: string; rowNo: number; seatNo: string; seatType: string; block: string; code: string; x: number; y: number; floor: string; entrance: string }[] = [];
  for (const fl of UPPER_FLOORS) {
    const base = fl === '4F' ? 27 : 41;
    for (const [r, blocks] of Object.entries(UPPER[fl])) {
      const row = +r;
      for (const b of ['L2', 'L1', 'C0', 'R1', 'R2'] as const) for (const n of blocks[b] ?? []) {
        out.push({ id: `${row}-${n}`, section: SECTION[b], rowNo: row, seatNo: String(n), seatType: 'normal', block: b,
          code: `${String(row).padStart(2, '0')}-${String(n).padStart(2, '0')}-${b}`, x: Math.round(xOf(b, n)) - 8, y: row - base, floor: fl, entrance: `${fl} 入口` });
      }
    }
  }
  return out;
}

/** 建 4F／5F 座位（只做一次）：座位、現金用票種（不公開）、場次座位 */
export async function ensureUpper(db: Db) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.venueSeat).where(eq(t.venueSeat.floor, '4F'));
  const seats = buildUpperSeats();
  if (!n) await db.insert(t.venueSeat).values(seats).onConflictDoNothing();
  const events = await db.select({ id: t.event.id }).from(t.event);
  for (const ev of events) {
    for (const fl of UPPER_FLOORS) {
      const [{ c }] = await db.select({ c: sql<number>`count(*)::int` }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
        .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, fl)));
      if (c) continue;
      let [z] = await db.select().from(t.priceZone).where(and(eq(t.priceZone.eventId, ev.id), eq(t.priceZone.floor, fl)));
      if (!z) {
        const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${t.priceZone.sort}), 0)::int` }).from(t.priceZone).where(eq(t.priceZone.eventId, ev.id));
        [z] = await db.insert(t.priceZone).values({ eventId: ev.id, name: `${fl} 現金`, color: fl === '4F' ? '#c8e6c9' : '#d1c4e9', price: 0, open: false, sort: max + 1, floor: fl }).returning();
      }
      const [usage] = await db.select().from(t.seatUsage).where(and(eq(t.seatUsage.eventId, ev.id), eq(t.seatUsage.sellable, true))).orderBy(t.seatUsage.id).limit(1);
      if (!usage) continue;
      await db.insert(t.eventSeat).values(seats.filter((s) => s.floor === fl).map((s) => ({ eventId: ev.id, seatId: s.id, zoneId: z.id, usageId: usage.id }))).onConflictDoNothing();
    }
  }
}

/** 年代售出名單上的 4F／5F 座位 id（排-號；各樓排號不重複） */
export async function eraTakenIds(db: Db, eventId: number) {
  const num = (v: string) => { const m = v.match(/\d+/); return m ? +m[0] : NaN; };
  const rows = await db.select({ r: t.joinEraTicket.rowNo, s: t.joinEraTicket.seatNo }).from(t.joinEraTicket)
    .where(and(eq(t.joinEraTicket.eventId, eventId), eq(t.joinEraTicket.status, 'sold')));
  return new Set(rows.map((x) => `${num(x.r)}-${num(x.s)}`).filter((k) => !k.includes('NaN')).filter((k) => +k.split('-')[0] >= 28));
}
