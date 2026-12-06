import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { createVip } from '@/lib/vip';
import { lookupQr } from '@/lib/qrLookup';
import { qrSecret, readQr } from '@/lib/qr';

describe('後台查 QR（12-07）', () => {
  it('打姓名、手機、訂單編號都查得到，給可掃的 QR；不寄信、記紀錄', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T18:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    const free = (await db.select({ id: t.eventSeat.seatId }).from(t.eventSeat).innerJoin(t.venueSeat, eq(t.venueSeat.id, t.eventSeat.seatId))
      .where(and(eq(t.eventSeat.eventId, ev.id), eq(t.venueSeat.floor, '2M'), eq(t.eventSeat.status, 'free'), eq(t.venueSeat.seatType, 'normal')))).map((x) => x.id);
    await createVip(db, 'admin', { name: '林小華', phone: '0933111222', email: 'a@example.com', seatIds: free.slice(0, 2), mode: 'none' as never, cat: '公益', holders: ['林小華', '-'] });
    const before = (await db.select().from(t.notification)).length;
    const byName = await lookupQr(db, '管理員', '林小華');
    expect(byName.length).toBe(2);
    expect(byName[0]).toMatchObject({ plan: '公益', buyer: '林小華', phone: '0933111222' });
    expect(byName[0].value.startsWith(`TICC|${byName[0].serial}|`)).toBe(true);
    expect((await lookupQr(db, '管理員', '0933-111')).length).toBe(2);
    expect((await lookupQr(db, '管理員', byName[0].serial.split('-').slice(0, 2).join('-'))).length).toBe(2);
    expect(await lookupQr(db, '管理員', '沒這人')).toEqual([]);
    expect((await db.select().from(t.notification)).length).toBe(before);
    expect((await db.select().from(t.auditLog).where(eq(t.auditLog.action, 'qr_lookup'))).length).toBe(4);
    expect(readQr(await qrSecret(db), byName[0].value)).toEqual({ serial: byName[0].serial });
  });
});
