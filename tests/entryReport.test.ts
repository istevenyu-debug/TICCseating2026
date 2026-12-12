import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { createVip } from '@/lib/vip';
import { entryReport } from '@/lib/checkinBoard';
import { createGates, listGates, scan } from '@/lib/ticket';
import { setLiveAt } from '@/lib/practice';
import { lookupQr } from '@/lib/qrLookup';
import { ensureFloor3 } from '@/lib/floor';

describe('入場統計：每種票、每層樓（12-12）', () => {
  it('公益 2M、3F 分開算應入場／已入場', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T18:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await setLiveAt(db, 'test', '2020-01-01T00:00:00Z');
    await ensureFloor3(db);
    const free = async (fl: string) => (await db.select({ id: t.eventSeat.seatId }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
      .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, fl), eq(t.eventSeat.status, 'free')))).map((x) => x.id);
    await createVip(db, 'admin', { name: '甲', phone: '0911000001', email: 'a@example.com', seatIds: (await free('2M')).slice(0, 3), mode: 'none' as never, cat: '公益', holders: ['甲', '乙', '丙'] });
    await createVip(db, 'admin', { name: '丁', phone: '0911000002', email: 'b@example.com', seatIds: (await free('3F')).slice(0, 2), mode: 'none' as never, cat: '公益', holders: ['丁', '戊'] });
    await createGates(db, 'admin', ['2F-A']);
    const g = (await listGates(db))[0];
    const q = await lookupQr(db, 'x', '0911000001');
    await scan(db, g.token, { qr: q[0].value });
    await scan(db, g.token, { qr: q[1].value });
    const r = await entryReport(db);
    expect(r.filter((x) => x.label === '公益').map((x) => [x.floor, x.total, x.done])).toEqual([['2M', 3, 2], ['3F', 2, 0]]);
  });
});
