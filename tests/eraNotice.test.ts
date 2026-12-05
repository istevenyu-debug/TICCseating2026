import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createPgliteDb, type Db } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { dispatchQueued, eraNoticeMail, saveNotifyConfig, type Senders } from '@/lib/notify';
import { noticePreview, noticeSend, noticeTest, saveMail2, saveNoticeCfg, uploadBuyers } from '@/lib/eraNotice';

let db: Db;
const REG = (eventId: number) => ({ eventId, name: '測試群', headName: '群主', headPhone: '0911000000' } as never);
const msg = async (p: Promise<unknown>) => { try { await p; return ''; } catch (e) { return (e as Error).message; } };
const row = (no: string, seat: string, pickup: string, buyer: string, email: string, phone = '0912345678') => ({ ticketNo: no, seat, pickup, buyer, email, phone, ticketType: '全票' });

beforeEach(async () => {
  db = await createPgliteDb();
  await seedVenue(db);
  await createEvent(db, { name: '古儒吉大師課程', showAt: new Date('2026-12-09T19:30:00+08:00') });
});

function fake() {
  const sent: { from: string; to: string; subject: string; html?: string }[] = [];
  const s: Senders = {
    email: async (c, to, subject, _text, extra) => { sent.push({ from: c.user, to, subject, html: extra?.html }); },
    sms: async () => undefined,
  };
  return { s, sent };
}

describe('年代買方行前通知', () => {
  it('依 Email 合併一人一封；電子／紙本提醒；排除名單；沒 Email 另列；同一 Email 不重寄；用第二信箱寄', async () => {
    await uploadBuyers(db, 'admin', [
      row('ER2611130000062-1', '3樓-14排-19號', '電子票券', '王小明', 'Wang@Example.com'),
      row('ER2611130000062-2', '3樓-14排-20號', '國內郵寄', '王小明', 'wang@example.com'),
      row('ER2611130000070-1', '4樓-30排-14號', '電子票券', '李美華', 'lee@example.com'),
      row('ER2611130000080-1', '5樓-43排-11號', '電子票券', '主辦單位', 'office@example.com'),
      row('ER2611130000090-1', '5樓-43排-12號', '國內郵寄', '陳大同', '', '0933000111'),
      { ...row('小計', '', '', '', ''), ticketNo: '小計' },
    ]);
    await saveNoticeCfg(db, 'admin', { exclude: '主辦單位', contact: '王小姐 0912-000-000', body: '18:30 開放入場\n交通資訊：https://example.com/map', testEmail: 'me@example.com' });
    let pv = await noticePreview(db);
    expect(pv).toMatchObject({ total: 5, exList: 1, exJoin: 0, sendN: 2 });
    expect(pv.noEmail).toEqual([expect.objectContaining({ buyer: '陳大同', phone: '0933000111' })]);
    const w = pv.send.find((g) => g.email === 'wang@example.com')!;
    expect(w).toMatchObject({ paper: true, e: true, seats: ['3樓-14排-19號', '3樓-14排-20號'] });
    // 沒設第二信箱不能寄
    expect(await msg(noticeSend(db, 'admin', pv.send.map((g) => g.email)))).toContain('第二寄件信箱');
    await saveMail2(db, 'admin', { user: 'notice2@gmail.com', pass: 'abcdabcdabcdabcd', fromName: '生活的藝術' });
    await saveNotifyConfig(db, 'admin', { 'email.user': 'main@gmail.com', 'email.pass': 'abcdabcdabcdabcd' });
    // 塞一個名單外的 Email：伺服器擋掉
    expect(await noticeSend(db, 'admin', [...pv.send.map((g) => g.email), 'office@example.com', 'x@x.co'])).toEqual({ sent: 2 });
    expect(await noticeSend(db, 'admin', pv.send.map((g) => g.email))).toEqual({ sent: 0 });
    pv = await noticePreview(db);
    expect(pv).toMatchObject({ sendN: 0, sentBefore: 2 });
    const ns = await db.select().from(t.notification).where(eq(t.notification.template, 'era_notice'));
    const wn = ns.find((n) => n.recipient === 'wang@example.com')!;
    expect(wn.content).toContain('王小明 您好');
    expect(wn.content).toContain('3樓-14排-19號、3樓-14排-20號');
    expect(wn.content).toContain('年代售票');
    expect(wn.content).toContain('紙本票');
    expect(wn.content).toContain('王小姐');
    expect(ns.find((n) => n.recipient === 'lee@example.com')!.content).not.toContain('紙本票');
    // 寄送：第二信箱、網址可點
    const f = fake();
    await dispatchQueued(db, f.s);
    expect(f.sent.map((x) => [x.from, x.to])).toEqual([['notice2@gmail.com', 'wang@example.com'], ['notice2@gmail.com', 'lee@example.com']]);
    expect(f.sent[0].subject).toBe('【古儒吉大師課程】行前通知');
    expect(f.sent[0].html).toContain('href="https://example.com/map"');
    // 測試信：寄到測試信箱，不算寄過
    await noticeTest(db, 'admin');
    await dispatchQueued(db, f.s);
    expect(f.sent.at(-1)).toMatchObject({ to: 'me@example.com', subject: expect.stringContaining('測試') });
    // 重新上傳名單：寄過的照樣不重寄
    await uploadBuyers(db, 'admin', [row('ER2611130000062-1', '3樓-14排-19號', '電子票券', '王小明', 'wang@example.com'), row('ER2611130000099-1', '4樓-1排-1號', '電子票券', '新買的', 'new@example.com')]);
    expect((await noticePreview(db)).send.map((g) => g.email)).toEqual(['new@example.com']);
  });

  it('揪團已對到的訂單自動排除', async () => {
    await uploadBuyers(db, 'admin', [row('ER2611130000062-1', '3樓-14排-19號', '電子票券', '群主', 'g@example.com'), row('ER2611130000070-1', '4樓-1排-1號', '電子票券', '別人', 'o@example.com')]);
    const [ev] = await db.select().from(t.event);
    const [reg] = await db.insert(t.joinReg).values(REG(ev.id)).returning({ id: t.joinReg.id });
    await db.insert(t.joinReport).values({ eventId: ev.id, regId: reg.id, qty: 1, orderNo: 'ER2611130000062' } as never);
    const pv = await noticePreview(db);
    expect(pv.exJoin).toBe(1);
    expect(pv.send.map((g) => g.email)).toEqual(['o@example.com']);
  });

  it('每天上限：到上限就留在佇列，不擋其他信；第二信箱沒設就不寄', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`ER26111300001${String(i).padStart(2, '0')}-1`, `4樓-1排-${i + 1}號`, '電子票券', `買家${i}`, `b${i}@example.com`));
    await uploadBuyers(db, 'admin', rows);
    await saveNoticeCfg(db, 'admin', { cap: 10 });
    await saveMail2(db, 'admin', { user: 'notice2@gmail.com', pass: 'abcdabcdabcdabcd', fromName: '' });
    await saveNotifyConfig(db, 'admin', { 'email.user': 'main@gmail.com', 'email.pass': 'abcdabcdabcdabcd' });
    const pv = await noticePreview(db);
    await noticeSend(db, 'admin', pv.send.map((g) => g.email));
    await db.insert(t.notification).values({ channel: 'email', template: 'test', recipient: 'other@example.com', content: '其他信' });
    const f = fake();
    await dispatchQueued(db, f.s);
    // 一輪 20 封：上限 10 封之後停（同一輪最多多寄幾封），其他信照樣寄出
    const eraSent = f.sent.filter((x) => x.from === 'notice2@gmail.com').length;
    expect(eraSent).toBeGreaterThanOrEqual(10);
    expect(eraSent).toBeLessThanOrEqual(12);
    expect(f.sent.some((x) => x.to === 'other@example.com' && x.from === 'main@gmail.com')).toBe(true);
    expect(eraNoticeMail('【演出】行前通知\n王 您好：\n看這裡 https://a.example.com/x').html).toContain('<a href="https://a.example.com/x"');
  });
});

