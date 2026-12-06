/**
 * 後台「查 QR」（12-07 使用者）：打姓名、手機、訂單編號或序號 → 直接看 QR。
 * 只看：不寄信、不改 Email（避免換來換去寄錯行前通知）。每次查看記操作紀錄。
 * 範圍：我們所有已付款的票（尊榮、感恩、贈席、單賣、現金、VIP、公益、網紅）＋三樓揪團贈席（選 QR 的）。
 */
import { and, eq, ilike, or } from 'drizzle-orm';
import type { Db } from '@/db/client';
import * as t from '@/db/schema';
import { ticketData } from './admin';
import { giftCheckRows } from './joinGift';
import { qrSecret, qrValue } from './qr';

export type QrHit = { serial: string; value: string; label: string; holder: string; buyer: string; phone: string; plan: string; entered: string | null; paper?: string; event: string; showAt: string };

export async function lookupQr(db: Db, actor: string, q: string): Promise<QrHit[]> {
  const k = q.trim();
  if (k.length < 2) return [];
  const [ev] = await db.select().from(t.event).orderBy(t.event.id).limit(1);
  if (!ev) return [];
  const kd = k.replace(/\D/g, '');
  const secret = await qrSecret(db);
  const hit = await db.selectDistinct({ id: t.orders.id }).from(t.orders)
    .innerJoin(t.orderSeat, eq(t.orderSeat.orderId, t.orders.id))
    .where(and(eq(t.orders.eventId, ev.id), eq(t.orders.status, 'paid'), or(
      ilike(t.orders.orderNo, `%${k}%`), ilike(t.orders.buyerName, `%${k}%`), ilike(t.orderSeat.holderName, `%${k}%`),
      ...(kd.length >= 3 ? [ilike(t.orders.buyerPhone, `%${kd}%`)] : []),
    ))).limit(20);
  const ids = hit.map((h) => h.id);
  const { tickets } = await ticketData(db, ids);
  const buyers = ids.length ? await db.select({ id: t.orders.id, name: t.orders.buyerName, phone: t.orders.buyerPhone, vip: t.orders.vip, cat: t.orders.vipCat }).from(t.orders).where(or(...ids.map((i) => eq(t.orders.id, i)))) : [];
  const done = await db.select({ serial: t.checkin.serial, at: t.checkin.at }).from(t.checkin).where(eq(t.checkin.eventId, ev.id));
  const at = (s: string) => done.find((d) => d.serial === s)?.at.toISOString() ?? null;
  const ours: Omit<QrHit, 'event' | 'showAt'>[] = tickets.map((x) => {
    const b = buyers.find((o) => o.id === x.orderId);
    return { serial: x.serial, value: qrValue(secret, x.serial), label: x.label, holder: x.holderName, buyer: b?.name ?? '', phone: b?.phone ?? '',
      plan: b?.vip ? (b.cat || '招待') : [x.comboName, x.zoneName].filter(Boolean).join('・'), entered: at(x.serial) };
  });
  const gifts = (await giftCheckRows(db, ev.id)).filter((x) => x.holderName.includes(k) || x.headName.includes(k) || x.group.includes(k)
    || (kd.length >= 3 && x.headPhone.includes(kd)) || (x.serial && x.serial.includes(k.toUpperCase()))).slice(0, 30);
  const giftHits: Omit<QrHit, 'event' | 'showAt'>[] = gifts.map((x) => ({
    serial: x.serial, value: x.serial ? qrValue(secret, x.serial) : '', label: `三樓 ${x.label}`, holder: x.holderName, buyer: `群主 ${x.headName}`, phone: x.headPhone,
    plan: `揪團贈席・${x.group}`, entered: x.serial ? at(x.serial) : null, ...(x.serial ? {} : { paper: x.paper || '紙本' }),
  }));
  const out = [...ours, ...giftHits].slice(0, 60).map((h) => ({ ...h, event: ev.name, showAt: ev.showAt.toISOString() }));
  await db.insert(t.auditLog).values({ actor, action: 'qr_lookup', target: 'qr', detail: JSON.stringify({ q: k, n: out.length }) });
  return out;
}
