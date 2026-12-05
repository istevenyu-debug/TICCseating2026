import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createPgliteDb, type Db } from '@/db/client';
import { createEvent, createLink, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import * as A from '@/lib/admin';
import { getBookingState, holdSeats, submitOrder } from '@/lib/booking';
import { createGates, gateInfo, listGates, scan } from '@/lib/ticket';
import { PRACTICE_ITEMS, clearPractice, liveAt, practiceStats, setLiveAt } from '@/lib/practice';
import { resetPractice, searchTickets } from '@/lib/ticket';
const QR = Object.fromEntries(PRACTICE_ITEMS.filter((x) => x.qr).map((x) => [x.id, x.qr!]));
import { parseEraQr } from '@/lib/eraQr';
import { crewFriend, crewSignup, getLead, joinInfo, leadAction as leadAction0, leadState as leadState0, mailLead, renewLeadLink, saveLead, sendLeadOtp, setLeadActive, verifyLeadOtp } from '@/lib/crew';

// 系統管理員身分（後台登入）；驗證流程另外測
const ADM = { admin: '測試管理員' };
const leadState = (db: Db, token: string, base: string, now?: Date) => leadState0(db, token, ADM, base, now);
const leadAction = (db: Db, token: string, a: Parameters<typeof leadAction0>[3], base: string) => leadAction0(db, token, ADM, a, base);

const BASE = 'https://ticket.example.com';
const T0 = new Date('2026-11-29T10:00:00+08:00');
const LIVE = new Date('2026-12-09T17:00:00+08:00');
const before = new Date('2026-12-09T16:59:00+08:00');
const after = new Date('2026-12-09T17:01:00+08:00');
let db: Db; let tok: Record<string, string>; let qr: string;
const msg = async (p: Promise<unknown>) => { try { await p; return ''; } catch (e) { return (e as Error).message; } };

beforeEach(async () => {
  db = await createPgliteDb();
  await seedVenue(db);
  const ev = await createEvent(db, { name: '古儒吉大師課程', showAt: new Date('2026-12-09T19:30:00+08:00') });
  await createLink(db, { eventId: ev.id, code: 'AAA111', name: '甲', phone: '0911111111', quota: 0, expiresAt: new Date('2026-12-20T23:59:59+08:00') });
  await A.publish(db, 'admin');
  await createGates(db, 'admin', ['4F左-A', '4F左-B']);
  tok = Object.fromEntries((await listGates(db)).map((g) => [g.name, g.token]));
  const single = (await db.select().from(t.combo)).find((c) => c.isSingle)!.id;
  const h = await holdSeats(db, 'AAA111', ['3-1'], single, T0);
  await submitOrder(db, 'AAA111', { orderId: h.orderId, buyer: { name: '王大明', phone: '0912345678', email: 'a@b.co' }, holders: [{ seatId: '3-1', name: '王大明', id4: 'A123' }], agree: true }, T0);
  await A.confirmPayment(db, 'admin', h.orderId, { date: '2026-11-29', amount: 3200 }, T0);
  qr = (await getBookingState(db, 'AAA111', T0)).orders[0].seats[0].qr!;
});

describe('練習模式：正式驗票時間前只算練習', () => {
  it('預設演出當天 17:00；之前掃＝練習（不寫入場紀錄）；同一支手機再掃＝已入場過，另一支照樣可以練；17:00 後正式入場', async () => {
    expect((await liveAt(db)).toISOString()).toBe(LIVE.toISOString());
    const r1 = await scan(db, tok['4F左-A'], { qr }, before);
    expect(r1).toMatchObject({ result: 'ok', practice: true, prac: 1, entered: 0 });
    expect(await db.select().from(t.checkin)).toHaveLength(0);
    expect((await scan(db, tok['4F左-A'], { qr }, before)).result).toBe('used');
    expect((await scan(db, tok['4F左-B'], { qr }, before)).result).toBe('ok');
    // 正式：練習過的票照樣可以入場一次
    const r2 = await scan(db, tok['4F左-A'], { qr }, after);
    expect(r2).toMatchObject({ result: 'ok', practice: false, entered: 1 });
    expect((await scan(db, tok['4F左-B'], { qr }, after))).toMatchObject({ result: 'used', gate: '4F左-A' });
    // 時間可以改
    await setLiveAt(db, 'admin', '2026-12-09T16:30:00+08:00');
    expect((await gateInfo(db, tok['4F左-A'], before)).practice).toBe(false);
  });

  it('練習單 10 題：每題自己的票、畫面寫題號與說明；做過再掃＝已入場過；重新練習清掉這支手機；正式時間後一律無效', async () => {
    const A = tok['4F左-A'];
    const s = (q: string) => scan(db, A, { qr: q }, before);
    expect(await s(QR['1-1'])).toMatchObject({ result: 'ok', practice: true, pItem: '1-1', pNote: expect.stringContaining('正確') });
    expect(await s(QR['1-2'])).toMatchObject({ result: 'ok', isEra: true, pItem: '1-2', qrNote: expect.stringContaining('截圖或列印') });
    expect(await s(QR['1-3'])).toMatchObject({ result: 'ok', isEra: true, eraPaper: true, pItem: '1-3' });
    const f = await searchTickets(db, A, '99-1', before);
    expect(f[0]).toMatchObject({ paper: -1 });
    expect(await scan(db, A, { paper: -1 }, before)).toMatchObject({ result: 'ok', giftPaper: true, pItem: '1-4' });
    expect(await s(QR['2-1'])).toMatchObject({ result: 'used', gate: '4F左-A', pItem: '2-1' });
    expect(await s(QR['2-2'])).toMatchObject({ result: 'used', gate: '4F右-A', pItem: '2-2' });
    expect(await s(QR['2-3'])).toMatchObject({ result: 'invalid', pItem: '2-3', reason: expect.stringContaining('取消') });
    expect(await s(QR['2-4'])).toMatchObject({ result: 'invalid', pItem: '2-4', reason: expect.stringContaining('接收') });
    expect(await scan(db, A, { serial: 'p-0031' }, before)).toMatchObject({ result: 'ok', manual: true, pItem: '3-1' });
    const n = await searchTickets(db, A, '練習生', before);
    expect(n[0]).toMatchObject({ serial: 'P-0032' });
    expect(await scan(db, A, { serial: 'P-0032' }, before)).toMatchObject({ result: 'ok', pItem: '3-2' });
    // 做過的再掃：已入場過，並提示重新練習
    expect(await s(QR['1-1'])).toMatchObject({ result: 'used', pNote: expect.stringContaining('重新練習') });
    // 另一支手機照樣是綠色
    expect(await scan(db, tok['4F左-B'], { qr: QR['1-1'] }, before)).toMatchObject({ result: 'ok' });
    // 負責人頁：A 做完 10 題
    await saveLead(db, 'admin', { name: '林', email: 'lead@example.com', lineId: '' });
    const l = await getLead(db);
    let st = await leadState(db, l.token, BASE, before);
    expect(st.positions.find((p) => p.name === '4F左-A')!.done).toHaveLength(10);
    // 真的票（練習）：負責人看得到座位與持票人
    await scan(db, A, { qr }, before);
    st = await leadState(db, l.token, BASE, before);
    expect(st.positions.find((p) => p.name === '4F左-A')!.realScans[0]).toMatchObject({ result: 'ok', label: expect.stringContaining('王大明') });
    // 重新練習：只清 A
    expect((await resetPractice(db, A, before)).count).toBeGreaterThan(10);
    expect(await s(QR['1-1'])).toMatchObject({ result: 'ok' });
    st = await leadState(db, l.token, BASE, before);
    expect(st.positions.find((p) => p.name === '4F左-B')!.done).toEqual(['1-1']);
    expect(await msg(resetPractice(db, A, after))).toContain('正式');
    // 正式時間後：全部練習票無效、不寫入場
    for (const x of [QR['1-1'], QR['1-2'], QR['1-3'], QR['2-1'], QR['3-1']]) {
      expect(await scan(db, tok['4F左-B'], { qr: x }, after)).toMatchObject({ result: 'invalid', reason: expect.stringContaining('練習票') });
    }
    expect(await scan(db, tok['4F左-B'], { serial: 'P-0031' }, after)).toMatchObject({ result: 'invalid', reason: expect.stringContaining('練習票') });
    expect(await scan(db, tok['4F左-B'], { paper: -1 }, after)).toMatchObject({ result: 'invalid' });
    expect(await searchTickets(db, tok['4F左-B'], '練習生', after)).toHaveLength(0);
    expect(await db.select().from(t.checkin)).toHaveLength(0);
    expect((await practiceStats(db)).total).toBeGreaterThan(0);
  });

  it('年代紙本票：15 碼固定英數算年代（紙本），同一張只算一次；我們的 QR、網址、純數字不會被當成年代', async () => {
    expect(parseEraQr('D136DSP1IL8XQYN')).toEqual({ kind: 'era', id: 'D136DSP1IL8XQYN', paper: true });
    expect(parseEraQr('C136DSP1IGZL8E-23033250027')).toEqual({ kind: 'era', id: 'C136DSP1IGZL8E' });
    expect(parseEraQr(qr)).toBeNull();
    expect(parseEraQr('https://example.com/abc123def456')).toBeNull();
    expect(parseEraQr('123456789012345')).toBeNull();
    expect(parseEraQr('ABCDEFGHIJKLMNO')).toBeNull();
    const r = await scan(db, tok['4F左-A'], { qr: 'D136DSP1IL8XQYN' }, after);
    expect(r).toMatchObject({ result: 'ok', isEra: true, eraPaper: true, era: 1, total: 1 });
    expect(await scan(db, tok['4F左-B'], { qr: 'D136DSP1IL8XQYN' }, after)).toMatchObject({ result: 'used', isEra: true, gate: '4F左-A' });
  });

  it('清除練習資料：只刪練習，正式入場紀錄不動', async () => {
    await scan(db, tok['4F左-A'], { qr }, before);
    await scan(db, tok['4F左-A'], { qr: QR['1-1'] }, before);
    await scan(db, tok['4F左-B'], { qr }, after);
    expect((await clearPractice(db, 'admin')).count).toBe(2);
    expect(await db.select().from(t.checkinPractice)).toHaveLength(0);
    expect(await db.select().from(t.checkin)).toHaveLength(1);
  });
});

describe('驗票志工：報名、分配、寄連結（防誤寄）、換人換連結', () => {
  async function setupLead() {
    await saveLead(db, 'admin', { name: '林組長', email: 'lead@example.com', lineId: 'lead123' });
    return getLead(db);
  }
  const mails = async () => db.select().from(t.notification).where(eq(t.notification.template, 'crew_link'));

  it('連結：錯的、換新後舊的都不能用；寄管理連結只寄負責人', async () => {
    const l = await setupLead();
    expect(await msg(leadState(db, 'wrong', BASE))).toContain('不存在');
    expect(await msg(joinInfo(db, 'wrong'))).toContain('不存在');
    expect((await joinInfo(db, l.joinToken)).lineId).toBe('lead123');
    await mailLead(db, 'admin', BASE);
    const lm = await db.select().from(t.notification).where(eq(t.notification.template, 'crew_lead'));
    expect(lm.map((x) => x.recipient)).toEqual(['lead@example.com']);
    expect(lm[0].content).toContain(`/crew/m/${l.token}`);
    await renewLeadLink(db, 'admin', 'manage');
    expect(await msg(leadState(db, l.token, BASE))).toContain('不存在');
    expect(await msg(joinInfo(db, l.joinToken))).toBe(''); // 報名連結沒換
  });

  it('報名：必填檢查；同 Email 再填＝更新；加好友有記錄', async () => {
    const l = await setupLead();
    expect(await msg(crewSignup(db, l.joinToken, { name: '', email: 'a@x.co', phone: '0912345678' }))).toContain('姓名');
    expect(await msg(crewSignup(db, l.joinToken, { name: '王', email: 'bad', phone: '0912345678' }))).toContain('Email');
    expect(await msg(crewSignup(db, l.joinToken, { name: '王', email: 'a@x.co', phone: '12' }))).toContain('手機');
    const r1 = await crewSignup(db, l.joinToken, { name: '王小明', email: 'A@X.co', phone: '0912-345-678' });
    const r2 = await crewSignup(db, l.joinToken, { name: '王小明２', email: 'a@x.co', phone: '0912345678' });
    expect(r2).toMatchObject({ code: r1.code, again: true });
    await crewFriend(db, l.joinToken, r1.code);
    const st = await leadState(db, l.token, BASE);
    expect(st.crew).toHaveLength(1);
    expect(st.crew[0]).toMatchObject({ name: '王小明２', email: 'a@x.co', phone: '0912345678', friend: true, gateId: null });
  });

  it('分配＋一鍵寄：只寄已分配、有 Email、沒寄過的；再按 0 封；換位置要重寄；換人後舊連結失效', async () => {
    const l = await setupLead();
    const a = await crewSignup(db, l.joinToken, { name: '王小明', email: 'a@x.co', phone: '0912345678' });
    await crewSignup(db, l.joinToken, { name: '李美華', email: 'b@x.co', phone: '0912345679' });
    await crewSignup(db, l.joinToken, { name: '陳大同', email: 'c@x.co', phone: '0912345670' });
    await leadAction(db, l.token, { action: 'pos.add', names: ['5F右-A'] }, BASE);
    let st = await leadState(db, l.token, BASE);
    const id = (n: string) => st.crew.find((c) => c.name === n)!.id;
    const pos = (n: string) => st.positions.find((p) => p.name === n)!.id;
    await leadAction(db, l.token, { action: 'assign', gateId: pos('4F左-A'), crewId: id('王小明') }, BASE);
    await leadAction(db, l.token, { action: 'assign', gateId: pos('4F左-B'), crewId: id('李美華') }, BASE);
    const pv = await leadAction(db, l.token, { action: 'mail.preview' }, BASE) as { send: { id: number; email: string }[]; skipNoGate: number };
    expect(pv.send.map((x) => x.email).sort()).toEqual(['a@x.co', 'b@x.co']);
    expect(pv.skipNoGate).toBe(1);
    // 塞一個沒分配的人進 ids：伺服器擋掉
    expect(await leadAction(db, l.token, { action: 'mail.send', ids: [...pv.send.map((x) => x.id), id('陳大同')] }, BASE)).toEqual({ sent: 2 });
    expect((await mails()).map((x) => x.recipient).sort()).toEqual(['a@x.co', 'b@x.co']);
    expect((await mails())[0].content).toContain('/scan/');
    expect(await leadAction(db, l.token, { action: 'mail.send', ids: pv.send.map((x) => x.id) }, BASE)).toEqual({ sent: 0 });
    // 換人：4F左-A 改給陳大同 → 舊連結（已寄給王小明）失效
    const oldTok = tok['4F左-A'];
    const r = await leadAction(db, l.token, { action: 'assign', gateId: pos('4F左-A'), crewId: id('陳大同') }, BASE) as { renewed: boolean };
    expect(r.renewed).toBe(true);
    expect(await msg(gateInfo(db, oldTok))).toContain('不存在');
    st = await leadState(db, l.token, BASE);
    expect(st.crew.find((c) => c.name === '王小明')!.gateId).toBeNull();
    // 王小明改排到 5F右-A：他的舊信是 4F左-A 的 → 標「要重寄」，一鍵寄會寄給他和陳大同
    await leadAction(db, l.token, { action: 'assign', gateId: pos('5F右-A'), crewId: id('王小明') }, BASE);
    st = await leadState(db, l.token, BASE);
    expect(st.crew.find((c) => c.name === '王小明')!.mailStale).toBe(true);
    const pv2 = await leadAction(db, l.token, { action: 'mail.preview' }, BASE) as { send: { email: string; again: boolean }[] };
    expect(pv2.send.map((x) => x.email).sort()).toEqual(['a@x.co', 'c@x.co']);
    expect(pv2.send.find((x) => x.email === 'a@x.co')!.again).toBe(true);
    expect(a.code).toBeTruthy();
  });

  it('LINE 傳送：記錄時間、訊息含姓名位置連結；移除志工後連結換新；別的活動資料不受影響', async () => {
    const l = await setupLead();
    await crewSignup(db, l.joinToken, { name: '王小明', email: 'a@x.co', phone: '0912345678' });
    let st = await leadState(db, l.token, BASE);
    const cid = st.crew[0].id; const gid = st.positions.find((p) => p.name === '4F左-A')!.id;
    expect(await msg(leadAction(db, l.token, { action: 'line', crewId: cid }, BASE))).toContain('還沒分配');
    await leadAction(db, l.token, { action: 'assign', gateId: gid, crewId: cid }, BASE);
    st = await leadState(db, l.token, BASE);
    expect(st.crew[0].line).toContain('王小明');
    expect(st.crew[0].line).toContain('4F左-A');
    expect(st.crew[0].line).toContain(`/scan/${tok['4F左-A']}`);
    await leadAction(db, l.token, { action: 'line', crewId: cid }, BASE);
    expect((await leadState(db, l.token, BASE)).crew[0].lineAt).not.toBeNull();
    await leadAction(db, l.token, { action: 'crew.remove', crewId: cid }, BASE);
    expect(await msg(gateInfo(db, tok['4F左-A']))).toContain('不存在');
    expect((await leadState(db, l.token, BASE)).crew).toHaveLength(0);
    expect(await mails()).toHaveLength(0); // 全程沒按寄信就沒有信
  });

  it('狀態：打開連結＝已開啟、1 分鐘內有回報＝在線；練習張數', async () => {
    const l = await setupLead();
    const now = new Date('2026-12-05T19:00:00+08:00');
    await gateInfo(db, tok['4F左-A'], now);
    await scan(db, tok['4F左-A'], { qr }, now);
    const st = await leadState(db, l.token, BASE, new Date(now.getTime() + 30_000));
    const p = st.positions.find((x) => x.name === '4F左-A')!;
    expect(p).toMatchObject({ online: true, prac: 1, here: 0 });
    expect(p.openedAt).not.toBeNull();
    expect(p.kinds).toContain('我們的票');
    const later = await leadState(db, l.token, BASE, new Date(now.getTime() + 5 * 60_000));
    expect(later.positions.find((x) => x.name === '4F左-A')!.online).toBe(false);
    expect(later.positions.find((x) => x.name === '4F左-B')!.openedAt).toBeNull();
  });
});

describe('驗票管理頁驗證：只有負責人 Email；系統管理員直接進', () => {
  it('沒驗證不能看；Email 不對不寄；驗證碼對了這支手機可用；換 Email、換新連結後要重驗；停用時負責人不能用、系統管理員可以', async () => {
    await saveLead(db, 'admin', { name: '林組長', email: 'lead@example.com', lineId: 'lead123' });
    const l = await getLead(db);
    expect(await msg(leadState0(db, l.token, '', BASE))).toContain('驗證');
    expect(await msg(leadState0(db, l.token, 'random', BASE))).toContain('驗證');
    expect(await msg(sendLeadOtp(db, l.token, 'other@example.com'))).toContain('沒有權限');
    const now = new Date('2026-12-01T10:00:00+08:00');
    expect((await sendLeadOtp(db, l.token, 'LEAD@example.com', now)).sentTo).toBe('l***@example.com');
    expect(await msg(sendLeadOtp(db, l.token, 'lead@example.com', new Date(now.getTime() + 30_000)))).toContain('1 分鐘');
    const [n] = await db.select().from(t.notification).where(eq(t.notification.template, 'crew_otp'));
    expect(n.recipient).toBe('lead@example.com');
    const code = n.content.match(/驗證碼是 (\d{6})/)![1];
    expect(await msg(verifyLeadOtp(db, l.token, code === '000000' ? '111111' : '000000', now))).toContain('不對');
    const { token: dev } = await verifyLeadOtp(db, l.token, code, now);
    const st = await leadState0(db, l.token, dev, BASE, now);
    expect(st.asAdmin).toBe(false);
    expect(await msg(leadAction0(db, l.token, dev, { action: 'pos.add', names: ['2M-A'] }, BASE, now))).toBe('');
    // 演出當天 23:00 後失效
    expect(await msg(leadState0(db, l.token, dev, BASE, new Date('2026-12-09T23:30:00+08:00')))).toContain('驗證');
    // 停用：負責人不能用，系統管理員照樣可以看
    await setLeadActive(db, 'admin', false);
    expect(await msg(leadState0(db, l.token, dev, BASE, now))).toContain('停用');
    expect((await leadState0(db, l.token, ADM, BASE, now)).asAdmin).toBe(true);
    await setLeadActive(db, 'admin', true);
    // 換負責人 Email：已驗證的手機要重驗
    await saveLead(db, 'admin', { name: '林組長', email: 'new@example.com', lineId: 'lead123' });
    expect(await msg(leadState0(db, l.token, dev, BASE, now))).toContain('驗證');
  });
});

describe('負責人設定驗票位置', () => {
  it('新增、改名（不能重名）、停用（連結不能用）、刪除（已有正式入場的不能刪）', async () => {
    await saveLead(db, 'admin', { name: '林組長', email: 'lead@example.com', lineId: '' });
    const l = await getLead(db);
    await leadAction(db, l.token, { action: 'pos.add', names: ['2M-A', '2M-B'] }, BASE);
    let st = await leadState(db, l.token, BASE);
    const pid = (n: string) => st.positions.find((p) => p.name === n)!.id;
    expect(await msg(leadAction(db, l.token, { action: 'pos.edit', gateId: pid('2M-A'), name: '2M-B' }, BASE))).toContain('已經有');
    await leadAction(db, l.token, { action: 'pos.edit', gateId: pid('2M-A'), name: '2M 左門-A' }, BASE);
    st = await leadState(db, l.token, BASE);
    expect(st.positions.map((p) => p.name)).toContain('2M 左門-A');
    await leadAction(db, l.token, { action: 'pos.edit', gateId: pid('4F左-A'), active: false }, BASE);
    expect(await msg(gateInfo(db, tok['4F左-A']))).toContain('停用');
    // 4F左-B 有正式入場紀錄：不能刪
    await scan(db, tok['4F左-B'], { qr }, after);
    expect(await msg(leadAction(db, l.token, { action: 'pos.delete', gateId: pid('4F左-B') }, BASE))).toContain('不能刪除');
    // 2M-B 有人、有練習：可以刪，人回到未分配
    const c = await crewSignup(db, l.joinToken, { name: '王', email: 'w@x.co', phone: '0912345678' });
    st = await leadState(db, l.token, BASE);
    await leadAction(db, l.token, { action: 'assign', gateId: pid('2M-B'), crewId: st.crew[0].id }, BASE);
    await leadAction(db, l.token, { action: 'pos.delete', gateId: pid('2M-B') }, BASE);
    st = await leadState(db, l.token, BASE);
    expect(st.positions.map((p) => p.name)).not.toContain('2M-B');
    expect(st.crew[0].gateId).toBeNull();
    expect(c.code).toBeTruthy();
  });
});

describe('公告、求助、紅色紀錄', () => {
  it('公告依對象出現、已讀統計；求助 10 秒內不能連送、送協調帶票；正式驗票每次紅色都記；清除練習連練習求助一起清', async () => {
    const { floorOf, postHelp, readNotice } = await import('@/lib/crewComms');
    expect([floorOf('4F左-A'), floorOf('2M-A'), floorOf('5樓右'), floorOf('服務台')]).toEqual(['4F', '2M', '5F', '']);
    await saveLead(db, 'admin', { name: '林', email: 'lead@example.com', lineId: '' });
    const l = await getLead(db);
    await leadAction(db, l.token, { action: 'pos.add', names: ['5F右-A'] }, BASE);
    for (const [n, e] of [['甲', 'a@x.co'], ['乙', 'b@x.co'], ['丙', 'c@x.co']]) await crewSignup(db, l.joinToken, { name: n, email: e, phone: '0912345678' });
    let st = await leadState(db, l.token, BASE);
    const pid = (n: string) => st.positions.find((p) => p.name === n)!.id;
    const cid = (n: string) => st.crew.find((c) => c.name === n)!.id;
    await leadAction(db, l.token, { action: 'assign', gateId: pid('4F左-A'), crewId: cid('甲') }, BASE);
    await leadAction(db, l.token, { action: 'assign', gateId: pid('4F左-B'), crewId: cid('乙') }, BASE);
    await leadAction(db, l.token, { action: 'assign', gateId: pid('5F右-A'), crewId: cid('丙') }, BASE);
    expect(await msg(leadAction(db, l.token, { action: 'notice.post', text: ' ', target: 'all' }, BASE))).toContain('內容');
    await leadAction(db, l.token, { action: 'notice.post', text: '全部：19:20 帶位', target: 'all' }, BASE);
    await leadAction(db, l.token, { action: 'notice.post', text: '4F 餘位 18 排', target: 'floor:4F' }, BASE);
    await leadAction(db, l.token, { action: 'notice.post', text: '只給丙', target: `gate:${pid('5F右-A')}` }, BASE);
    const iA = await gateInfo(db, tok['4F左-A'], before);
    expect(iA.notices.map((n) => n.text)).toEqual(['4F 餘位 18 排', '全部：19:20 帶位']);
    st = await leadState(db, l.token, BASE);
    expect(st.floors).toEqual(['4F', '5F']);
    const tokC = (await (await import('@/lib/ticket')).listGates(db)).find((g) => g.name === '5F右-A')!.token;
    expect((await gateInfo(db, tokC, before)).notices.map((n) => n.text)).toEqual(['只給丙', '全部：19:20 帶位']);
    const gA = { id: pid('4F左-A'), eventId: 1, name: '4F左-A' };
    await readNotice(db, gA, iA.notices[1].id);
    expect(await msg(readNotice(db, gA, st.notices.find((n) => n.text === '只給丙')!.id))).toContain('找不到');
    st = await leadState(db, l.token, BASE);
    const all = st.notices.find((n) => n.text.startsWith('全部'))!;
    expect(all).toMatchObject({ read: 1, total: 3 });
    expect(all.unread.join()).toContain('乙');
    // 求助（練習時間內送的）
    const now = new Date('2026-12-09T16:00:00+08:00');
    await postHelp(db, gA, { kind: 'dispute', ticket: { serial: 'X-1', label: '2 樓 3 排 1 號', holder: '王大明', prevAt: now.toISOString(), prevGate: '4F左-B' } }, now);
    expect(await msg(postHelp(db, gA, { kind: 'support' }, new Date(now.getTime() + 5000)))).toContain('剛剛送過');
    await postHelp(db, gA, { kind: 'wristband', text: '剩 5 個' }, new Date(now.getTime() + 15_000));
    st = await leadState(db, l.token, BASE);
    expect(st.openHelps).toBe(2);
    expect(st.helps[1]).toMatchObject({ kind: 'dispute', by: '甲', practice: true, ticket: { holder: '王大明' } });
    // 練習 3-3（送過求助）、3-4（讀過公告）
    expect(st.positions.find((p) => p.name === '4F左-A')!.done).toEqual(expect.arrayContaining(['3-3', '3-4']));
    expect(st.positions.find((p) => p.name === '4F左-B')!.done).not.toContain('3-3');
    expect(st.practiceItems).toHaveLength(12);
    await leadAction(db, l.token, { action: 'help.status', id: st.helps[0].id, status: 'done' }, BASE);
    expect((await leadState(db, l.token, BASE)).openHelps).toBe(1);
    expect((await gateInfo(db, tok['4F左-A'], before)).helps[0]).toMatchObject({ kind: 'wristband', status: 'done' });
    // 紅色紀錄：只有正式驗票才記
    await scan(db, tok['4F左-A'], { qr }, before);
    await scan(db, tok['4F左-A'], { qr }, before);
    expect(await db.select().from(t.checkinAttempt)).toHaveLength(0);
    await scan(db, tok['4F左-A'], { qr }, after);
    await scan(db, tok['4F左-B'], { qr }, after);
    await scan(db, tok['4F左-B'], { qr: 'HELLO' }, after);
    st = await leadState(db, l.token, BASE);
    expect(st.attempts.map((a) => a.result)).toEqual(['invalid', 'used']);
    expect(st.attempts[1]).toMatchObject({ gate: '4F左-B', prevGate: '4F左-A', label: expect.stringContaining('王大明') });
    // 清除練習：練習時送的求助一起清
    await clearPractice(db, 'admin');
    expect((await leadState(db, l.token, BASE)).helps).toHaveLength(0);
  });
});

describe('年代 QR 時間：即時畫面還是截圖', () => {
  it('解析實測樣本的日時分秒；跨月；第一次入場存 QR 原文，糾紛時兩邊都看得到', async () => {
    const { eraQrTime, eraQrNote } = await import('@/lib/eraQr');
    const n1 = new Date('2026-11-30T16:30:00+08:00');
    expect(eraQrTime('C136DSP1IJTKM9-2908271802B', n1)!.toISOString()).toBe(new Date('2026-11-29T08:27:18+08:00').toISOString());
    expect(eraQrTime('C136DSP1IGZA94-1611073502Z', n1)!.toISOString()).toBe(new Date('2026-11-16T11:07:35+08:00').toISOString());
    // 12/1 看到 30 日的＝上個月
    expect(eraQrTime('C136DSP1IJTKM9-3023000002B', new Date('2026-12-01T09:00:00+08:00'))!.toISOString()).toBe(new Date('2026-11-30T23:00:00+08:00').toISOString());
    expect(eraQrTime('D136DSP1IL8XQYN', n1)).toBeNull();
    expect(eraQrNote('C136DSP1IJTKM9-3016290002B', n1)).toBe('即時畫面');
    expect(eraQrNote('C136DSP1IJTKM9-3016000002B', n1)).toContain('30 分鐘前');
    expect(eraQrNote('C136DSP1IJTKM9-2908271802B', n1)).toContain('截圖或列印');
    // 第一個人用 2 天前的截圖進場；第二個人拿即時畫面 → 已入場過，兩邊都標出來
    const r1 = await scan(db, tok['4F左-A'], { qr: 'C136DSP1IGZA94-0717010002Z' }, after);
    expect(r1).toMatchObject({ result: 'ok', isEra: true, qrNote: expect.stringContaining('2 天前') });
    const r2 = await scan(db, tok['4F左-B'], { qr: 'C136DSP1IGZA94-0917050002Z' }, new Date(after.getTime() + 4 * 60_000));
    expect(r2).toMatchObject({ result: 'used', qrNote: '即時畫面', prevQrNote: expect.stringContaining('截圖或列印') });
    const [c] = await db.select().from(t.checkin);
    expect(c.raw).toBe('C136DSP1IGZA94-0717010002Z');
    const [a] = await db.select().from(t.checkinAttempt);
    expect(a.label).toContain('這次：即時畫面');
    expect(a.label).toContain('第一次：截圖或列印');
  });
});

describe('一次性交接 QR（現場新人）', () => {
  it('5 分鐘、只能用一次；填姓名手機才拿到連結；原本有人就換新連結；不會被寄信；用驗票頁掃會提示用相機', async () => {
    const { createHandoff, handoffInfo, redeemHandoff } = await import('@/lib/crew');
    await saveLead(db, 'admin', { name: '林', email: 'lead@example.com', lineId: '' });
    const l = await getLead(db);
    await crewSignup(db, l.joinToken, { name: '舊人', email: 'old@x.co', phone: '0912345678' });
    let st = await leadState(db, l.token, BASE);
    const gid = st.positions.find((p) => p.name === '4F左-A')!.id;
    await leadAction(db, l.token, { action: 'assign', gateId: gid, crewId: st.crew[0].id }, BASE);
    await gateInfo(db, tok['4F左-A']); // 舊人打開過
    const now = new Date('2026-12-09T17:30:00+08:00');
    const h = await createHandoff(db, 1, 'lead', gid, BASE, now);
    expect(h).toMatchObject({ gate: '4F左-A', replaces: '舊人' });
    const code = h.url.split('/h/')[1];
    expect((await handoffInfo(db, code, now)).gate).toBe('4F左-A');
    expect(await msg(redeemHandoff(db, code, { name: '', phone: '0911' }, now))).toContain('姓名');
    expect(await msg(redeemHandoff(db, code, { name: '新人', phone: '0911' }, now))).toContain('手機');
    expect(await msg(redeemHandoff(db, code, { name: '新人', phone: '0911222333' }, new Date(now.getTime() + 6 * 60_000)))).toContain('過期');
    const r = await redeemHandoff(db, code, { name: '新人', phone: '0911222333' }, new Date(now.getTime() + 60_000));
    expect(r.gate).toBe('4F左-A');
    expect(r.token).not.toBe(tok['4F左-A']);
    expect(await msg(gateInfo(db, tok['4F左-A']))).toContain('不存在');
    expect((await gateInfo(db, r.token)).gate).toBe('4F左-A');
    expect(await msg(redeemHandoff(db, code, { name: '別人', phone: '0911222444' }, new Date(now.getTime() + 90_000)))).toContain('用過');
    st = await leadState(db, l.token, BASE);
    expect(st.crew.find((c) => c.name === '新人')).toMatchObject({ gateId: gid, walkin: true, email: '', phone: '0911222333' });
    expect(st.crew.find((c) => c.name === '舊人')!.gateId).toBeNull();
    const pv = await leadAction(db, l.token, { action: 'mail.preview' }, BASE) as { send: unknown[] };
    expect(pv.send).toHaveLength(0);
    // 用驗票頁掃到報到 QR
    expect(await scan(db, tok['4F左-B'], { qr: h.url }, after)).toMatchObject({ result: 'invalid', reason: expect.stringContaining('相機') });
    // 沒人、沒開過的位置：連結不換
    await leadAction(db, l.token, { action: 'pos.add', names: ['5F右-A'] }, BASE);
    st = await leadState(db, l.token, BASE);
    const g5 = (await (await import('@/lib/ticket')).listGates(db)).find((g) => g.name === '5F右-A')!;
    const h2 = await createHandoff(db, 1, 'lead', g5.id, BASE, now);
    const r2 = await redeemHandoff(db, h2.url.split('/h/')[1], { name: '第二位', phone: '0911222555' }, now);
    expect(r2.token).toBe(g5.token);
    // 同一個手機重新報到（換位置）：沿用原本那筆，不會多一個人
    const h3 = await createHandoff(db, 1, 'lead', gid, BASE, now);
    await redeemHandoff(db, h3.url.split('/h/')[1], { name: '第二位', phone: '0911222555' }, now);
    st = await leadState(db, l.token, BASE);
    expect(st.crew.filter((c) => c.name === '第二位')).toHaveLength(1);
    expect(st.crew.find((c) => c.name === '第二位')!.gateId).toBe(gid);
  });
});

describe('處理台：沒有 QR 入場（12-05）', () => {
  it('只有 2M／3F 能設處理台；不是處理台搜不到電話、不能沒 QR 入場；處理台要填姓名手機，記到紅色紀錄', async () => {
    const { searchTickets, listGates } = await import('@/lib/ticket');
    await saveLead(db, 'admin', { name: '林', email: 'lead@example.com', lineId: '' });
    const l = await getLead(db);
    await leadAction(db, l.token, { action: 'pos.add', names: ['3F左-B'] }, BASE);
    let st = await leadState(db, l.token, BASE);
    const p4 = st.positions.find((p) => p.name === '4F左-A')!; const p3 = st.positions.find((p) => p.name === '3F左-B')!;
    expect([p4.deskOk, p3.deskOk]).toEqual([false, true]);
    expect(await msg(leadAction(db, l.token, { action: 'pos.edit', gateId: p4.id, desk: true }, BASE))).toContain('2M、3F');
    await leadAction(db, l.token, { action: 'pos.edit', gateId: p3.id, desk: true }, BASE);
    const t3 = (await listGates(db)).find((g) => g.name === '3F左-B')!.token;
    expect((await gateInfo(db, t3, after)).desk).toBe(true);
    // 不是處理台：看得到座位，但沒有序號、電話，不能入場
    const f4 = await searchTickets(db, tok['4F左-A'], '王大明', after);
    expect(f4[0]).toMatchObject({ deskOnly: true, serial: '' });
    expect(f4[0].buyerPhone).toBeUndefined();
    // 處理台：有購票人電話
    const f3 = await searchTickets(db, t3, '王大明', after);
    expect(f3[0]).toMatchObject({ noQr: true, buyer: '購票人 王大明', buyerPhone: '0912345678' });
    const serial = f3[0].serial;
    expect(await scan(db, tok['4F左-A'], { serial, noQr: { name: '群友', phone: '0911222333', reason: '購票人電話確認' } }, after)).toMatchObject({ result: 'invalid', reason: expect.stringContaining('處理台') });
    expect(await scan(db, t3, { serial, noQr: { name: '群友', phone: '0911', reason: '' } }, after)).toMatchObject({ result: 'invalid', reason: expect.stringContaining('手機') });
    expect(await scan(db, t3, { serial, noQr: { name: '群友', phone: '0911-222-333', reason: '購票人電話確認' } }, after)).toMatchObject({ result: 'ok' });
    st = await leadState(db, l.token, BASE);
    expect(st.attempts.find((a) => a.result === 'noqr')).toMatchObject({ gate: '3F左-B', reason: expect.stringContaining('群友 0911222333') });
    // 搜排號（手上有貴賓券）不受影響、也不顯示電話
    const bySeat = await searchTickets(db, tok['4F左-A'], '99-1', before);
    expect(bySeat.every((x) => x.buyerPhone === undefined)).toBe(true);
    // 改名成 4F：處理台自動關掉
    await leadAction(db, l.token, { action: 'pos.edit', gateId: p3.id, name: '4F右-B' }, BASE);
    expect((await leadState(db, l.token, BASE)).positions.find((p) => p.id === p3.id)!.desk).toBe(false);
    // 練習時大家都能練 3-2
    const pr = await searchTickets(db, tok['4F左-A'], '練習生', before);
    expect(pr[0]).toMatchObject({ noQr: true, serial: 'P-0032' });
    expect(await scan(db, tok['4F左-A'], { serial: 'P-0032', noQr: { name: '測試', phone: '0911222333', reason: '購票人電話確認' } }, before)).toMatchObject({ result: 'ok', pItem: '3-2' });
  });
});