describe('行前通知整理（12-06）', () => {
  it('主旨移出內文、拿掉重複問候、不要截圖、座位與票放最前面', async () => {
    const { tidyCfg, noticeText } = await import('@/lib/eraNotice');
    const c = tidyCfg({ subject: '行前通知', body: '主旨：【行前通知】12/9 古儒吉大師課程｜入場時間\n\n親愛的朋友您好：\n感謝您報名\n② 出示：電子 QR Code 或實體票券（電子票券請於年代 App 開啟 QR Code）',
      eTip: '電子票：請事先在「年代售票」App 打開您的票券，入場前可先截圖備用。', paperTip: '紙本票：請記得攜帶紙本票券入場。', contact: '', exclude: '', testEmail: '', cap: 450 });
    expect(c.subject).toBe('【行前通知】12/9 古儒吉大師課程｜入場時間');
    expect(c.body).not.toContain('主旨');
    expect(c.body).not.toContain('親愛的朋友');
    expect(c.body).toContain('請看上方「您的票」');
    expect(c.eTip).toContain('不要用截圖');
    const txt = noticeText('古儒吉', c, { buyer: '陳怡禎', seats: ['3樓-13排-9號'], paper: false, e: true }).split('\n');
    expect(txt[0]).toBe('【行前通知】12/9 古儒吉大師課程｜入場時間');
    expect(txt[1]).toBe('陳怡禎 您好：');
    expect(txt[2]).toBe('【您的座位】3樓-13排-9號');
    expect(txt[3]).toContain('【您的票】電子票');
    expect(txt[4]).toBe('感謝您報名');
    expect(tidyCfg(c)).toEqual(c); // 再整理一次不變
  });
});
