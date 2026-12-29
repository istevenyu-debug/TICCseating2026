import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { createPgliteDb, type Db } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { ensureFloor3 } from '@/lib/floor';
import { presetFloor3 } from '@/lib/join';
import { cashRegroupDeleted, cashSetCat, cashCancel, cashResend, cashSale, cashSeatMap, listCash } from '@/lib/cash';
import { editInvoiceBuyer } from '@/lib/einvoice';
import { applyBundlePresets, saveBundleSnapshot } from '@/lib/admin';
import { createVip } from '@/lib/vip';
import { saveEinvConfig } from '@/lib/einvoice';
import { salesOverview } from '@/lib/sales';
import { boardData } from '@/lib/checkinBoard';
import { ticketMail } from '@/lib/notify';
import { listPreorders } from '@/lib/preorder';
import { createGates, listGates, scan, searchTickets } from '@/lib/ticket';
import { setLiveAt } from '@/lib/practice';

let db: Db;
const msg = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message);
beforeEach(async () => {
  db = await createPgliteDb();
  await seedVenue(db);
  await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 });
  await ensureFloor3(db);
  await presetFloor3(db, '網管', 'side');
  await presetFloor3(db, '網管', 'middle');
  await presetFloor3(db, '網管', 'sideSale');
});
const base = { name: '王小明', amount: 6000, receiver: '秘書長', mailTo: 'me@example.com', inv: { type: 'none' as const } };

