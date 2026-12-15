import { describe, expect, it } from 'vitest';
import { createPgliteDb } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import { addEraManual, delEraManual, eraManualTotal, setEraManualBox } from '@/lib/eraManual';
import { checkinSummary } from '@/lib/ticket';
import { boardData, entryReport } from '@/lib/checkinBoard';

describe('年代紙本人工補登（12-14）', () => {
  it('補登張數算進年代、年代紙本、入場統計；可刪除；擋不合理的數字', async () => {
    const db = await createPgliteDb();
    await seedVenue(db);
    await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T18:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
    const l = await addEraManual(db, '管理員', { n: 85, by: '林', note: 'QR 點陣印刷掃不出來' });
    await expect(addEraManual(db, '管理員', { n: 0 })).rejects.toThrow('張數');
    await expect(addEraManual(db, '管理員', { n: 3, floor: '6F' })).rejects.toThrow('樓層');
    expect(await eraManualTotal(db)).toMatchObject({ total: 85, byFloor: { 不分: 85 }, ownTotal: 0 });
    const s = await checkinSummary(db);
    expect([s.era, s.eraPaperIn, s.eraManual]).toEqual([85, 85, 85]);
    expect((await entryReport(db)).find((r) => r.label === '年代')?.done).toBe(85);
    // 自己賣：算進已入場、入場統計照樓層
    await addEraManual(db, '管理員', { n: 1, kind: 'own', floor: '2M' });
    await addEraManual(db, '管理員', { n: 3, kind: 'own', box: '公益', floor: '4F' });
    const s2 = await checkinSummary(db);
    expect([s2.entered, s2.era, s2.ownManual]).toEqual([4, 85, 4]);
    expect((await entryReport(db)).find((r) => r.label === '公益')).toMatchObject({ floor: '4F', done: 3 });
    expect((await entryReport(db)).find((r) => r.label === '補登驗票（其他）')).toMatchObject({ floor: '2M', done: 1 });
    expect((await boardData(db)).boxes.find((x) => x.name === '公益')?.done).toBe(3);
    const b = await boardData(db);
    expect(b.done).toBe(89);
    expect(b.gates).toContainEqual({ name: '補登驗票', n: 89 });
    // 單賣（照樓層）：5F → 5F 單賣；改類別不用刪掉重補
    const l2 = await addEraManual(db, '管理員', { n: 7, kind: 'own', box: '其他', floor: '5F' });
    await setEraManualBox(db, '管理員', l2[l2.length - 1].id, '單賣');
    expect((await boardData(db)).boxes.find((x) => x.name === '5F 單賣')?.done).toBe(7);
    await delEraManual(db, '管理員', l[0].id);
    expect((await eraManualTotal(db)).total).toBe(0);
    expect((await eraManualTotal(db)).ownTotal).toBe(11);
  });
});
