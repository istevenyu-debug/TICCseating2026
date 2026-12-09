import { describe, expect, it } from 'vitest';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { createGates, listGates, scan, checkinSummary } from '@/lib/ticket';
import { setLiveAt } from '@/lib/practice';

describe('年代紙本掃不出來：打排號入場（12-09）', () => {
  it('名單有的座位可入場、同一席只算一次、名單沒有的無效；計入年代與紙本', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T18:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await setLiveAt(db, 'test', '2020-01-01T00:00:00Z');
    await db.insert(t.joinEraTicket).values({ eventId: ev.id, ticketNo: 'ER1-1', orderNo: 'ER1', floor: '4樓', rowNo: '35排', seatNo: '12號', status: 'sold' });
    await createGates(db, 'admin', ['4F左-A']);
    const g = (await listGates(db)).find((x) => x.name === '4F左-A')!;
    expect(await scan(db, g.token, { eraSeat: '35-12' })).toMatchObject({ result: 'ok', label: '年代紙本票 4F 35 排 12 號', isEra: true });
    expect(await scan(db, g.token, { eraSeat: '35排12號' })).toMatchObject({ result: 'used' });
    expect(await scan(db, g.token, { eraSeat: '35-14' })).toMatchObject({ result: 'invalid', reason: expect.stringContaining('查無') });
    expect(await scan(db, g.token, { eraSeat: 'abc' })).toMatchObject({ result: 'invalid' });
    const s = await checkinSummary(db);
    expect([s.era, s.eraPaperIn, s.eraSeatIn]).toEqual([1, 1, 1]);
  });
});
