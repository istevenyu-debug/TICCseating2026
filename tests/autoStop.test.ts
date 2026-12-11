import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createPgliteDb } from '@/db/client';
import * as t from '@/db/schema';
import { getAutoStop, isAutoStopped, setAutoStop } from '@/lib/autoStop';
import { dispatchQueued } from '@/lib/notify';

describe('活動結束：停止自動作業（12-11）', () => {
  it('開關可切換、記操作紀錄；停止時年代行前通知排隊不寄', async () => {
    const db = await createPgliteDb();
    expect(await isAutoStopped(db)).toBe(false);
    const r = await setAutoStop(db, '管理員', true);
    expect(r).toMatchObject({ on: true, by: '管理員', queued: 0 });
    expect((await getAutoStop(db)).on).toBe(true);
    await db.insert(t.notification).values({ channel: 'email', template: 'era_notice', recipient: 'a@example.com', content: '【x】行前通知\n王 您好：\n內容' });
    const sent: string[] = [];
    const senders = { email: async (_c: unknown, to: string) => { sent.push(to); }, sms: async () => undefined, push: async () => undefined } as never;
    await dispatchQueued(db, senders);
    expect(sent).toEqual([]);
    expect((await db.select().from(t.notification).where(eq(t.notification.template, 'era_notice')))[0].status).toBe('queued');
    await setAutoStop(db, '管理員', false);
    expect(await isAutoStopped(db)).toBe(false);
    expect((await db.select().from(t.auditLog)).map((x) => x.action)).toEqual(['auto_stop_on', 'auto_stop_off']);
  });
});
