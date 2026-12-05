/**
 * 驗票當天的溝通（11/29 使用者「開動」）：
 *  ① 公告：負責人 → 志工（全部／某一層／某個位置），出現在驗票頁上方黃條，志工按「知道了」，負責人看已讀。
 *  ② 求助：志工 → 負責人（有糾紛／需要支援／手環不夠／手機快沒電／其他）；紅色「已入場過」畫面的「送協調」會帶票與座位。
 *  ③ 紅色紀錄：正式驗票時每次「已入場過」「無效」都記一筆（checkin_attempt），事後追蹤。
 * 不做 LINE 式聊天（志工已有 LINE 群組）。
 */
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';
import { liveAt } from './practice';

export const HELP_KINDS = { dispute: '有糾紛／已入場過', support: '需要支援', wristband: '手環不夠', battery: '手機快沒電', other: '其他' } as const;
export type HelpKind = keyof typeof HELP_KINDS;
export type HelpTicket = { serial?: string; label?: string; holder?: string; prevAt?: string; prevGate?: string; thisQr?: string; prevQr?: string };

/** 位置名稱的樓層：4F左-A → 4F、2M-A → 2M、5樓右 → 5F */
export function floorOf(name: string) {
  const m = name.trim().toUpperCase().match(/^(\d+)\s*(F|樓)|^(2M)/);
  return m ? (m[3] ?? `${m[1]}F`) : '';
}
const targetsOf = (g: { id: number; name: string }) => ['all', `gate:${g.id}`, ...(floorOf(g.name) ? [`floor:${floorOf(g.name)}`] : [])];
export function targetLabel(target: string, gates: { id: number; name: string }[]) {
  if (target === 'all') return '全部';
  if (target.startsWith('floor:')) return `${target.slice(6)} 全部`;
  return gates.find((g) => `gate:${g.id}` === target)?.name ?? '（已刪除的位置）';
}

/* ---------- 志工驗票頁 ---------- */

/** 這個位置看得到的公告（最近 10 則）與自己送出的求助（最近 5 則） */
export async function gateComms(db: Db, g: { id: number; eventId: number; name: string }) {
  const ns = await db.select().from(t.crewNotice).where(and(eq(t.crewNotice.eventId, g.eventId), inArray(t.crewNotice.target, targetsOf(g)))).orderBy(desc(t.crewNotice.id)).limit(10);
  const reads = ns.length ? await db.select().from(t.crewNoticeRead).where(and(eq(t.crewNoticeRead.gateId, g.id), inArray(t.crewNoticeRead.noticeId, ns.map((n) => n.id)))) : [];
  const hs = await db.select().from(t.crewHelp).where(and(eq(t.crewHelp.eventId, g.eventId), eq(t.crewHelp.gateId, g.id))).orderBy(desc(t.crewHelp.id)).limit(5);
  return {
    notices: ns.map((n) => ({ id: n.id, text: n.text, by: n.by, at: n.createdAt.toISOString(), read: reads.some((r) => r.noticeId === n.id) })),
    helps: hs.map((h) => ({ id: h.id, kind: h.kind, label: HELP_KINDS[h.kind as HelpKind] ?? h.kind, text: h.text, status: h.status, at: h.createdAt.toISOString() })),
  };
}

export async function readNotice(db: Db, g: { id: number; eventId: number; name: string }, noticeId: number, now = new Date()) {
  const [n] = await db.select().from(t.crewNotice).where(and(eq(t.crewNotice.id, noticeId), eq(t.crewNotice.eventId, g.eventId)));
  if (!n || !targetsOf(g).includes(n.target)) throw new BookingError('NOT_FOUND', '找不到這則公告');
  await db.insert(t.crewNoticeRead).values({ noticeId, gateId: g.id, at: now }).onConflictDoNothing();
  return { ok: true };
}

/** 志工求助：同一個位置 10 秒內不能連送 */
export async function postHelp(db: Db, g: { id: number; eventId: number; name: string }, v: { kind: HelpKind; text?: string; ticket?: HelpTicket }, now = new Date()) {
  const [last] = await db.select().from(t.crewHelp).where(and(eq(t.crewHelp.gateId, g.id), gte(t.crewHelp.createdAt, new Date(now.getTime() - 10_000)))).limit(1);
  if (last) throw new BookingError('TOO_MANY', '剛剛送過了，負責人會看到，請稍等。');
  const [c] = await db.select().from(t.crew).where(and(eq(t.crew.gateId, g.id), eq(t.crew.removed, false)));
  const tk = v.ticket ? JSON.stringify(Object.fromEntries(Object.entries(v.ticket).map(([k, x]) => [k, String(x ?? '').slice(0, 80)]))) : '';
  const [h] = await db.insert(t.crewHelp).values({
    eventId: g.eventId, gateId: g.id, kind: v.kind, text: String(v.text ?? '').trim().slice(0, 200), ticket: tk,
    practice: now < (await liveAt(db)), by: c?.name ?? '', createdAt: now, updatedAt: now,
  }).returning({ id: t.crewHelp.id });
  return { id: h.id };
}

