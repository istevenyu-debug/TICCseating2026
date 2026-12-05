/**
 * 驗票練習（11/29 使用者）：正式驗票時間（預設演出當天 17:00）以前的所有掃描都只算練習，
 * 存在 checkin_practice，不會把票變成「已入場」。另有特例練習票（練習單），正式時間後一律無效。
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { BookingError } from './booking';

const LIVE_KEY = 'checkin.liveAt';

async function ev0(db: Db) {
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) throw new BookingError('NO_EVENT', '目前沒有場次');
  return ev;
}

/** 正式驗票開始時間：預設演出當天 17:00（台北） */
export async function liveAt(db: Db) {
  const [r] = await db.select().from(t.appSetting).where(eq(t.appSetting.key, LIVE_KEY));
  if (r?.value && !Number.isNaN(Date.parse(r.value))) return new Date(r.value);
  const ev = await ev0(db);
  const d = ev.showAt.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
  return new Date(`${d}T17:00:00+08:00`);
}

export async function setLiveAt(db: Db, actor: string, iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new BookingError('INVALID', '時間格式不正確');
  await db.insert(t.appSetting).values({ key: LIVE_KEY, value: d.toISOString() }).onConflictDoUpdate({ target: t.appSetting.key, set: { value: d.toISOString() } });
  await db.insert(t.auditLog).values({ actor, action: 'checkin_live_at', target: 'app_setting', detail: d.toISOString() });
  return { liveAt: d.toISOString() };
}

/* ---------- 練習單（11-29 改版：在家開電腦、用手機掃；一頁 4 題） ---------- */

export type PracticeId = '1-1' | '1-2' | '1-3' | '1-4' | '2-1' | '2-2' | '2-3' | '2-4' | '3-1' | '3-2' | '3-3' | '3-4';
export type PracticeItem = {
  id: PracticeId; page: 1 | 2 | 3; title: string;
  qr?: string; tiny?: true; serial?: string; search?: string; card?: 'vip-paper' | 'no-ticket' | 'help' | 'notice';
  see: string; todo: string; tone: 'ok' | 'bad';
  /** 掃完結果畫面上的說明（做對時） */
  note: string;
};

export const PRACTICE_SEAT = { row: 99, seat: 1, label: '三樓 99 排 1 號（練習座位）', group: '練習群' };
export const PRACTICE_NAME = '練習生';

export const PRACTICE_ITEMS: PracticeItem[] = [
  { id: '1-1', page: 1, title: '我們的票', qr: 'TICCPRAC|1-1', see: '綠色：2 樓 第 5 排 12 號・練習生', todo: '核對姓名 → 戴手環 → 指路', tone: 'ok', note: '正確！核對姓名、戴手環、指路' },
  { id: '1-2', page: 1, title: '年代電子票', qr: 'PRAC0000000012-29120000027', see: '綠色：年代票＋灰色小字「截圖或列印」', todo: '看對方手機上的座位 → 戴手環 → 指路（灰色小字只是提示，照樣放行）', tone: 'ok', note: '正確！看手機上的座位。灰色小字「截圖或列印」只是提示，照樣放行' },
  { id: '1-3', page: 1, title: '年代紙本票', qr: 'PRAC00000000013', see: '綠色：年代紙本票', todo: '看票上印的座位 → 戴手環 → 指路。年代 QR 印在紙上的，也一樣直接掃', tone: 'ok', note: '正確！看票上印的座位' },
  { id: '1-4', page: 1, title: '貴賓券（揪團贈席紙本）', card: 'vip-paper', search: `${PRACTICE_SEAT.row}-${PRACTICE_SEAT.seat}`, see: '不要掃！搜尋框打 99-1', todo: '按「紙本入場」→ 戴手環 → 指路', tone: 'ok', note: '正確！貴賓券不掃，搜排號後按紙本入場' },
  { id: '2-1', page: 2, title: '同一張剛剛又掃到', qr: 'TICCPRAC|2-1', see: '紅色：已入場過・本門・剛剛', todo: '一家人的票在同一支手機：請對方滑到下一張再掃；只有一張就是剛剛的人，戴手環放行', tone: 'bad', note: '正確！本門剛剛掃過：請對方換下一張票；只有一張就戴手環放行' },
  { id: '2-2', page: 2, title: '已經在別的門入場', qr: 'TICCPRAC|2-2', see: '紅色：已入場過・4F右-A・25 分鐘前', todo: '「請稍等，我們幫您確認」→ 按「送協調」→ 請到旁邊交給 B', tone: 'bad', note: '別的門、很久以前入場：請按下方「送協調」，再請對方到旁邊交給 B' },
  { id: '2-3', page: 2, title: '已取消的票', qr: 'TICCPRAC|2-3', see: '紅色：此訂單已取消', todo: '「麻煩您到旁邊，我們幫您查」→ 交給 B', tone: 'bad', note: '正確！已取消的票：請到旁邊交給 B' },
  { id: '2-4', page: 2, title: '年代轉贈還沒接收', qr: 'TICCPRAC|2-4', see: '紅色：轉贈尚未接收', todo: '請對方在年代 App 按「接收票券」，再掃一次', tone: 'bad', note: '正確！請對方在年代 App 按接收，再掃一次' },
  { id: '3-1', page: 3, title: 'QR 掃不到（太小、模糊、螢幕裂）', qr: 'TICCPRAC|3-1', tiny: true, serial: 'P-0031', see: '掃不到', todo: '在「手動輸入序號」框（搜尋框下面）打 P-0031 → 按「入場」', tone: 'ok', note: '正確！掃不到就打 QR 下面的序號' },
  { id: '3-2', page: 3, title: '沒帶票（我們的票）', card: 'no-ticket', search: PRACTICE_NAME, serial: 'P-0032', see: '搜尋框打「練習生」→ 找到 2 樓 第 8 排 1 號，旁邊有購票人電話', todo: '打電話向購票人確認 → 勾「已確認」、填入場者姓名手機 →「確認入場」（正式時只有 2、3 樓處理台能做）', tone: 'ok', note: '正確！沒帶 QR：先打電話向購票人確認，再填入場者姓名手機' },
  { id: '3-3', page: 3, title: '要幫忙：求助負責人', card: 'help', see: '驗票頁下方「求助負責人」', todo: '按「求助負責人」→「需要支援」，看到「已送給負責人」', tone: 'ok', note: '' },
  { id: '3-4', page: 3, title: '收到公告', card: 'notice', see: '驗票頁上方出現黃色公告（開會時負責人會發一則）', todo: '看完按「知道了」', tone: 'ok', note: '' },
];
export const PRACTICE_IDS = PRACTICE_ITEMS.map((x) => x.id);

