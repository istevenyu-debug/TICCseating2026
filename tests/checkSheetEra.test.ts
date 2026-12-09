import { describe, expect, it } from 'vitest';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { checkSheets } from '@/lib/checkSheet';

describe('驗票打勾圖：4F、5F 各分 5 張（12-08）', () => {
  it('照年代售出明細的排、號放進左側／左／中／右／右側；退票、三樓不算', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    const ev = await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T18:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    const tk = (no: string, order: string, floor: string, row: string, seat: string, status = 'sold') => ({ eventId: ev.id, ticketNo: no, orderNo: order, floor, rowNo: row, seatNo: seat, status });
    await db.insert(t.joinEraTicket).values([
      tk('1', 'ER0001', '4樓', '30排', '1號'), tk('2', 'ER0001', '4樓', '30排', '3號'), tk('3', 'ER0002', '4樓', '31排', '21號'),
      tk('4', 'ER0003', '4樓', '31排', '22號'), tk('5', 'ER0004', '4樓', '32排', '37號'), tk('6', 'ER0005', '4樓', '32排', '40號'),
      tk('7', 'ER0006', '5樓', '45排', '2號'), tk('8', 'ER0007', '5樓', '45排', '4號', 'refunded'), tk('9', 'ER0008', '3樓', '15排', '5號'),
    ]);
    const { sheets } = await checkSheets(db);
    const f4 = sheets.filter((s) => s.key.startsWith('4f-'));
    expect(f4.map((s) => s.title)).toEqual(['4F・左側區（35 號以上單號）', '4F・左區（11–33 單號）', '4F・中區（1–10 號）', '4F・右區（12–34 雙號）', '4F・右側區（36 號以上雙號）']);
    const c = f4.find((s) => s.key === '4f-C0')!;
    const q = c.seats.filter((x) => x.kind === 'qr');
    expect(q.map((x) => `${x.rowNo}-${x.seatNo}`).sort()).toEqual(['30-1', '30-3']);
    expect(q.every((x) => x.key === 'eER0001' && x.name === '…0001')).toBe(true);
    // 12-09：照 TICC 座位圖印全部座位（中區 4F 28–41 排 × 10 席）
    expect(c.seats.length).toBe(140);
    const all = (fl: string) => sheets.filter((x) => x.key.startsWith(fl)).reduce((a, x) => a + x.seats.length, 0);
    expect([all('4f-'), all('5f-')]).toEqual([748, 686]);
    expect(c.qr).toBe(2);
    // 3 號在 1 號左邊
    expect(c.seats.find((x) => x.seatNo === '3')!.x).toBeLessThan(c.seats.find((x) => x.seatNo === '1')!.x);
    const f5 = sheets.filter((s) => s.key.startsWith('5f-'));
    const c5 = f5.find((s) => s.key === '5f-C0')!;
    expect(c5.seats.filter((x) => x.kind === 'qr').map((x) => `${x.rowNo}-${x.seatNo}`)).toEqual(['45-2']); // 退票的 4 號不算賣出
    expect(f5.find((s) => s.key === '5f-L2')!.seats.filter((x) => x.rowNo === 54).map((x) => +x.seatNo).sort((a, b) => a - b)).toEqual([31, 33, 35, 37, 39, 41, 43, 45, 47, 49, 51]);
    expect(f4[0].era).toBeTruthy();
  });
});