describe('現金購票（12-01）', () => {
  it('2 樓 1–12 排＋三樓兩側都能劃；收款人必填；QR 寄給操作的人；算已售、算應驗；不進四', async () => {
    const side = (await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'R2'))).limit(1))[0].id;
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['5-1'], receiver: ' ' }))).toContain('收款人');
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['13-1'] }))).toContain('1–12');
    const mid = (await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'C0'))).limit(1))[0].id;
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: [mid] }))).toContain('只能劃');
    const r = await cashSale(db, '網管', { ...base, seatIds: ['5-1', side] });
    expect(r.orderNo).toMatch(/^C\d+-\d{5}$/);
    const [o] = await db.select().from(t.orders).where(eq(t.orders.id, r.orderId));
    expect([o.status, o.vip, o.amount]).toEqual(['paid', false, 6000]);
    const seats = await db.select().from(t.orderSeat).where(eq(t.orderSeat.orderId, o.id));
    expect(seats.reduce((a, s) => a + s.unitPrice, 0)).toBe(6000);
    // 12-15：QR 一律不寄
    expect(await db.select().from(t.notification).where(eq(t.notification.orderId, o.id))).toEqual([]);
    const { html } = await ticketMail(db, o.id, '【萬變中】王小明 您好');
    expect(html).toContain('序號');
    // 已有人的不能再劃
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['5-1'] }))).toContain('不能劃');
    // 座位圖：剛劃的變成已有人
    const m = await cashSeatMap(db);
    expect(m.seats.find((s) => s.id === '5-1')!.status).toBe('sold');
    // 銷售總表：一般買方賣出就算；驗票看板：依樓層「2M 單賣」「3F 單賣」（不另標現金購票）
    const s = (await salesOverview(db))!;
    expect(s.hall.find((h) => h.key === '2M')!.sold).toBe(1);
    expect(s.hall.find((h) => h.key === '3F側')!.sold).toBe(1);
    const bx = (await boardData(db)).boxes;
    expect(bx.find((b) => b.name === '2M 單賣')?.total).toBe(1);
    expect(bx.find((b) => b.name === '3F 單賣')?.total).toBe(1);
    expect(bx.some((b) => b.name === '現金購票')).toBe(false);
    // 四 看不到；現金清單看得到
    expect((await listPreorders(db)).some((p) => p.no === r.orderNo)).toBe(false);
    const l = await listCash(db);
    expect(l.map((x) => [x.no, x.receiver, x.amount, x.invoice])).toEqual([[r.orderNo, '秘書長', 6000, '沒有發票']]);
    // 招待（VIP）不會用到「現金購票」方案
    const v = await createVip(db, '網管', { name: '貴賓', phone: '', email: '', seatIds: ['6-1'], mode: 'none', cat: 'VIP' });
    const [vo] = await db.select({ name: t.combo.name }).from(t.orders).innerJoin(t.combo, eq(t.combo.id, t.orders.comboId)).where(eq(t.orders.id, v.orderId));
    expect(vo.name).not.toBe('現金購票');
  });

  it('發票可選：公司統編（即開）會開立；格式錯擋下；0 元不能開', async () => {
    await saveEinvConfig(db, 'admin', { enabled: '1', mode: 'mock', timing: 'auto' }, '網管測試');
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['5-1'], inv: { type: 'company', code: '12345678', title: '甲公司' } }))).toContain('統一編號');
    expect(await msg(cashSale(db, '網管', { ...base, amount: 0, seatIds: ['5-1'], inv: { type: 'member', email: 'a@b.com' } }))).toContain('0 元');
    const r = await cashSale(db, '網管', { ...base, seatIds: ['5-1', '5-2'], inv: { type: 'company', code: '04595257', title: '甲公司' } });
    expect(r.invoice?.status).toBeDefined();
    const inv = await db.select().from(t.invoice).where(eq(t.invoice.preorderId, r.preorderId));
    expect(inv).toHaveLength(1);
    expect(inv[0].amount).toBe(6000);
    // 暫時不開：即開設定下也只放待開
    await saveEinvConfig(db, 'admin', { enabled: '1', mode: 'mock', timing: 'auto' }, '網管測試');
    const r2 = await cashSale(db, '網管', { ...base, seatIds: ['6-1'], inv: { type: 'member', email: 'a@b.com', later: true } });
    const [i2] = await db.select().from(t.invoice).where(eq(t.invoice.preorderId, r2.preorderId));
    expect(i2.status).toBe('pending');
    const r3 = await cashSale(db, '網管', { ...base, seatIds: ['6-2'], inv: { type: 'member', email: 'a@b.com' } });
    const [i3] = await db.select().from(t.invoice).where(eq(t.invoice.preorderId, r3.preorderId));
    expect(i3.status).toBe('issued');
  });

  it('三樓兩側的票，對方拿年代貴賓券來：驗票頁搜排號找得到我們這一席，按入場後 QR 就變已入場（不會一席兩人）', async () => {
    await setLiveAt(db, 'test', '2020-01-01T00:00:00Z');
    await createGates(db, 'admin', ['3F']);
    const tok = (await listGates(db))[0].token;
    const [sd] = await db.select({ id: t.venueSeat.id, rowNo: t.venueSeat.rowNo, seatNo: t.venueSeat.seatNo }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'R2'))).limit(1);
    await cashSale(db, '網管', { ...base, name: '陳小姐', seatIds: [sd.id] });
    const f = await searchTickets(db, tok, `${sd.rowNo}-${parseInt(sd.seatNo, 10)}`);
    expect(f).toHaveLength(1);
    expect([f[0].holderName, f[0].entered, f[0].note]).toEqual(['陳小姐', null, expect.stringContaining('貴賓券')]);
    expect(await scan(db, tok, { serial: f[0].serial })).toMatchObject({ result: 'ok', manual: true });
    expect((await searchTickets(db, tok, `${sd.rowNo}排${parseInt(sd.seatNo, 10)}號`))[0].entered).not.toBeNull();
  });

  it('12-06：現金購票重寄 QR 到別的 Email（三樓也可）；待開發票可以改寄送 Email', async () => {
    await saveEinvConfig(db, 'admin', { enabled: '1', mode: 'mock', timing: 'review' }, '網管測試');
    const [sd] = await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'R2'))).limit(1);
    const r = await cashSale(db, '網管', { ...base, seatIds: [sd.id], inv: { type: 'member', email: 'old@x.com' } });
    expect(await msg(cashResend(db, '網管', r.orderId, 'bad'))).toContain('格式');
    await cashResend(db, '網管', r.orderId, 'Buyer@X.com');
    const ns = await db.select().from(t.notification).where(eq(t.notification.orderId, r.orderId));
    expect(ns.map((n) => n.recipient)).toEqual(['buyer@x.com']);
    const { html } = await ticketMail(db, r.orderId, ns[0].content);
    expect(html).toContain('序號');
    const [inv] = await db.select().from(t.invoice).where(eq(t.invoice.preorderId, r.preorderId));
    expect(inv.status).toBe('pending');
    expect(await msg(editInvoiceBuyer(db, inv.id, '網管', { invType: 'member', invCode: '', invTitle: '', email: 'x' }))).toContain('格式');
    await editInvoiceBuyer(db, inv.id, '網管', { invType: 'member', invCode: '', invTitle: '', email: 'New@x.com' });
    const [po] = await db.select().from(t.preorder).where(eq(t.preorder.id, r.preorderId));
    expect(po.email).toBe('new@x.com');
    // 不填 Email＝不改
    await editInvoiceBuyer(db, inv.id, '網管', { invType: 'member', invCode: '', invTitle: '' });
    expect((await db.select().from(t.preorder).where(eq(t.preorder.id, r.preorderId)))[0].email).toBe('new@x.com');
  });

  it('12-07：刪除現金購票，座位放回可售、可重劃；已開立發票要先作廢', async () => {
    const r = await cashSale(db, '網管', { ...base, seatIds: ['5-1', '5-2'] });
    expect(await msg(cashCancel(db, '網管', r.orderId, ' '))).toContain('原因');
    expect(await cashCancel(db, '網管', r.orderId, '劃錯重開')).toMatchObject({ freed: 2 });
    expect(await msg(cashCancel(db, '網管', r.orderId, '再刪'))).toContain('已經刪除');
    const es = await db.select().from(t.eventSeat).where(inArray(t.eventSeat.seatId, ['5-1', '5-2']));
    expect(es.map((x) => x.status)).toEqual(['free', 'free']);
    expect((await listCash(db)).find((x) => x.no === r.orderNo)?.status).toBe('cancelled');
    const r2 = await cashSale(db, '網管', { ...base, seatIds: ['5-1'] });
    expect(r2.seats).toBeTruthy();
    await saveEinvConfig(db, 'admin', { enabled: '1', mode: 'mock', timing: 'auto' }, '網管測試');
    const r3 = await cashSale(db, '網管', { ...base, seatIds: ['5-3'], inv: { type: 'member', email: 'a@x.com' } });
    expect(r3.invoice?.status).toBe('issued');
    expect(await msg(cashCancel(db, '網管', r3.orderId, '劃錯'))).toContain('作廢');
  });

  it('12-08：現金購票分類（網紅／記者）＋銷售總表分類、收費／未收費、單價報表（年代收／自己收）', async () => {
    const side = (await db.select({ id: t.venueSeat.id }).from(t.venueSeat).where(and(eq(t.venueSeat.floor, '3F'), eq(t.venueSeat.block, 'R2'))).limit(2)).map((x) => x.id);
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['6-1'], cat: '老闆' }))).toContain('類別');
    const a = await cashSale(db, '網管', { ...base, seatIds: ['6-1', '6-2'], amount: 0, cat: '網紅' });
    const b = await cashSale(db, '網管', { ...base, seatIds: ['6-3'], amount: 0 });
    await cashSale(db, '網管', { ...base, seatIds: ['6-4', '6-5'], amount: 6000 });
    expect((await listCash(db)).find((x) => x.orderId === b.orderId)?.cat).toBe('');
    expect(await cashSetCat(db, '網管', b.orderId, '記者')).toMatchObject({ cat: '記者' });
    await createVip(db, 'admin', { name: '某單位', phone: '0912345678', email: 'b@example.com', seatIds: [side[0]], mode: 'none' as never, cat: '公益' });
    await createVip(db, 'admin', { name: '貴賓', phone: '0912345678', email: 'v@example.com', seatIds: ['7-1'], mode: 'none' as never, cat: 'VIP' });
    await uploadEraT();
    const d = (await salesOverview(db))!.detail;
    const m2 = d.byArea.find((x) => x.area === '2M')!;
    const cat = (area: typeof m2, c: string) => area.rows.find((x) => x.cat === c);
    expect([cat(m2, '網紅')?.n, cat(m2, '記者')?.n, cat(m2, 'VIP')?.n, cat(m2, '現金購票')?.n]).toEqual([2, 1, 1, 2]);
    expect([m2.paidN, m2.freeN, m2.ours, m2.amount]).toEqual([2, 4, 2, 6000]);
    expect(cat(d.byArea.find((x) => x.area === '3F 兩側')!, '公益')?.n).toBe(1);
    const f4 = d.byArea.find((x) => x.area === '4F')!;
    expect([f4.era, f4.freeN, f4.amount]).toEqual([3, 1, 2000 * 2 + 1500]);
    expect(d.payers.map((p) => [p.payer, p.n, p.amount])).toEqual([['自己收', 2, 6000], ['年代收', 3, 5500]]);
    // 12-28：和首頁已到帳金額對帳——3F 兩側現金 3,000 首頁沒算
    await cashSale(db, '網管', { ...base, seatIds: [side[1]], amount: 3000 });
    const v = (await salesOverview(db))!.detail.vsHome;
    expect([v.ours, v.home, v.diff, v.rest]).toEqual([9000, 6000, 3000, 0]);
    expect(v.items.map((x) => x.amount)).toEqual([3000]);
    // 12-29：三個金額對帳表——合計＝首頁已到帳、自己收；現金購票沒開發票都有寫原因
    const m = (await salesOverview(db))!.detail.money;
    expect([m.total.home, m.total.seat, m.total.inv]).toEqual([v.home, v.ours, 0]);
    expect(m.rows.filter((x) => x.seat > 0).every((x) => x.notes.some((t) => /不開發票|沒有發票|待開立/.test(t)))).toBe(true);
    expect(m.rows.find((x) => x.seat === 3000)!.notes.join()).toContain('2 樓以外');
    expect(d.payers[1].rows.map((x) => [x.area, x.price, x.n])).toEqual([['4F', 2000, 2], ['4F', 1500, 1]]);
  });
  it('12-08：刪除現金購票，2 樓連座分組放回；12-08 前刪除的用存檔補回', async () => {
  await applyBundlePresets(db, 'a'); await saveBundleSnapshot(db, 'a');
  const bOf = async (id: string) => (await db.select().from(t.eventSeat).where(eq(t.eventSeat.seatId, id)))[0].bundle;
  const k = await bOf('5-1');
  const mates = (await db.select().from(t.eventSeat).where(eq(t.eventSeat.bundle, k!))).map((x) => x.seatId);
  const r = await cashSale(db, 'a', { seatIds: ['5-1'], name: 'x', amount: 100, receiver: 'r', mailTo: 'a@b.co', inv: { type: 'none' } });
  expect(await bOf(mates[1])).toBe(null);
  expect((await cashCancel(db, 'a', r.orderId, '劃錯')).regrouped).toBe(1);
  expect(await Promise.all(mates.map(bOf))).toEqual(mates.map(() => k));
  // 舊的：沒記錄 → 用存檔補
  const r2 = await cashSale(db, 'a', { seatIds: ['5-1'], name: 'x', amount: 100, receiver: 'r', mailTo: 'a@b.co', inv: { type: 'none' } });
  await db.delete(t.appSetting).where(eq(t.appSetting.key, `cashb.${r2.orderId}`));
  // 模擬舊版刪除：不放回
  const { freeSeatsOf } = await import('@/lib/booking');
  await db.update(t.orders).set({ status: 'cancelled' }).where(eq(t.orders.id, r2.orderId)); await freeSeatsOf(db as never, [r2.orderId]);
  await db.insert(t.auditLog).values({ actor: 'a', action: 'cash_cancel', target: `order:${r2.orderId}`, detail: JSON.stringify({ seats: ['5-1'] }) });
  expect(await bOf('5-1')).toBe(null);
  expect((await cashRegroupDeleted(db, 'a')).groups).toBe(1);
  expect(await Promise.all(mates.map(bOf))).toEqual(mates.map(() => k));
  expect((await cashRegroupDeleted(db, 'a')).groups).toBe(0);
  });
});
async function uploadEraT() {
  const { uploadEra } = await import('@/lib/joinQueue');
  const tk = (i: number, price: number) => ({ ticketNo: `T${i}`, orderNo: `O${i}`, floor: '4樓', row: '30', seat: String(i), price, status: 'sold' as const, soldAt: null });
  await uploadEra(db, '網管', [{ orderNo: 'O1', qty: 1, status: 'sold' }], new Date(), '', [tk(1, 2000), tk(2, 2000), tk(3, 1500), tk(4, 0)]);
}


