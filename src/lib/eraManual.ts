/**
 * 12-14：補登驗票（原「年代紙本人工補登」）：票種分「年代」「自己賣」（我們的票），樓層 2M、3F、4F、5F 或不分。
 * 年代：算進年代已入場、年代紙本已入場；自己賣：算進本系統已入場。兩種都進即時看板、入場統計。
 * 最早是年代紙本票人工補登。當天年代紙本 QR（點陣印表機印的）完全掃不出來，負責人直接收票。
 * 後台「九、驗票」填張數（可分樓層），算進年代已入場、年代紙本已入場、即時看板、入場統計。
 * 之後若改用逐張排號補登（掃描檔），請刪掉這裡的張數，避免重複。
 */
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';

const KEY = 'era.manual';
export const MANUAL_FLOORS = ['', '2M', '3F', '4F', '5F'] as const;
export type ManualKind = 'era' | 'own';
export type EraManual = { id: string; n: number; floor: string; by: string; note: string; at: string; kind?: ManualKind; /** 自己賣：算進看板哪一框（公益、2M 單賣…；空白＝其他） */ box?: string };
export const OWN_BOXES = ['單賣', '尊榮', '尊榮贈席', '感恩', '感恩贈席', '2M 單賣', '3F 單賣', '4F 單賣', '5F 單賣', '公益', '網紅', 'VIP', '3F 贈票', '其他'] as const;
/** 「單賣」＝照樓層算進「2M／3F／4F／5F 單賣」（12-15）；不分樓層的算其他 */
export const boxOf = (box: string | undefined, floor: string) => (box === '單賣' ? (floor ? `${floor} 單賣` : '其他') : box || '其他');
export const kindOf = (x: EraManual): ManualKind => (x.kind === 'own' ? 'own' : 'era');
export const KIND_NAME: Record<ManualKind, string> = { era: '年代', own: '自己賣' };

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
  const own: Record<string, number> = {};
  const ownBox: { box: string; floor: string; n: number }[] = [];
  for (const x of list) {
    const f = x.floor || '不分';
    if (kindOf(x) === 'own') { own[f] = (own[f] ?? 0) + x.n; ownBox.push({ box: boxOf(x.box, x.floor), floor: f, n: x.n }); } else byFloor[f] = (byFloor[f] ?? 0) + x.n;
  }
  const sum = (k: ManualKind) => list.filter((x) => kindOf(x) === k).reduce((a, x) => a + x.n, 0);
  /** total＝年代補登；ownTotal＝自己賣補登 */
  return { total: sum('era'), byFloor, ownTotal: sum('own'), ownByFloor: own, ownBox };
}
export async function addEraManual(db: Db, actor: string, v: { n: number; floor?: string; by?: string; note?: string; kind?: string; box?: string }, now = new Date()) {
  if (!Number.isInteger(v.n) || v.n < 1 || v.n > 5000) throw new BookingError('INVALID', '請填張數（1–5000 的整數）');
  const floor = (v.floor ?? '').trim();
  if (!(MANUAL_FLOORS as readonly string[]).includes(floor)) throw new BookingError('INVALID', '樓層只能是 2M、3F、4F、5F 或不分');
  const kind: ManualKind = v.kind === 'own' ? 'own' : 'era';
  const box = kind === 'own' ? (v.box ?? '').trim() : '';
  if (box && !(OWN_BOXES as readonly string[]).includes(box)) throw new BookingError('INVALID', '類別不對');
  const e: EraManual = { id: randomBytes(4).toString('hex'), n: v.n, floor, by: (v.by ?? '').trim().slice(0, 40), note: (v.note ?? '').trim().slice(0, 200), at: now.toISOString(), kind, ...(box ? { box } : {}) };
  const list = [...(await listEraManual(db)), e];
  await save(db, list);
  await db.insert(t.auditLog).values({ actor, action: 'era_manual_add', target: KEY, detail: JSON.stringify(e) });
  return list;
}
/** 改補登的類別（12-15：不用刪掉重補） */
export async function setEraManualBox(db: Db, actor: string, id: string, box: string) {
  if (!(OWN_BOXES as readonly string[]).includes(box)) throw new BookingError('INVALID', '類別不對');
  const list = await listEraManual(db);
  const x = list.find((e) => e.id === id);
  if (!x) throw new BookingError('NOT_FOUND', '找不到這筆補登');
  if (kindOf(x) !== 'own') throw new BookingError('INVALID', '年代的補登沒有類別');
  const next = list.map((e) => (e.id === id ? { ...e, box } : e));
  await save(db, next);
  await db.insert(t.auditLog).values({ actor, action: 'era_manual_box', target: KEY, detail: JSON.stringify({ id, from: x.box ?? '', to: box }) });
  return next;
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