/** 掃到的東西是哪一題練習（不是就回 null） */
export function practiceIdOf(input: { qr?: string; serial?: string; paper?: number }): PracticeId | null {
  if (input.paper === -1) return '1-4';
  const q = (input.qr ?? '').trim().toUpperCase();
  const s = (input.serial ?? '').trim().toUpperCase();
  return PRACTICE_ITEMS.find((x) => (x.qr && q && x.qr.toUpperCase() === q) || (x.serial && s && x.serial === s))?.id ?? null;
}
/** 看起來是練習單上的票（含舊版練習單）：正式時間後一律無效 */
export const isPracticeQr = (s: string) => /^TICCPRAC\|/.test(s.trim()) || /^PRAC\d{10}/i.test(s.trim());
export const isPracticeSerial = (s: string) => /^P-00\d\d$/i.test(s.trim());

/* ---------- 練習紀錄 ---------- */

/** 後台：練習統計（每個門口練了幾張、看過哪些票種）＋最近的原文（看年代紙本格式） */
export async function practiceStats(db: Db) {
  const ev = await ev0(db);
  const byGate = await db.select({ g: t.checkinPractice.gateId, n: sql<number>`count(*)::int`, kinds: sql<string[]>`array_agg(distinct ${t.checkinPractice.kind})` })
    .from(t.checkinPractice).where(eq(t.checkinPractice.eventId, ev.id)).groupBy(t.checkinPractice.gateId);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.checkinPractice).where(eq(t.checkinPractice.eventId, ev.id));
  const recent = await db.select().from(t.checkinPractice).where(eq(t.checkinPractice.eventId, ev.id)).orderBy(sql`${t.checkinPractice.id} desc`).limit(30);
  return {
    total: n,
    byGate: byGate.map((x) => ({ gateId: x.g, n: x.n, kinds: (x.kinds ?? []).filter(Boolean) })),
    recent: recent.map((r) => ({ id: r.id, gateId: r.gateId, kind: r.kind, item: r.item, label: r.label, result: r.result, reason: r.reason, raw: r.raw, serial: r.serial, at: r.at.toISOString() })),
  };
}

/** 清除練習資料：只刪練習紀錄，正式入場紀錄一筆都不動 */
export async function clearPractice(db: Db, actor: string) {
  const ev = await ev0(db);
  const del = await db.delete(t.checkinPractice).where(eq(t.checkinPractice.eventId, ev.id)).returning({ id: t.checkinPractice.id });
  await db.delete(t.crewHelp).where(and(eq(t.crewHelp.eventId, ev.id), eq(t.crewHelp.practice, true))); // 練習時送的求助
  await db.insert(t.auditLog).values({ actor, action: 'checkin_practice_clear', target: 'checkin_practice', detail: JSON.stringify({ count: del.length }) });
  return { count: del.length };
}

/** 某個門口的練習張數（成功入場的） */
export async function practiceHere(db: Db, eventId: number, gateId: number) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.checkinPractice)
    .where(and(eq(t.checkinPractice.eventId, eventId), eq(t.checkinPractice.gateId, gateId), eq(t.checkinPractice.result, 'ok')));
  return n;
}

/** 重新練習：只清這條驗票連結（這支手機）的練習紀錄 */
export async function resetPracticeGate(db: Db, eventId: number, gateId: number) {
  const del = await db.delete(t.checkinPractice).where(and(eq(t.checkinPractice.eventId, eventId), eq(t.checkinPractice.gateId, gateId))).returning({ id: t.checkinPractice.id });
  return { count: del.length };
}