describe('現金購票 4F／5F（12-15）', () => {
  it('可劃 4F／5F；年代已賣出的不能劃；類別公益算進銷售總表 4F 公益、看板公益框', async () => {
    await db.insert(t.joinEraTicket).values({ eventId: (await db.select().from(t.event))[0].id, ticketNo: 'E1', orderNo: 'ER1', floor: '4樓', rowNo: '41排', seatNo: '2號', status: 'sold' });
    const m = await cashSeatMap(db);
    expect(m.seats.filter((s) => s.floor === '4F').length).toBe(748);
    expect(m.seats.filter((s) => s.floor === '5F').length).toBe(686);
    expect(m.seats.find((s) => s.id === '41-2')!.status).toBe('sold');
    expect(m.seats.find((s) => s.id === '41-4')!.status).toBe('free');
    expect(await msg(cashSale(db, '網管', { ...base, seatIds: ['41-2'] }))).toContain('不能劃');
    const r = await cashSale(db, '網管', { name: '公益單位', amount: 0, receiver: '秘書長', inv: { type: 'none' }, cat: '公益', seatIds: ['30-1', '30-2', '30-3'] });
    expect(r.n).toBe(3);
    expect(await db.select().from(t.notification).where(eq(t.notification.orderId, r.orderId))).toEqual([]);
    const s = (await salesOverview(db))!;
    expect(s.hall.find((h) => h.key === '4F')).toMatchObject({ sold: 4 }); // 年代 1＋我們 3
    const f4 = s.detail.byArea.find((a) => a.area === '4F')!;
    expect(f4.rows.find((x) => x.cat === '公益')?.n).toBe(3);
    expect((await boardData(db)).boxes.find((b) => b.name === '公益')?.total).toBe(3);
    // 看板明細：公益框列出買方
    const { boxDetail } = await import('@/lib/checkinBoard');
    const bd = await boxDetail(db, '公益');
    expect(bd.rows.map((r) => [r.seat, r.buyer, r.at])).toEqual([['30 排 1 號', '公益單位', null], ['30 排 2 號', '公益單位', null], ['30 排 3 號', '公益單位', null]]);
    // 5F 一般現金
    await cashSale(db, '網管', { ...base, seatIds: ['45-12'] });
    expect((await boxDetail(db, '5F 單賣')).rows[0]).toMatchObject({ floor: '5F', buyer: '王小明' });
    expect((await salesOverview(db))!.hall.find((h) => h.key === '5F')!.sold).toBe(1);
  });
});

