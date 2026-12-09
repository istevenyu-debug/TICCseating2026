import { describe, it, expect } from 'vitest';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import { ensureFloor3 } from '@/lib/floor';
import { emptySeats, placeSeat } from '@/lib/emptySeats';

describe('臨時安置（12-09）', () => {
  it('安置後所有人看到、同一席第二人安置會被擋、釋放後消失', async () => {
    const db = await createPgliteDb(); await seedVenue(db);
    await createEvent(db, { name: 'x', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    await ensureFloor3(db);
    expect(await placeSeat(db, { name: '4F 左門' }, '4F-35-51', true)).toMatchObject({ on: true, already: false });
    expect(await placeSeat(db, { name: '4F 右門' }, '4F-35-51', true)).toMatchObject({ already: true, by: '4F 左門' });
    expect((await emptySeats(db)).placed['4F-35-51'].by).toBe('4F 左門');
    await placeSeat(db, { name: '4F 右門' }, '4F-35-51', false);
    expect((await emptySeats(db)).placed).toEqual({});
    await expect(placeSeat(db, { name: 'x' }, 'drop table', true)).rejects.toThrow();
  });
});
