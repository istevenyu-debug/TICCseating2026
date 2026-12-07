import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createPgliteDb, type Db } from '@/db/client';
import { createEvent, seedVenue } from '@/db/seed';
import * as t from '@/db/schema';
import { receiptLost, receiptUrl, receiptView, sendVipOtp, setVipCard, verifyVipOtp, vipCardBook, vipCardPage, vipCardSend, vipCardSendAll } from '@/lib/vipCard';
import { getReminder, reminderRecipients, saveReminder, tickReminder } from '@/lib/reminder';
import { reminderMail } from '@/lib/notify';

let db: Db;
let evId: number;
const BASE = 'https://ticket.example.com';
const T0 = new Date('2026-12-02T09:00:00+08:00');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const msg = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message);
type Page = Awaited<ReturnType<typeof vipCardPage>> & { orders: { orderId: number; tab: string; changed: boolean; emails: { email: string }[]; lostAt: string | null; sentAt: string | null; seats: unknown[] }[] };

/** 直接建一筆已付款的 2M 組合訂單（含購買時的認購單 Email） */
async function paid(combo: string, seats: string[], name: string, email: string) {
  let [c] = await db.select().from(t.combo).where(eq(t.combo.name, combo));
  if (!c) [c] = await db.insert(t.combo).values({ eventId: evId, name: combo, isSingle: false, price: 120000, floor: '2M' }).returning();
  const [lk] = await db.insert(t.inviteLink).values({ eventId: evId, code: `L${Math.random().toString(36).slice(2, 10)}`, name, phone: '0912345678', quota: seats.length, expiresAt: new Date('2026-12-09T23:59:59+08:00'), floor: '2M' }).returning();
  await db.insert(t.preorder).values({ eventId: evId, no: `P${lk.id}`, items: [], amount: 120000, name, phone: '0912345678', email, paidAmount: 120000, last5: '12345', status: 'confirmed', linkId: lk.id, createdAt: new Date('2026-11-10T10:00:00+08:00') }); // 購買時間固定在過去（不要跟著真實時鐘）
  const [o] = await db.insert(t.orders).values({ eventId: evId, linkId: lk.id, comboId: c.id, status: 'paid', amount: 120000, buyerName: name, buyerPhone: '0912345678', buyerEmail: email, orderNo: `T1-${String(lk.id).padStart(5, '0')}` }).returning();
  await db.insert(t.orderSeat).values(seats.map((s, i) => ({ orderId: o.id, seatId: s, unitPrice: 10000, holderName: i ? `${name}${String(i + 1).padStart(2, '0')}` : name })));
  for (const s of seats) await db.update(t.eventSeat).set({ status: 'sold', orderId: o.id }).where(eq(t.eventSeat.seatId, s));
  return o.id;
}

beforeEach(async () => {
  db = await createPgliteDb();
  await seedVenue(db);
  evId = (await createEvent(db, { name: '萬變中', showAt: new Date('2026-12-09T19:30:00+08:00'), vipInstalled: false, holdMinutes: 60 })).id;
});

async function login() {
  const l = await setVipCard(db, '網管', { name: '林負責', email: 'lead@example.com' }, 'paid');
  await sendVipOtp(db, l!.code, 'lead@example.com', at(0));
  const [m] = (await db.select().from(t.notification).where(eq(t.notification.template, 'vip_otp'))).slice(-1);
  const { token } = await verifyVipOtp(db, l!.code, m.content.match(/驗證碼是 (\d{6})/)![1], at(0));
  return { code: l!.code, token };
}

