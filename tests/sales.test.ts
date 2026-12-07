import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { ensureFloor3 } from '@/lib/floor';
import { presetFloor3 } from '@/lib/join';
import { uploadEra } from '@/lib/joinQueue';
import { hallKey, salesOverview, setCaps } from '@/lib/sales';
import * as A from '@/lib/admin';
import { createVip } from '@/lib/vip';
import { and, sql } from 'drizzle-orm';

describe('全場銷售總覽（依 TICC 座位圖）', () => {
  it('年代樓層寫法都對得到；6 樓、B 排＝包廂', () => {
    expect(['4F', '4樓', '４樓', '四樓', '5F'].map((f) => hallKey(f, '30'))).toEqual(['4F', '4F', '4F', '4F', '5F']);
    expect([hallKey('6F', 'B31'), hallKey('5F', 'B22'), hallKey('包廂', '1'), hallKey('3樓', '13')]).toEqual(['包廂', '包廂', '包廂', '3F']);
  });
  it('名單沒有包廂票就不列包廂', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    expect((await salesOverview(db))!.hall.map((h) => h.key)).toEqual(['2M', '3F', '3F側', '4F', '5F']);
  });
  it('2M、3F 中間／兩側、4F、5F、包廂；總席數預設、可改', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    await presetFloor3(db, '網管', 'side');
    await presetFloor3(db, '網管', 'middle');
    const mid = (await db.select({ id: t.venueSeat.id, block: t.venueSeat.block }).from(t.venueSeat).where(eq(t.venueSeat.floor, '3F'))).filter((s) => !['L2', 'R2'].includes(s.block));
    const tk = (i: number, floor: string, row: string, seat: string, price: number, status: 'sold' | 'refunded' = 'sold') => ({ ticketNo: `T${i}`, orderNo: `O${i}`, floor, row, seat, price, status, soldAt: null });
    const [r0, s0] = mid[0].id.split('-');
    await uploadEra(db, '網管', [{ orderNo: 'O1', qty: 1, status: 'sold' }], new Date(), '', [
      tk(1, '3F', r0, s0, 3000), tk(2, '4樓', '30', '1', 2000), tk(3, '4樓', '30', '2', 1500), tk(4, '5F', '45', '1', 1200, 'refunded'), tk(5, '6F', 'B31', '1', 800),
    ]);
    const s = (await salesOverview(db))!;
    const row = (k: string) => s.hall.find((h) => h.key === k)!;
    expect([row('3F').total, row('3F').sold, row('3F').left]).toEqual([510, 1, 509]);
    expect([row('3F側').total, row('3F側').left]).toEqual([214, 214]);
    expect([row('4F').total, row('4F').sold, row('4F').left, row('4F').prices]).toEqual([748, 2, 746, [{ price: 2000, n: 1 }, { price: 1500, n: 1 }]]);
    expect([row('5F').sold, row('5F').refunded, row('5F').left]).toEqual([0, 1, 686]);
    expect([row('包廂').total, row('包廂').sold]).toEqual([480, 1]);
    expect(s.hallSum.total).toBe(row('2M').total + 510 + 214 + 748 + 686 + 480); // 名單有包廂票才列包廂
    // 對帳（12-07）：包廂 1 張樓層看不出 3–5 樓 → 已售有、應入場沒有；合計和上面一致
    const rc = s.recon;
    expect([rc.sumSold, rc.sumExp]).toEqual([s.hallSum.sold, s.expected.total]);
    expect(rc.rows.find((x) => x.area.startsWith('年代 其他'))).toMatchObject({ sold: 1, expected: 0 });
    expect(rc.rows.find((x) => x.area === '年代 3F 中間')).toMatchObject({ sold: 1, expected: 1, items: [] });
    await setCaps(db, '網管', { '4F': 700 });
    expect((await salesOverview(db))!.hall.find((h) => h.key === '4F')!.left).toBe(698);
  });
  it('2M 依組合方案：招待佔掉一組看得出來（34→33 這種）', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    const zones = await db.select().from(t.priceZone).where(eq(t.priceZone.eventId, ev.id));
    const zA = zones.find((z) => z.name === 'A區')!.id, zB = zones.find((z) => z.name === 'B區')!.id;
    const c = await A.createCombo(db, 'admin');
    await A.updateCombo(db, 'admin', c.id, { name: '尊榮席', price: 9000, items: [{ zoneId: zA, qty: 1 }, { zoneId: zB, qty: 2 }] });
    const seatsOf = async (z: number, k: number) => (await db.select({ id: t.eventSeat.seatId }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
      .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.eventSeat.zoneId, z), eq(t.eventSeat.status, 'free'), eq(t.venueSeat.seatType, 'normal'), sql`coalesce(${t.eventSeat.bundle}, '') = ''`))).slice(0, k).map((x) => x.id);
    const before = (await salesOverview(db))!.twoM.plans.find((p) => p.name === '尊榮席')!;
    await createVip(db, 'admin', { name: '貴賓', phone: '0912345678', email: 'v@example.com', seatIds: [...await seatsOf(zA, 1), ...await seatsOf(zB, 2)], mode: 'none' as never });
    const after = (await salesOverview(db))!;
    const p = after.twoM.plans.find((x) => x.name === '尊榮席')!;
    expect(p.size).toBe(3);
    expect(p.vip).toBe(1);
    expect(p.left).toBe(before.left - 1);
    expect(after.twoM.vipSeats).toBe(3);
  });
  it('2M、3F 兩側：劃了位就算已售（沒填名也算，12-06）；器材位算已售；保留空位、沒劃位的志工席算未售', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    await presetFloor3(db, '網管', 'side');
    const free2M = (await db.select({ id: t.eventSeat.seatId }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
      .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, '2M'), eq(t.eventSeat.status, 'free'), eq(t.venueSeat.seatType, 'normal')))).map((x) => x.id);
    const base = (await salesOverview(db))!.hall.find((h) => h.key === '2M')!;
    expect(base.sold).toBe(0);
    // 有名字 1 席、沒名字（待定）2 席
    await createVip(db, 'admin', { name: '王大明', phone: '0912345678', email: 'a@example.com', seatIds: free2M.slice(0, 1), mode: 'none' as never, cat: 'VIP' });
    await createVip(db, 'admin', { name: '某單位', phone: '0912345678', email: 'b@example.com', seatIds: free2M.slice(1, 3), mode: 'none' as never, cat: '公益', holders: ['待定', '-'] });
    // 器材位：一席改成「保留：攝影」
    const [photo] = await db.insert(t.seatUsage).values({ eventId: ev.id, code: 'hold-photo', name: '保留：攝影', sellable: false }).returning();
    await db.update(t.eventSeat).set({ usageId: photo.id }).where(and(eq(t.eventSeat.eventId, ev.id), eq(t.eventSeat.seatId, free2M[5])));
    // 3F 兩側：一席志工、一席器材
    const side = (await db.select({ id: t.venueSeat.id, block: t.venueSeat.block }).from(t.venueSeat).where(eq(t.venueSeat.floor, '3F'))).filter((x) => ['L2', 'R2'].includes(x.block));
    const [vol] = await db.select().from(t.seatUsage).where(and(eq(t.seatUsage.eventId, ev.id), eq(t.seatUsage.code, 'join-vol')));
    await db.update(t.eventSeat).set({ usageId: vol.id }).where(and(eq(t.eventSeat.eventId, ev.id), eq(t.eventSeat.seatId, side[0].id)));
    await db.update(t.eventSeat).set({ usageId: photo.id }).where(and(eq(t.eventSeat.eventId, ev.id), eq(t.eventSeat.seatId, side[1].id)));
    // 一般買方：把 VIP 訂單改成付費訂單的樣子，持票人「王小明02」、空白都算已售
    const pv = await createVip(db, 'admin', { name: '王小明', phone: '0912345678', email: 'c@example.com', seatIds: free2M.slice(6, 8), mode: 'none' as never, holders: ['王小明02', '-'] });
    await db.update(t.orders).set({ vip: false }).where(eq(t.orders.id, pv.orderId));
    const s = (await salesOverview(db))!;
    const m = s.hall.find((h) => h.key === '2M')!;
    expect([m.sold, m.left]).toEqual([6, m.total - 6]); // 王大明＋公益 2（未填名）＋器材＋一般買方 2 席
    expect(m.note).toContain('器材 1（算已售）');
    expect(m.note).toContain('已劃位未填名 2（算已售）');
    const sd = s.hall.find((h) => h.key === '3F側')!;
    expect([sd.total, sd.sold, sd.left]).toEqual([214, 1, 213]); // 只有器材算；志工席沒名字＝未售
    expect(sd.note).toContain('志工席位置 1 席（志工已填名 0）');
    // 應入場＝驗票看板應驗：VIP 1＋公益 2（未填名也要入場）＋一般買方 2，器材不算
    const { boardData } = await import('@/lib/checkinBoard');
    expect(s.expected.total).toBe((await boardData(db)).total);
    expect([s.expected.ours, s.expected.gear, s.expected.noname]).toEqual([5, 2, 2]);
    { const z = (await salesOverview(db))!; expect([z.recon.sumSold, z.recon.sumExp]).toEqual([z.hallSum.sold, z.expected.total]); }
  });
});