describe('現金購票補開發票（12-18）', () => {
  it('選不開的可事後建立待開發票；0 元、已有發票、資料不全都擋', async () => {
    await saveEinvConfig(db, 'admin', { enabled: '1', mode: 'mock', timing: 'review' }, '網管測試');
    const { cashInvoiceLater } = await import('@/lib/cash');
    const r = await cashSale(db, '網管', { ...base, seatIds: ['45-14'] });
    expect(await msg(cashInvoiceLater(db, '網管', r.orderId, { type: 'company', code: '12345678', title: '' }))).toMatch(/統一編號|抬頭/);
    expect(await msg(cashInvoiceLater(db, '網管', r.orderId, { type: 'member', email: 'bad' }))).toContain('Email');
    const x = await cashInvoiceLater(db, '網管', r.orderId, { type: 'member', email: 'Buyer@X.com' });
    expect(x.status).toBe('pending');
    const [inv] = await db.select().from(t.invoice).where(eq(t.invoice.preorderId, r.preorderId));
    expect(inv.status).toBe('pending');
    expect(await msg(cashInvoiceLater(db, '網管', r.orderId, { type: 'member', email: 'buyer@x.com' }))).toContain('已經有發票');
    const z = await cashSale(db, '網管', { ...base, amount: 0, seatIds: ['45-16'] });
    expect(await msg(cashInvoiceLater(db, '網管', z.orderId, { type: 'member', email: 'buyer@x.com' }))).toContain('0 元');
    expect((await listCash(db)).find((c) => c.orderId === r.orderId)?.invoice).toBe('待開');
  });
});
