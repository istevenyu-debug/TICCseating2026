/**
 * 12-11 使用者：活動結束，停止備份與各種自動推播（電子發票除外）。
 * 開啟後：每日備份信、背景補寄通知（含演出前提醒信、年代行前通知的排隊）、揪團排隊推進都停；
 * 綠界刷卡／電子發票的定時查詢與補開照常。後台手動按的寄送（例：重寄 QR）照常寄出。
 */
import { eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';

const KEY = 'autoStop';
export type AutoStop = { on: boolean; at: string | null; by: string };

export async function getAutoStop(db: Db): Promise<AutoStop> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, KEY));
  try { return r?.value ? { on: false, at: null, by: '', ...JSON.parse(r.value) } : { on: false, at: null, by: '' }; } catch { return { on: false, at: null, by: '' }; }
}
export const isAutoStopped = async (db: Db) => (await getAutoStop(db)).on;

export async function setAutoStop(db: Db, actor: string, on: boolean, now = new Date()) {
  const v: AutoStop = { on, at: now.toISOString(), by: actor };
  await db.insert(t.appSetting).values({ key: KEY, value: JSON.stringify(v) }).onConflictDoUpdate({ target: t.appSetting.key, set: { value: JSON.stringify(v) } });
  await db.insert(t.auditLog).values({ actor, action: on ? 'auto_stop_on' : 'auto_stop_off', target: 'system', detail: '' });
  return { ...v, queued: await queuedCount(db) };
}
/** 還在排隊（停止後不會自動寄）的通知數 */
export async function queuedCount(db: Db) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.notification).where(eq(t.notification.status, 'queued'));
  return n;
}