describe('三樓兩側的年代貴賓券不算年代（12-05）', () => {
  it('年代名單裡三樓兩側（0 元貴賓券）不算進年代：銷售總表年代統計、應入場、驗票看板年代框都不重複', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    await presetFloor3(db, '網管', 'side');
    await presetFloor3(db, '網管', 'middle');
    const side = (await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'L2'))).limit(1))[0].id;
    const mid = (await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'C0'))).limit(1))[0].id;
    const [sr, ss] = side.split('-'), [mr, ms] = mid.split('-');
    await db.insert(t.joinEraTicket).values([
      { eventId: ev.id, ticketNo: 'E1-1', orderNo: 'E1', floor: '3樓', rowNo: `${sr}排`, seatNo: `${ss}號`, price: 0, status: 'sold' },
      { eventId: ev.id, ticketNo: 'E2-1', orderNo: 'E2', floor: '3樓', rowNo: `${mr}排`, seatNo: `${ms}號`, price: 2550, status: 'sold' },
      { eventId: ev.id, ticketNo: 'E3-1', orderNo: 'E3', floor: '4樓', rowNo: '30排', seatNo: '5號', price: 1000, status: 'sold' },
    ]);
    const s = (await salesOverview(db))!;
    expect(s.era.sold).toBe(2);
    expect(s.hall.find((h) => h.key === '3F')!.prices).toEqual([{ price: 2550, n: 1 }]); // 0 元×1（兩側）不見了
    const { boardData } = await import('@/lib/checkinBoard');
    const b = await boardData(db);
    expect(b.boxes.find((x) => x.name === '年代')!.total).toBe(2);
    expect(s.expected.era).toBe(2);
  });

  it('12-07：年代新名單沒有的舊票改已退（不再算已售、應入場）；輪椅席算應入場、總席數＝賣出張數', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    const tk = (i: number, floor: string, row: string, seat: string) => ({ ticketNo: `T${i}`, orderNo: `O${i}`, floor, row, seat, price: 2000, status: 'sold' as const, soldAt: null });
    const all = Array.from({ length: 20 }, (_, i) => tk(i, '4樓', '30', String(i + 1)));
    await uploadEra(db, '網管', [{ orderNo: 'O1', qty: 1, status: 'sold' }], new Date(), '', [...all, tk(99, '輪椅席', '', '')]);
    let s = (await salesOverview(db))!;
    expect([s.expected.era, s.hall.find((h) => h.key === '4F')!.sold]).toEqual([21, 20]);
    const wc = s.hall.find((h) => h.key === '輪椅席')!;
    expect([wc.total, wc.sold, wc.left]).toEqual([1, 1, 0]);
    expect(s.hallSum.sold + s.hallSum.left).toBe(s.hallSum.total);
    // 第二次：T0 退票（名單上消失）
    const r = await uploadEra(db, '網管', [{ orderNo: 'O1', qty: 1, status: 'sold' }], new Date(), '', [...all.slice(1), tk(99, '輪椅席', '', '')]);
    expect(r.ticketsGone).toBe(1);
    s = (await salesOverview(db))!;
    expect([s.expected.era, s.hall.find((h) => h.key === '4F')!.sold]).toEqual([20, 19]);
    // 只匯出部分（不到 9 成）：不動
    const r2 = await uploadEra(db, '網管', [{ orderNo: 'O1', qty: 1, status: 'sold' }], new Date(), '', all.slice(1, 5));
    expect(r2.ticketsGone).toBe(-1);
    expect((await salesOverview(db))!.expected.era).toBe(20);
  });
});