/* ---------- 負責人 ---------- */

export async function postNotice(db: Db, eventId: number, actor: string, text: string, target: string) {
  const s = String(text ?? '').trim().slice(0, 300);
  if (!s) throw new BookingError('INVALID', '請輸入公告內容');
  if (!/^(all|floor:[0-9A-Z]{1,4}|gate:\d+)$/.test(target)) throw new BookingError('INVALID', '發送對象不正確');
  const [n] = await db.insert(t.crewNotice).values({ eventId, text: s, target, by: actor.replace(/^[^:]*:/, '') }).returning({ id: t.crewNotice.id });
  await db.insert(t.auditLog).values({ actor, action: 'crew_notice', target: `notice:${n.id}`, detail: JSON.stringify({ target, text: s }) });
  return { id: n.id };
}

export async function deleteNotice(db: Db, eventId: number, actor: string, id: number) {
  await db.delete(t.crewNoticeRead).where(eq(t.crewNoticeRead.noticeId, id));
  await db.delete(t.crewNotice).where(and(eq(t.crewNotice.id, id), eq(t.crewNotice.eventId, eventId)));
  await db.insert(t.auditLog).values({ actor, action: 'crew_notice_delete', target: `notice:${id}`, detail: '' });
  return { ok: true };
}

export async function setHelpStatus(db: Db, eventId: number, actor: string, id: number, status: 'open' | 'doing' | 'done') {
  const r = await db.update(t.crewHelp).set({ status, updatedAt: new Date() }).where(and(eq(t.crewHelp.id, id), eq(t.crewHelp.eventId, eventId))).returning({ id: t.crewHelp.id });
  if (!r.length) throw new BookingError('NOT_FOUND', '找不到這筆求助');
  await db.insert(t.auditLog).values({ actor, action: 'crew_help_status', target: `help:${id}`, detail: status });
  return { ok: true };
}

/** 負責人管理頁：公告（已讀名單）、求助、紅色紀錄 */
export async function leadComms(db: Db, eventId: number, gates: { id: number; name: string; active: boolean }[], crew: { name: string; phone: string; gateId: number | null }[]) {
  const ns = await db.select().from(t.crewNotice).where(eq(t.crewNotice.eventId, eventId)).orderBy(desc(t.crewNotice.id)).limit(30);
  const reads = ns.length ? await db.select().from(t.crewNoticeRead).where(inArray(t.crewNoticeRead.noticeId, ns.map((n) => n.id))) : [];
  const staffed = gates.filter((g) => g.active && crew.some((c) => c.gateId === g.id));
  const notices = ns.map((n) => {
    const to = staffed.filter((g) => targetsOf(g).includes(n.target));
    const readIds = new Set(reads.filter((r) => r.noticeId === n.id).map((r) => r.gateId));
    return {
      id: n.id, text: n.text, by: n.by, at: n.createdAt.toISOString(), target: n.target, targetLabel: targetLabel(n.target, gates),
      read: to.filter((g) => readIds.has(g.id)).length, total: to.length,
      unread: to.filter((g) => !readIds.has(g.id)).map((g) => `${g.name} ${crew.find((c) => c.gateId === g.id)?.name ?? ''}`.trim()),
    };
  });
  const hs = await db.select().from(t.crewHelp).where(eq(t.crewHelp.eventId, eventId)).orderBy(desc(t.crewHelp.id)).limit(60);
  const helps = hs.map((h) => {
    const g = gates.find((x) => x.id === h.gateId);
    const c = crew.find((x) => x.gateId === h.gateId);
    let ticket: HelpTicket | null = null;
    try { ticket = h.ticket ? JSON.parse(h.ticket) : null; } catch { ticket = null; }
    return { id: h.id, kind: h.kind, label: HELP_KINDS[h.kind as HelpKind] ?? h.kind, text: h.text, status: h.status, practice: h.practice, at: h.createdAt.toISOString(), gate: g?.name ?? '', by: h.by || c?.name || '', phone: c?.phone ?? '', ticket };
  });
  const at = await db.select().from(t.checkinAttempt).where(eq(t.checkinAttempt.eventId, eventId)).orderBy(desc(t.checkinAttempt.id)).limit(50);
  const attempts = at.map((a) => ({ id: a.id, at: a.at.toISOString(), gate: gates.find((g) => g.id === a.gateId)?.name ?? '', result: a.result, reason: a.reason, label: a.label, prevAt: a.prevAt?.toISOString() ?? null, prevGate: a.prevGate }));
  const floors = [...new Set(gates.filter((g) => g.active).map((g) => floorOf(g.name)).filter(Boolean))].sort();
  return { notices, helps, attempts, floors, openHelps: helps.filter((h) => h.status !== 'done').length };
}

/** 處理台只能開在 2M、3F（我們的 QR 票都在 2、3 樓；4、5 樓只有年代票） */
export const deskFloorOk = (name: string) => ['2M', '2F', '3F'].includes(floorOf(name));
