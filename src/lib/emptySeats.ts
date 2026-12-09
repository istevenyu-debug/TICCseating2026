/**
 * 空位（臨時安置）（12-09 使用者）：驗票 APP 看得到三、四、五樓哪些位子空著，可以臨時安置。
 * - 3F 兩側：本系統座位圖上空著的（不含器材位）。
 * - 3F 中間：年代賣的區，年代售出明細沒有這一席＝空位。
 * - 4F、5F：同驗票打勾圖的△（照 TICC 座位示意圖，年代售出明細沒有的座位）。
 * 年代現場還在賣：以「年代名單上傳時間」為準，安置前請先看一眼座位上有沒有人。
 */
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { eraSheets } from './checkSheet';
import { eraFloorOf } from './eraQr';
import { isGearUsage } from './gear';
import { BLOCK_NAME, type Block } from './layout';

type Area = { name: string; rows: { row: number; seats: string[] }[]; n: number };
const group = (name: string, xs: { row: number; seat: number; x: number }[]): Area => {
  const rows = [...new Set(xs.map((s) => s.row))].sort((a, b) => a - b)
    .map((row) => ({ row, seats: xs.filter((s) => s.row === row).sort((a, b) => a.x - b.x).map((s) => String(s.seat)) }));
  return { name, rows, n: xs.length };
};

export async function emptySeats(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  const era = await db.select().from(t.joinEraTicket).where(and(eq(t.joinEraTicket.eventId, ev.id), eq(t.joinEraTicket.status, 'sold')));
  const at = era.reduce<Date | null>((a, x) => (!a || x.updatedAt > a ? x.updatedAt : a), null);
  const num = (v: string) => { const m = v.match(/\d+/); return m ? +m[0] : NaN; };
  const eraTaken = new Set(era.filter((x) => eraFloorOf(x.floor) === '3F').map((x) => `${num(x.rowNo)}-${num(x.seatNo)}`));

  const rows = await db.select({ id: t.venueSeat.id, block: t.venueSeat.block, rowNo: t.venueSeat.rowNo, seatNo: t.venueSeat.seatNo, x: t.venueSeat.x, y: t.venueSeat.y,
    status: t.eventSeat.status, ucode: t.seatUsage.code, uname: t.seatUsage.name })
    .from(t.venueSeat).innerJoin(t.eventSeat, and(eq(t.eventSeat.seatId, t.venueSeat.id), eq(t.eventSeat.eventId, ev.id)))
    .leftJoin(t.seatUsage, eq(t.seatUsage.id, t.eventSeat.usageId)).where(eq(t.venueSeat.floor, '3F'));
  const f3: Area[] = [];
  for (const b of ['L2', 'L1', 'C0', 'R1', 'R2'] as Block[]) {
    const side = b === 'L2' || b === 'R2';
    const xs = rows.filter((r) => r.block === b && r.rowNo !== null).filter((r) => {
      if (r.ucode && isGearUsage({ code: r.ucode, name: r.uname ?? '' })) return false;
      if (side) return r.status === 'free' && r.ucode !== 'join-gift';
      return !eraTaken.has(`${r.rowNo}-${Number(r.seatNo)}`) && r.status === 'free';
    }).map((r) => ({ row: r.rowNo!, seat: Number(r.seatNo), x: r.x }));
    if (xs.length) f3.push(group(`${BLOCK_NAME[b]}${side ? '（我們的）' : '（年代）'}`, xs));
  }
  const floors = [{ floor: '3F', areas: f3 }];
  const sheets = await eraSheets(db, ev.id);
  for (const fl of ['4F', '5F']) {
    const areas = sheets.filter((s) => s.key.startsWith(fl.toLowerCase())).map((s) =>
      group(s.title.replace(`${fl}・`, ''), s.seats.filter((x) => x.kind === 'none').map((x) => ({ row: x.rowNo!, seat: Number(x.seatNo), x: x.x }))))
      .filter((a) => a.n);
    floors.push({ floor: fl, areas });
  }
  return { at: at ? at.toISOString() : null, floors: floors.map((f) => ({ ...f, n: f.areas.reduce((a, x) => a + x.n, 0) })) };
}