describe('尊榮／感恩付費票卡（12-02）', () => {
  it('分區：尊榮席、感恩席一筆一張卡；Email 改過紅字＋列出寄過的信箱；找不到 QR 變紅，全寄會一起重寄；不能劃位', async () => {
    const a = await paid('尊榮席（1+2）', ['1-1', '1-2', '1-3'], '王董', 'wang@x.com');
    const b = await paid('感恩席（10+2）', ['5-1', '5-2', '5-3', '5-4', '5-5', '5-6', '5-7', '5-8', '5-9', '5-10', '5-11', '5-12'], '陳總', 'chen@x.com');
    const { code, token } = await login();
    let p = await vipCardPage(db, code, token, at(1)) as Page;
    expect(p.kind).toBe('paid');
    expect(p.orders.map((o) => [o.orderId, o.tab, o.seats.length, o.changed])).toEqual([[a, 'honor', 3, false], [b, 'thanks', 12, false]]);
    // 改 Email 寄出 → 紅字、兩個信箱
    await vipCardSend(db, code, token, { orderId: a, email: 'wang.new@x.com', note: '王董您好' }, BASE, at(2));
    p = await vipCardPage(db, code, token, at(3)) as Page;
    const pa = p.orders.find((o) => o.orderId === a)!;
    expect(pa.changed).toBe(true);
    expect(pa.emails.map((x) => x.email)).toEqual(['wang.new@x.com', 'wang@x.com']);
    const [mail] = await db.select().from(t.notification).where(eq(t.notification.orderId, a));
    expect(mail.content).toContain('感謝您的支持');
    expect(mail.content).not.toContain('誠摯邀請');
    // 這一區全寄：只有感恩席那一筆
    const dry = await vipCardSendAll(db, code, token, { dry: true, only: [b] }, BASE, at(4));
    expect(dry.list.map((x) => x.orderId)).toEqual([b]);
    // 找不到 QR → 頁面紅、全寄會一起重寄
    const tok = (await receiptUrl(db, a, BASE)).split('/vr/')[1];
    await receiptLost(db, tok, at(5));
    expect((await receiptView(db, tok)).lostAt).not.toBeNull();
    p = await vipCardPage(db, code, token, at(6)) as Page;
    expect(p.orders.find((o) => o.orderId === a)!.lostAt).not.toBeNull();
    const dry2 = await vipCardSendAll(db, code, token, { dry: true }, BASE, at(6));
    expect(dry2.list.map((x) => x.orderId).sort()).toEqual([a, b].sort());
    // 不能劃位
    expect(await msg(vipCardBook(db, code, token, { seats: [{ seatId: '6-1', name: '某' }] }, at(7)))).toContain('付費的票');
  });

  it('演出前提醒信：排定、到時間一次寄出、只寄一次；尊榮席不寄、感恩席照寄；不提找不到 QR；預覽＝實寄；不附 QR、有年代 APP 提醒', async () => {
    // 12-07：尊榮席不寄；感恩席照寄（同一人也一樣）
    await paid('尊榮席（1+2）', ['1-1', '1-2', '1-3'], '王董', 'wang@x.com');
    const a = await paid('感恩席（10+2）', ['5-1', '5-2', '5-3', '5-4', '5-5', '5-6', '5-7', '5-8', '5-9', '5-10', '5-11', '5-12'], '王董', 'wang@x.com');
    await db.insert(t.joinReg).values({ eventId: evId, groupName: '甲群', headName: '群主甲', headPhone: '0911000111', email: 'head@x.com', status: 'approved' } as typeof t.joinReg.$inferInsert);
    await db.insert(t.joinReg).values({ eventId: evId, groupName: '乙群', headName: '群主乙', headPhone: '0911000222', email: 'wang@x.com', status: 'approved' } as typeof t.joinReg.$inferInsert);
    const r = await reminderRecipients(db);
    expect([r.orders.length, r.heads.map((h) => h.email), r.skipHonor]).toEqual([1, ['head@x.com'], 1]);
    const cfg = await getReminder(db);
    expect(new Date(cfg.at).toISOString()).toBe(new Date('2026-12-08T07:00:00+08:00').toISOString());
    expect(cfg.text).toContain('年代售票 APP');
    await saveReminder(db, '網管', { scheduled: true });
    expect(await tickReminder(db, BASE, new Date('2026-12-08T06:59:00+08:00'))).toBe(0);
    expect(await tickReminder(db, BASE, new Date('2026-12-08T07:00:30+08:00'))).toBe(2);
    expect(await tickReminder(db, BASE, new Date('2026-12-08T07:01:00+08:00'))).toBe(0);
    const ns = await db.select().from(t.notification).where(eq(t.notification.template, 'show_reminder'));
    const mine = ns.find((n) => n.orderId === a)!;
    // 12-07：不再有「找不到 QR」按鈕，也完全不提找不到 QR
    expect(mine.content).not.toContain('/vr/');
    expect(mine.content).not.toContain('找不到');
    // 預覽／試寄＝實際那一封
    const { reminderSample } = await import('@/lib/reminder');
    expect((await reminderSample(db)).content).toBe(mine.content);
    const head = ns.find((n) => n.recipient === 'head@x.com')!;
    expect(head.content).not.toContain('回覆：');
    const { html } = reminderMail(mine.content);
    expect(html).not.toContain('回覆：');
    expect(html).not.toContain('不含入場 QR code');
    expect(html).not.toContain('本信由劃位系統自動寄出');
    expect(await msg(saveReminder(db, '網管', { text: '改' }))).toContain('已在');
  });
});
