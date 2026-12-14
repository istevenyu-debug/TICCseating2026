/**
 * 12-14：年代紙本票人工補登。當天年代紙本 QR（點陣印表機印的）完全掃不出來，負責人直接收票。
 * 後台「九、驗票」填張數（可分樓層），算進年代已入場、年代紙本已入場、即時看板、入場統計。
 * 之後若改用逐張排號補登（掃描檔），請刪掉這裡的張數，避免重複。
 */
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';

const KEY = 'era.manual';
export const MANUAL_FLOORS = ['', '3F', '4F', '5F'] as const;
export type EraManual = { id: string; n: number; floor: string; by: string; note: string; at: string };

export async function listEraManual(db: Db): Promise<EraManual[]> {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, KEY));
  try { return r?.value ? (JSON.parse(r.value) as EraManual[]) : []; } catch { return []; }
}
async function save(db: Db, list: EraManual[]) {
  const value = JSON.stringify(list);
  await db.insert(t.appSetting).values({ key: KEY, value }).onConflictDoUpdate({ target: t.appSetting.key, set: { value } });
}
export async function eraManualTotal(db: Db) {
  const list = await listEraManual(db);
  const byFloor: Record<string, number> = {};
  for (const x of list) byFloor[x.floor || '不分'] = (byFloor[x.floor || '不分'] ?? 0) + x.n;
  return { total: list.reduce((a, x) => a + x.n, 0), byFloor };
}
export async function addEraManual(db: Db, actor: string, v: { n: number; floor?: string; by?: string; note?: string }, now = new Date()) {
  if (!Number.isInteger(v.n) || v.n < 1 || v.n > 5000) throw new BookingError('INVALID', '請填張數（1–5000 的整數）');
  const floor = (v.floor ?? '').trim();
  if (!(MANUAL_FLOORS as readonly string[]).includes(floor)) throw new BookingError('INVALID', '樓層只能是 3F、4F、5F 或不分');
  const e: EraManual = { id: randomBytes(4).toString('hex'), n: v.n, floor, by: (v.by ?? '').trim().slice(0, 40), note: (v.note ?? '').trim().slice(0, 200), at: now.toISOString() };
  const list = [...(await listEraManual(db)), e];
  await save(db, list);
  await db.insert(t.auditLog).values({ actor, action: 'era_manual_add', target: KEY, detail: JSON.stringify(e) });
  return list;
}
export async function delEraManual(db: Db, actor: string, id: string) {
  const list = await listEraManual(db);
  const x = list.find((e) => e.id === id);
  if (!x) throw new BookingError('NOT_FOUND', '找不到這筆補登');
  const rest = list.filter((e) => e.id !== id);
  await save(db, rest);
  await db.insert(t.auditLog).values({ actor, action: 'era_manual_del', target: KEY, detail: JSON.stringify(x) });
  return rest;
}
