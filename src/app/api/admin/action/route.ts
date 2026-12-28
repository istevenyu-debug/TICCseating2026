import { adminQuery, refundCardOrder, saveCardKeys, saveCardSettings } from '@/lib/card';
import { createCardLink, updateCardLink } from '@/lib/cardLink';
import { frameComboGroup, unframeComboGroup } from '@/lib/floor';
import { z } from 'zod';
import { handle, originOf, readJson } from '@/lib/api';
import { setInternalEmails } from '@/lib/buyerCheck';
import { assertFinanceInvoices, assertFinancePreorders, setFinanceCombos } from '@/lib/finance';
import { changeOwnPassword, createUser, newSetupToken, updateUser } from '@/lib/accounts';
import { requireAdmin } from '@/lib/adminApi';
import { BookingError } from '@/lib/booking';
import * as A from '@/lib/admin';
import { normalizePhone } from '@/lib/validation';
import { and, desc, eq, inArray } from 'drizzle-orm';
import * as t from '@/db/schema';
import type { Db } from '@/db/client';
import { dispatchQueued, resendNotification, saveNotifyConfig, sendTest } from '@/lib/notify';
import { rememberOrigin } from '@/lib/push';
import { requestUpdate } from '@/lib/updater';
import { importBank, ignoreBank, clearBank, checkPaidMany } from '@/lib/bank';
import { restorePreorder, setPreorderRemits, cancelConfirmedPreorder, cancelPreorder, confirmPreorder, markPreorderSeen, setPushLink, setLineCfg, checkPreorder, setPreorderItems, releasePreorder, updatePreorderEmail, resendReceived, clearMenuCache, setPreorderSettings, promoteWaitlist, setFlowImage } from '@/lib/preorder';
import { createGates, undoCheckin, updateGate } from '@/lib/ticket';
import { clearPractice, setLiveAt } from '@/lib/practice';
import { mailLead, renewLeadLink, saveLead, setLeadActive } from '@/lib/crew';
import { lookupQr } from '@/lib/qrLookup';
import { noticePreview, noticeSend, noticeTest, saveMail2, saveNoticeCfg, uploadBuyers } from '@/lib/eraNotice';
import { resetPreview, resetSales } from '@/lib/reset';
import { addVenues, decideReg, deleteReg, deleteVenue, editReg, mergeVenue, paintFloor3, presetFloor3, renewPickCode, sendLinks, sendPickLinks, setJoinSettings, setRegVenue, updateVenue } from '@/lib/join';
import { mergeGroups, moveReport, renameGroup } from '@/lib/joinGroup';
import { clearAllCheckins, resendGiftQr, resetGiftGroup, saveGiftSeats, saveGiftSettings, sendGiftSurvey, setTestUntil } from '@/lib/joinGift';
import { addSeatmap, setCaps, setPlanHidden, undoSeatmap } from '@/lib/sales';
import { changeSlotSeat, clearJoinTest, deleteReport, extendTurn, lockSlots, markSent, nextRound, unlockSlots, restoreSlot, setSlotRep, skipTurn, tickQueue, uploadEra, voidSlot } from '@/lib/joinQueue';
import { cancelVip, createVip, setVipCat, setVipDays, setVipMode, updateVipSeats, updateVip } from '@/lib/vip';
import { saveBoxCfg, setVipCats, updateBoardLink } from '@/lib/checkinBoard';
import { groupSeatsExport } from '@/lib/joinSeats';
import { cancelUpgrade, createUpgrade } from '@/lib/upgrade';
import { previewImport, runImport, sendImportMails, stickerRows } from '@/lib/vipImport';
import { cancelCharity, createCharity } from '@/lib/charity';
import { cashInvoiceLater, cashRegroupDeleted, cashSetCat, cashCancel, cashResend, cashSale, cashSeatMap, listCash } from '@/lib/cash';
import { reminderView, saveReminder, testReminder } from '@/lib/reminder';
import { getAutoStop, queuedCount, setAutoStop } from '@/lib/autoStop';
import { setVipCard, vipCardAction } from '@/lib/vipCard';
import { invoiceLookup, notifyInvoice, invoicePrintUrl, backfillInvoices, createForPreorder, editInvoiceBuyer, issueBatch, recheckInvoice, saveEinvConfig, voidInvoice } from '@/lib/einvoice';

const joinBase = (req: Request) => (process.env.PUBLIC_BASE_URL || originOf(req)).replace(/\/$/, '');

export const dynamic = 'force-dynamic';

const id = z.number().int().positive();
const money = z.number().int().min(0).max(10_000_000);
const date = z.string().nullable().transform((s) => (s ? new Date(s) : null))
  .refine((d) => d === null || !Number.isNaN(d.getTime()), '日期格式不正確');

const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('event.update'), values: z.object({
    name: z.string().trim().min(1, '請填寫演出名稱').max(80),
    showAt: z.string().min(1, '請填寫演出時間').transform((s) => new Date(s)).refine((d) => !Number.isNaN(d.getTime()), '演出時間格式不正確'),
    saleOpen: z.boolean(), saleStart: date, saleEnd: date,
    maxPerOrder: z.number().int().min(1).max(200), holdMinutes: z.number().int().min(5).max(10080), payHours: z.number().int().min(1).max(720),
    bankName: z.string().max(80), bankAccount: z.string().max(40), accountName: z.string().max(80), vipInstalled: z.boolean(), preorderOpen: z.boolean(),
  }).partial() }),
  z.object({ action: z.literal('publish') }),
  z.object({ action: z.literal('zone.create') }),
  z.object({ action: z.literal('zone.update'), id, values: z.object({
    name: z.string().trim().max(30), price: money, color: z.string(), open: z.boolean(),
  }).partial() }),
  z.object({ action: z.literal('zone.delete'), id }),
  z.object({ action: z.literal('zone.assignRule'), zoneId: id, rows: z.array(z.number().int().min(-1).max(12)).min(1), blocks: z.array(z.enum(['L2', 'L1', 'C0', 'R1', 'R2'])) }),
  z.object({ action: z.literal('zone.assignSeats'), zoneId: id, seatIds: z.array(z.string().max(16)).min(1).max(600) }),
  z.object({ action: z.literal('usage.assignSeats'), usageId: id, seatIds: z.array(z.string().max(16)).min(1).max(600) }),
  z.object({ action: z.literal('combo.create') }),
  z.object({ action: z.literal('combo.update'), id, values: z.object({
    name: z.string().trim().max(40), price: money, limitSets: z.number().int().min(0).max(10000), active: z.boolean(), autoHolders: z.boolean(), hidden: z.boolean(), description: z.string().trim().max(200),
    items: z.array(z.object({ zoneId: id, qty: z.number().int().min(1).max(20) })).max(10),
    gifts: z.array(z.object({ giftId: id, qty: z.number().int().min(0).max(999) })).max(20),
  }).partial() }),
  z.object({ action: z.literal('gift.create') }),
  z.object({ action: z.literal('gift.update'), id, values: z.object({ name: z.string().trim().max(30), unit: z.string().trim().min(1, '請填單位').max(6) }).partial() }),
  z.object({ action: z.literal('gift.delete'), id }),
  z.object({ action: z.literal('gift.show'), values: z.object({ buy: z.boolean(), invoice: z.boolean() }).partial() }),
  z.object({ action: z.literal('combo.delete'), id }),
  z.object({ action: z.literal('link.create'), name: z.string().trim().min(1, '請填寫姓名').max(40),
    phone: z.string().optional().default('').transform(normalizePhone).pipe(z.string().regex(/^(09\d{8})?$/, '手機應為 09 開頭的 10 位數字，例如 0912-345-678（不寄簡訊可留空）')),
    quota: z.number().int().min(0).max(200), expiresAt: z.string(), note: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal('link.update'), id, values: z.object({
    quota: z.number().int().min(0).max(200), expiresAt: z.string(), status: z.enum(['active', 'disabled']),
  }).partial() }),
  z.object({ action: z.literal('order.seen'), id }),
  z.object({ action: z.literal('order.confirm'), id }),
  z.object({ action: z.literal('order.resendQr'), id, to: z.string().max(120).optional() }),
  z.object({ action: z.literal('order.cancel'), id, reason: z.string({ required_error: '請填寫取消原因' }).trim().min(2, '請填寫取消原因').max(100) }),
  z.object({ action: z.literal('order.delete'), id }),
  z.object({ action: z.literal('notify.save'), values: z.object({
    'email.host': z.string().max(200), 'email.port': z.string().max(6), 'email.user': z.string().max(200), 'email.pass': z.string().max(200),
    'email.fromName': z.string().max(60), 'sms.url': z.string().max(300), 'sms.user': z.string().max(100), 'sms.pass': z.string().max(200),
  }).partial() }),
  z.object({ action: z.literal('notify.test'), channel: z.enum(['sms', 'email']), to: z.string().max(200) }),
  z.object({ action: z.literal('notify.resend'), id }),
  z.object({ action: z.literal('preorder.confirm'), id, items: z.array(z.object({ kind: z.enum(['combo', 'zone']), id: z.number().int().positive(), qty: z.number().int().min(0).max(200) })).max(30).optional() }),
  z.object({ action: z.literal('vip.create'), name: z.string().trim().min(1, '請填寫姓名').max(60), phone: z.string().max(20), email: z.string().trim().max(120),
    seatIds: z.array(z.string()).min(1, '請在座位圖上選取座位').max(60), mode: z.enum(['scheduled', 'now', 'none']), note: z.string().max(200).optional(), cat: z.string().trim().max(10).optional(), org: z.string().max(60).optional(),
    referrer: z.string({ required_error: '請選推薦人；沒有請點「無」' }).trim().min(1, '請選推薦人；沒有請點「無」').max(40) }),
  z.object({ action: z.literal('vip.update'), id, name: z.string().trim().min(1, '請填寫姓名').max(60), phone: z.string().max(20), email: z.string().trim().max(120),
    referrer: z.string({ required_error: '請選推薦人；沒有請點「無」' }).trim().min(1, '請選推薦人；沒有請點「無」').max(40), note: z.string().max(200), org: z.string().max(60).optional() }),
  z.object({ action: z.literal('vip.importPreview'), file: z.string().max(8_000_000) }),
  z.object({ action: z.literal('vip.import'), file: z.string().max(8_000_000) }),
  z.object({ action: z.literal('vip.importSend'), ids: z.array(z.number().int()).min(1).max(500) }),
  z.object({ action: z.literal('vip.stickers'), vipRows: z.number().int().min(0).max(12).optional() }),
  z.object({ action: z.literal('charity.create'), org: z.string().max(60), name: z.string().max(60), email: z.string().trim().max(120), n: z.number().int(), cat: z.string().max(10).optional(), deadline: z.string().max(40) }),
  z.object({ action: z.literal('charity.cancel'), code: z.string().max(20) }),
  z.object({ action: z.literal('reminder.get') }),
  z.object({ action: z.literal('autoStop.get') }),
  z.object({ action: z.literal('entry.report') }),
  z.object({ action: z.literal('board.boxList') }),
  z.object({ action: z.literal('board.box'), name: z.string().max(30) }),
  z.object({ action: z.literal('eraManual.list') }),
  z.object({ action: z.literal('eraManual.add'), n: z.number().int(), kind: z.enum(['era', 'own']).optional(), box: z.string().max(10).optional(), floor: z.string().max(4).optional(), by: z.string().max(40).optional(), note: z.string().max(200).optional() }),
  z.object({ action: z.literal('eraManual.del'), id: z.string().max(20) }),
  z.object({ action: z.literal('eraManual.box'), id: z.string().max(20), box: z.string().max(10) }),
  z.object({ action: z.literal('autoStop.set'), on: z.boolean() }),
  z.object({ action: z.literal('reminder.save'), at: z.string().max(40).optional(), text: z.string().max(2000).optional(), scheduled: z.boolean().optional() }),
  z.object({ action: z.literal('reminder.test'), to: z.string().max(120) }),
  z.object({ action: z.literal('cash.map') }),
  z.object({ action: z.literal('cash.list') }),
  z.object({ action: z.literal('cash.regroup') }),
  z.object({ action: z.literal('cash.cat'), orderId: z.number().int().positive(), cat: z.string().max(10) }),
  z.object({ action: z.literal('cash.invoice'), orderId: z.number().int().positive(), type: z.string().max(10), code: z.string().max(20).optional(), title: z.string().max(60).optional(), email: z.string().max(120).optional() }),
  z.object({ action: z.literal('cash.cancel'), orderId: z.number().int().positive(), reason: z.string().max(100) }),
  z.object({ action: z.literal('cash.resend'), orderId: z.number().int().positive(), to: z.string().max(120) }),
  z.object({ action: z.literal('cash.sale'), seatIds: z.array(z.string().max(40)).min(1).max(60), name: z.string().max(60), phone: z.string().max(20).optional(), email: z.string().max(120).optional(),
    amount: z.number().int(), receiver: z.string().max(40), memo: z.string().max(200).optional(), mailTo: z.string().max(120).optional(), cat: z.string().max(10).optional(),
    inv: z.object({ type: z.enum(['none', 'member', 'mobile', 'cert', 'donate', 'company']), code: z.string().max(20).optional(), title: z.string().max(60).optional(), email: z.string().max(120).optional(), later: z.boolean().optional() }) }),
  z.object({ action: z.literal('vipcard.set'), name: z.string().max(60), email: z.string().trim().max(120), kind: z.enum(['vip', 'charity', 'influencer', 'paid']).optional() }),
  z.object({ action: z.literal('vipcard.do'), what: z.enum(['off', 'on', 'renew']), kind: z.enum(['vip', 'charity', 'influencer', 'paid']).optional() }),
  z.object({ action: z.literal('vip.seats'), id, seatIds: z.array(z.string()).min(1, '請在座位圖上選取座位').max(60) }),
  z.object({ action: z.literal('vip.mode'), id, mode: z.enum(['scheduled', 'now', 'none']) }),
  z.object({ action: z.literal('vip.cancel'), id }),
  z.object({ action: z.literal('vip.days'), days: z.number().int().min(0).max(60) }),
  z.object({ action: z.literal('vip.cat'), id, cat: z.string().trim().min(1).max(10) }),
  z.object({ action: z.literal('vip.cats'), text: z.string().max(200) }),
  z.object({ action: z.literal('board.link'), renew: z.boolean().optional(), active: z.boolean().optional() }),
  z.object({ action: z.literal('board.boxes'), boxes: z.array(z.object({ name: z.string().max(20), hidden: z.boolean().optional() })).max(40), assign: z.record(z.string().max(20)) }),
  z.object({ action: z.literal('join.settings'), values: z.record(z.unknown()) }),
  z.object({ action: z.literal('join.links.send'), ids: z.array(id).max(500).optional() }),
  z.object({ action: z.literal('join.reg.renew'), id }),
  z.object({ action: z.literal('join.pick.send'), ids: z.array(id).max(500).optional() }),
  z.object({ action: z.literal('join.lock') }),
  z.object({ action: z.literal('join.unlock') }),
  z.object({ action: z.literal('join.clear'), withRegs: z.boolean().optional() }),
  z.object({ action: z.literal('join.paint'), kind: z.enum(['gift', 'era', 'vol', 'sale', 'charity']), seatIds: z.array(z.string().max(16)).min(1).max(800) }),
  z.object({ action: z.literal('join.preset'), which: z.enum(['side', 'middle', 'sideSale']) }),
  z.object({ action: z.literal('join.nextRound') }),
  z.object({ action: z.literal('join.extend'), minutes: z.number().int().min(1).max(30).optional() }),
  z.object({ action: z.literal('join.era.upload'), rows: z.array(z.unknown()).min(1).max(50000), tickets: z.array(z.unknown()).max(50000).optional() }),
  z.object({ action: z.literal('sales.seatmap'), statAt: z.string().max(40), floors: z.array(z.unknown()).max(4), thumb: z.string().max(200_000).optional() }),
  z.object({ action: z.literal('sales.seatmapUndo') }),
  z.object({ action: z.literal('upgrade.create'), id, seatIds: z.array(z.string().max(40)).min(1).max(40), zoneIds: z.array(z.number().int()).min(1).max(20), blocks: z.array(z.string().max(4)).min(1).max(5), oldTo: z.enum(['free', 'photo']).optional() }),
  z.object({ action: z.literal('upgrade.cancel'), token: z.string().max(40) }),
  z.object({ action: z.literal('sales.hidePlan'), id, hidden: z.boolean() }),
  z.object({ action: z.literal('sales.caps'), caps: z.record(z.string().max(40), z.number().int().min(0).max(10000)) }),
  z.object({ action: z.literal('join.report.delete'), id }),
  z.object({ action: z.literal('join.group.rename'), id, name: z.string().max(60) }),
  z.object({ action: z.literal('join.group.merge'), id, into: id }),
  z.object({ action: z.literal('join.report.move'), id, to: id }),
  z.object({ action: z.literal('join.queue.skip') }),
  z.object({ action: z.literal('join.slot.restore'), id }),
  z.object({ action: z.literal('join.slot.void'), id, reason: z.string().max(100) }),
  z.object({ action: z.literal('join.slot.seat'), id, seatId: z.string().max(16) }),
  z.object({ action: z.literal('join.slot.rep'), id, repName: z.string().max(60), repPhone: z.string().max(30) }),
  z.object({ action: z.literal('join.sent'), sent: z.boolean(), ids: z.array(id).max(1000).optional() }),
  z.object({ action: z.literal('join.venue.add'), names: z.array(z.string().max(60)).min(1).max(500) }),
  z.object({ action: z.literal('join.venue.update'), id, values: z.object({ name: z.string().max(60), active: z.boolean() }).partial() }),
  z.object({ action: z.literal('join.venue.merge'), id, into: id }),
  z.object({ action: z.literal('join.venue.delete'), id }),
  z.object({ action: z.literal('join.reg.venue'), id, venueId: id.optional(), newName: z.string().max(60).optional() }),
  z.object({ action: z.literal('join.reg.decide'), id, status: z.enum(['approved', 'rejected', 'pending']), reason: z.string().max(100).optional() }),
  z.object({ action: z.literal('join.reg.edit'), id, values: z.record(z.unknown()) }),
  z.object({ action: z.literal('join.reg.delete'), id }),
  z.object({ action: z.literal('join.gift.settings'), values: z.unknown() }),
  z.object({ action: z.literal('join.seats.export') }),
  z.object({ action: z.literal('join.gift.send'), ids: z.array(id).max(500).optional(), resend: z.boolean().optional(), dry: z.boolean().optional() }),
  z.object({ action: z.literal('join.gift.seat'), seat: z.record(z.unknown()) }),
  z.object({ action: z.literal('join.gift.mail'), slotId: id }),
  z.object({ action: z.literal('join.gift.reset'), id }),
  z.object({ action: z.literal('checkin.clearAll') }),
  z.object({ action: z.literal('checkin.testUntil'), until: z.string().max(40) }),
  z.object({ action: z.literal('invoice.issue'), ids: z.array(id).min(1).max(500), force: z.boolean().optional() }),
  z.object({ action: z.literal('invoice.edit'), id, invType: z.enum(['member', 'mobile', 'cert', 'donate', 'company']), invCode: z.string().max(20), invTitle: z.string().max(60), email: z.string().max(120).optional() }),
  z.object({ action: z.literal('invoice.recheck'), id }),
  z.object({ action: z.literal('invoice.backfill') }),
  z.object({ action: z.literal('invoice.void'), id, reason: z.string().trim().min(1, '請填寫作廢原因').max(20), reopen: z.boolean().optional() }),
  z.object({ action: z.literal('einvoice.save'), reason: z.string().trim().max(100).optional(), values: z.object({
    enabled: z.enum(['0', '1']), mode: z.enum(['mock', 'test', 'prod']), timing: z.enum(['auto', 'review']), taxType: z.enum(['1', '3']),
    merchantId: z.string().trim().max(10), hashKey: z.string().max(64), hashIV: z.string().max(64), itemName: z.string().trim().max(40),
  }).partial() }),
  z.object({ action: z.literal('preorder.cancel'), id, reason: z.string({ required_error: '請填寫取消原因' }).trim().min(2, '請填寫取消原因').max(100) }),
  z.object({ action: z.literal('preorder.seen'), id }),
  z.object({ action: z.literal('preorder.pushLink'), on: z.boolean() }),
  z.object({ action: z.literal('preorder.email'), id, email: z.string().max(120), resend: z.boolean().optional() }),
  z.object({ action: z.literal('preorder.settings'), rateLimit: z.number().int().min(1).max(10000).optional(), waitlistCap: z.number().int().min(0).max(1000).optional(), intro: z.string().max(5000).optional() }),
  z.object({ action: z.literal('preorder.promote'), id }),
  z.object({ action: z.literal('preorder.flowImage'), dataUrl: z.string().max(4_000_000).nullable() }),
  z.object({ action: z.literal('preorder.resendReceived'), id }),
  z.object({ action: z.literal('app.update') }),
  z.object({ action: z.literal('preorder.check'), id, paid: z.boolean().optional(), line: z.array(z.string().max(20)).max(10).optional() }),
  z.object({ action: z.literal('invoice.print'), id }),
  z.object({ action: z.literal('me.password'), old: z.string().max(200), password: z.string().max(200) }),
  z.object({ action: z.literal('user.setupLink'), id }),
  z.object({ action: z.literal('finance.combos'), ids: z.array(id).max(200) }),
  z.object({ action: z.literal('check.internalEmails'), text: z.string().max(3000) }),
  z.object({ action: z.literal('user.create'), username: z.string().max(30), displayName: z.string().max(40), password: z.string().max(100).optional(), role: z.enum(['admin', 'staff', 'finance']) }),
  z.object({ action: z.literal('user.update'), id, displayName: z.string().max(40).optional(), role: z.enum(['admin', 'staff', 'finance']).optional(), active: z.boolean().optional(), password: z.string().max(100).optional() }),
  z.object({ action: z.literal('invoice.lookup'), id }),
  z.object({ action: z.literal('invoice.notify'), id, email: z.string().max(120) }),
  z.object({ action: z.literal('preorder.restore'), id, notify: z.boolean() }),
  z.object({ action: z.literal('preorder.cancelConfirmed'), id, reason: z.string({ required_error: '請填寫取消原因' }).trim().min(2, '請填寫取消原因').max(100) }),
  z.object({ action: z.literal('preorder.remits'), id, remits: z.array(z.unknown()).max(5) }),
  z.object({ action: z.literal('preorder.checkMany'), ids: z.array(z.number().int().positive()).max(2000), paid: z.boolean() }),
  z.object({ action: z.literal('bank.import'), grid: z.array(z.array(z.union([z.string().max(200), z.number(), z.null()])).max(40)).max(5000) }),
  z.object({ action: z.literal('bank.ignore'), id, on: z.boolean() }),
  z.object({ action: z.literal('bank.clear') }),
  z.object({ action: z.literal('preorder.items'), id, items: z.array(z.object({ kind: z.enum(['combo', 'zone']), id: z.number().int().positive(), qty: z.number().int().min(0).max(200) })).max(30) }),
  z.object({ action: z.literal('preorder.release'), id, keys: z.array(z.string().regex(/^(combo|zone):\d+$/)).min(1).max(30) }),
  z.object({ action: z.literal('preorder.line'), groups: z.array(z.object({ name: z.string(), url: z.string() })).max(8), map: z.record(z.string(), z.number()) }),
  z.object({ action: z.literal('gate.create'), names: z.array(z.string().trim().min(1).max(20)).min(1).max(20) }),
  z.object({ action: z.literal('gate.update'), id, values: z.object({ active: z.boolean(), renewToken: z.boolean(), name: z.string().trim().min(1).max(20) }).partial() }),
  z.object({ action: z.literal('checkin.undo'), id }),
  z.object({ action: z.literal('checkin.liveAt'), at: z.string().max(40) }),
  z.object({ action: z.literal('checkin.clearPractice') }),
  z.object({ action: z.literal('crew.lead.save'), name: z.string().max(40), email: z.string().max(120), lineId: z.string().max(40) }),
  z.object({ action: z.literal('crew.lead.renew'), which: z.enum(['manage', 'join']) }),
  z.object({ action: z.literal('crew.lead.active'), active: z.boolean() }),
  z.object({ action: z.literal('crew.lead.mail') }),
  z.object({ action: z.literal('era.notice.preview') }),
  z.object({ action: z.literal('qr.lookup'), q: z.string().max(40) }),
  z.object({ action: z.literal('era.notice.test') }),
  z.object({ action: z.literal('era.notice.send'), emails: z.array(z.string().max(120)).max(600) }),
  z.object({ action: z.literal('era.notice.upload'), rows: z.array(z.object({ ticketNo: z.string().max(60), seat: z.string().max(60), pickup: z.string().max(60), buyer: z.string().max(80), email: z.string().max(160), phone: z.string().max(40), ticketType: z.string().max(60) })).max(6000) }),
  z.object({ action: z.literal('era.notice.mail2'), user: z.string().max(120), pass: z.string().max(80).optional(), fromName: z.string().max(60) }),
  z.object({ action: z.literal('era.notice.cfg'), subject: z.string().max(80), body: z.string().max(3000), eTip: z.string().max(500), paperTip: z.string().max(500), contact: z.string().max(300), exclude: z.string().max(5000), testEmail: z.string().max(120), cap: z.number() }),
  z.object({ action: z.literal('reset.preview') }),
  z.object({ action: z.literal('reset.run'), confirm: z.literal('清除', { errorMap: () => ({ message: '請輸入「清除」兩個字確認' }) }),
    keepLinkIds: z.array(id).max(500), close: z.boolean() }),
  z.object({ action: z.literal('bundle.create'), rows: z.array(z.number().int()).max(20), blocks: z.array(z.string()).max(5), size: z.number().int() }),
  z.object({ action: z.literal('bundle.auto'), rows: z.array(z.number().int()).max(20), blocks: z.array(z.string()).max(5), size: z.number().int(),
    shape: z.enum(['row', 'band2', 'band3']), crossAisle: z.boolean(), skip: z.array(z.string()).max(600) }),
  z.object({ action: z.literal('bundle.manual'), seatIds: z.array(z.string()).max(40) }),
  z.object({ action: z.literal('bundle.presets.save'), presets: z.array(z.object({
    name: z.string().trim().min(1, '請填寫預設名稱').max(40), rows: z.array(z.number().int()).min(1, '每條預設都要選排數').max(20),
    blocks: z.array(z.string()).max(5), size: z.number().int().min(2, '每組至少 2 位').max(40),
    shape: z.enum(['row', 'band2', 'band3']), crossAisle: z.boolean(), skip: z.array(z.string()).max(600),
  })).max(20).nullable() }),
  z.object({ action: z.literal('bundle.snapshot.save') }),
  z.object({ action: z.literal('bundle.snapshot.restore'), which: z.enum(['saved', 'undo']) }),
  z.object({ action: z.literal('bundle.presets.apply'), index: z.number().int().min(0).optional() }),
  z.object({ action: z.literal('bundle.remove'), seatIds: z.array(z.string()).max(600) }),
  z.object({ action: z.literal('bundle.clear'), rows: z.array(z.number().int()).max(20), blocks: z.array(z.string()).max(5) }),
  z.object({ action: z.literal('floor3.frame'), seatIds: z.array(z.string().max(16)).min(1).max(40) }),
  z.object({ action: z.literal('floor3.unframe'), seatId: z.string().max(16) }),
  z.object({ action: z.literal('floor3.settings'), values: z.object({
    open: z.boolean(), saleStart: z.string().nullable(), saleEnd: z.string().nullable(), credit: z.boolean(),
    refundOn: z.boolean(), refundDays: z.number().int().min(0).max(60), refundFeePct: z.number().min(0).max(10),
  }).partial() }),
  z.object({ action: z.literal('cardlink.create'), values: z.record(z.unknown()) }),
  z.object({ action: z.literal('cardlink.update'), id: z.number().int().positive(), values: z.record(z.unknown()) }),
  z.object({ action: z.literal('floor3.keys'), values: z.object({
    mode: z.enum(['test', 'prod']), merchantId: z.string().trim().max(10), hashKey: z.string().max(64), hashIV: z.string().max(64), checkCode: z.string().max(20),
  }).partial() }),
  z.object({ action: z.literal('floor3.query'), id }),
  z.object({ action: z.literal('floor3.refund'), id, fee: z.number().int().min(0).optional(), late: z.boolean().optional() }),
]);

/** 寄出待寄通知，並回報這筆訂單或連結剛產生的通知結果 */
async function deliver(db: Db, by: { orderId?: number; linkId?: number; templates?: string[] }) {
  await dispatchQueued(db);
  await dispatchQueued(db); // 若剛好碰上背景寄信，第一次只是等它跑完；再跑一次才會寄到剛產生的這封
  const rows = await db.select({ channel: t.notification.channel, status: t.notification.status, error: t.notification.error })
    .from(t.notification)
    .where(by.orderId ? eq(t.notification.orderId, by.orderId)
      : and(eq(t.notification.linkId, by.linkId!), inArray(t.notification.template, by.templates ?? ['invite'])))
    .orderBy(desc(t.notification.id)).limit(3);
  return rows;
}

const endOfDay = (s: string) => {
  const d = new Date(/T/.test(s) ? s : `${s}T23:59:59+08:00`);
  if (Number.isNaN(d.getTime())) throw new BookingError('INVALID', '日期格式不正確');
  return d;
};

export async function POST(req: Request) {
  return handle(async () => {
    const { db, user } = await requireAdmin({ finance: true });
    await rememberOrigin(db, originOf(req));
    const p = action.safeParse(await readJson(req));
    if (!p.success) throw new BookingError('INVALID', p.error.issues[0]?.message ?? '資料格式不正確');
    const a = p.data;
    const who = user.username;
    clearMenuCache(); // 後台改了設定：認購頁下一次就拿最新的
    // 主管／網管才能做的：電子發票、招待
    const mustBeAdmin = () => { if (user.role !== 'admin') throw new BookingError('FORBIDDEN', '這項操作需要系統管理員帳號'); };
    // 會計帳號：只能操作「可開方案」的發票（開立、改買方、重新核對、作廢、看發票、向綠界查詢），其他一律擋下
    if (a.action === 'me.password') return changeOwnPassword(db, user.id, a.old, a.password); // 每個帳號都能改自己的密碼
    if (user.role === 'finance') {
      switch (a.action) {
        case 'preorder.check':
          if (a.paid === undefined || a.line) throw new BookingError('FORBIDDEN', '會計帳號只能勾「已匯款」');
          await assertFinancePreorders(db, [a.id]); return checkPreorder(db, who, a.id, { paid: a.paid });
        case 'preorder.checkMany': await assertFinancePreorders(db, a.ids); return checkPaidMany(db, who, a.ids, a.paid);
        case 'preorder.remits': await assertFinancePreorders(db, [a.id]); return setPreorderRemits(db, who, a.id, a.remits);
        case 'bank.import': return importBank(db, who, a.grid);
        case 'bank.ignore': return ignoreBank(db, who, a.id, a.on);
        case 'invoice.issue': await assertFinanceInvoices(db, a.ids); return issueBatch(db, a.ids, who, !!a.force);
        case 'invoice.edit': await assertFinanceInvoices(db, [a.id]); return editInvoiceBuyer(db, a.id, who, a);
        case 'invoice.recheck': await assertFinanceInvoices(db, [a.id]); return recheckInvoice(db, a.id, who);
        case 'invoice.void': await assertFinanceInvoices(db, [a.id]); return voidInvoice(db, a.id, who, a.reason, !!a.reopen);
        case 'invoice.print': await assertFinanceInvoices(db, [a.id]); return invoicePrintUrl(db, a.id);
        case 'invoice.lookup': await assertFinanceInvoices(db, [a.id]); return invoiceLookup(db, a.id);
        case 'invoice.notify': await assertFinanceInvoices(db, [a.id]); return notifyInvoice(db, a.id, who, a.email);
        default: throw new BookingError('FORBIDDEN', '會計帳號只能處理電子發票與對帳');
      }
    }
    switch (a.action) {
      case 'finance.combos': mustBeAdmin(); return setFinanceCombos(db, who, a.ids);
      case 'check.internalEmails': mustBeAdmin(); return setInternalEmails(db, who, a.text);
      case 'user.create': mustBeAdmin(); return createUser(db, who, a);
      case 'user.setupLink': mustBeAdmin(); return newSetupToken(db, who, a.id);
      case 'user.update': mustBeAdmin(); return updateUser(db, { id: user.id, username: who }, a.id, a);
      case 'event.update': return A.updateEventSettings(db, who, a.values);
      case 'publish': return A.publish(db, who);
      case 'floor3.frame': mustBeAdmin(); return frameComboGroup(db, who, a.seatIds);
      case 'floor3.unframe': mustBeAdmin(); return unframeComboGroup(db, who, a.seatId);
      case 'floor3.settings': mustBeAdmin(); return saveCardSettings(db, who, a.values);
      case 'floor3.keys': mustBeAdmin(); return saveCardKeys(db, who, a.values);
      case 'cardlink.create': mustBeAdmin(); return createCardLink(db, who, a.values);
      case 'cardlink.update': mustBeAdmin(); return updateCardLink(db, who, a.id, a.values);
      case 'floor3.query': mustBeAdmin(); return adminQuery(db, who, a.id);
      case 'floor3.refund': {
        mustBeAdmin();
        const r = await refundCardOrder(db, who, a.id, { fee: a.fee, late: a.late });
        dispatchQueued(db).catch((e) => console.error('通知寄送失敗', e));
        return r;
      }
      case 'zone.create': return A.createZone(db, who);
      case 'zone.update': return A.updateZone(db, who, a.id, a.values);
      case 'zone.delete': return A.deleteZone(db, who, a.id);
      case 'zone.assignRule': return A.assignZoneByRule(db, who, a.zoneId, a.rows, a.blocks);
      case 'zone.assignSeats': return A.assignZoneSeats(db, who, a.zoneId, a.seatIds);
      case 'usage.assignSeats': return A.setSeatUsage(db, who, a.usageId, a.seatIds);
      case 'combo.create': return A.createCombo(db, who);
      case 'combo.update': return A.updateCombo(db, who, a.id, a.values);
      case 'combo.delete': return A.deleteCombo(db, who, a.id);
      case 'gift.create': return A.createGift(db, who);
      case 'gift.update': return A.updateGift(db, who, a.id, a.values);
      case 'gift.delete': return A.deleteGift(db, who, a.id);
      case 'gift.show': return A.setGiftShow(db, who, a.values);
      case 'link.create': { const l = await A.createInviteLink(db, who, { name: a.name, phone: a.phone, quota: a.quota, expiresAt: endOfDay(a.expiresAt), note: a.note }, originOf(req)); return { ...l, delivery: await deliver(db, { linkId: l.id }) }; }
      case 'link.update': {
        const { expiresAt, ...rest } = a.values;
        return A.updateInviteLink(db, who, a.id, { ...rest, ...(expiresAt ? { expiresAt: endOfDay(expiresAt) } : {}) });
      }
      case 'order.seen': return A.markOrderSeen(db, a.id);
      case 'order.resendQr': {
        const r = await A.resendTicketMail(db, who, a.id, a.to ?? '', originOf(req));
        await dispatchQueued(db); await dispatchQueued(db);
        const [n] = await db.select({ status: t.notification.status, error: t.notification.error }).from(t.notification).where(eq(t.notification.id, r.notificationId));
        return { to: r.to, status: n?.status ?? 'queued', error: n?.error ?? null };
      }
      case 'order.confirm': { const r = await A.confirmPayment(db, who, a.id, {}, new Date(), originOf(req)); return { ...r, delivery: await deliver(db, { orderId: a.id }) }; }
      case 'reminder.get': mustBeAdmin(); return reminderView(db);
      case 'eraManual.list': mustBeAdmin(); return (await import('@/lib/eraManual')).listEraManual(db);
      case 'eraManual.add': mustBeAdmin(); return (await import('@/lib/eraManual')).addEraManual(db, who, a);
      case 'eraManual.box': mustBeAdmin(); return (await import('@/lib/eraManual')).setEraManualBox(db, who, a.id, a.box);
      case 'eraManual.del': mustBeAdmin(); return (await import('@/lib/eraManual')).delEraManual(db, who, a.id);
      case 'board.boxList': mustBeAdmin(); return (await (await import('@/lib/checkinBoard')).boardData(db)).boxes.map((b) => ({ name: b.name, total: b.total, done: b.done }));
      case 'board.box': mustBeAdmin(); return (await import('@/lib/checkinBoard')).boxDetail(db, a.name);
      case 'entry.report': mustBeAdmin(); return (await import('@/lib/checkinBoard')).entryReport(db);
      case 'autoStop.get': mustBeAdmin(); return { ...(await getAutoStop(db)), queued: await queuedCount(db) };
      case 'autoStop.set': mustBeAdmin(); return setAutoStop(db, who, a.on);
      case 'reminder.save': mustBeAdmin(); await saveReminder(db, who, a); return reminderView(db);
      case 'reminder.test': { mustBeAdmin(); const r = await testReminder(db, who, a.to, joinBase(req)); await dispatchQueued(db); await dispatchQueued(db); return r; }
      case 'cash.map': mustBeAdmin(); return cashSeatMap(db);
      case 'cash.list': mustBeAdmin(); return listCash(db);
      case 'cash.regroup': mustBeAdmin(); return cashRegroupDeleted(db, who);
      case 'cash.cat': mustBeAdmin(); return cashSetCat(db, who, a.orderId, a.cat);
      case 'cash.invoice': mustBeAdmin(); return cashInvoiceLater(db, who, a.orderId, a);
      case 'cash.cancel': mustBeAdmin(); return cashCancel(db, who, a.orderId, a.reason);
      case 'cash.resend': { mustBeAdmin(); const r = await cashResend(db, who, a.orderId, a.to); return { ...r, delivery: await deliver(db, { orderId: a.orderId }) }; }
      case 'cash.sale': {
        mustBeAdmin();
        const phone = (a.phone ?? '').trim() ? normalizePhone(a.phone!) : '';
        if (phone && !/^09\d{8}$/.test(phone)) throw new BookingError('INVALID', '手機應為 09 開頭的 10 位數字');
        const r = await cashSale(db, who, { ...a, phone });
        return { ...r, delivery: await deliver(db, { orderId: r.orderId }) };
      }
      case 'vip.create': {
        mustBeAdmin();
        const phone = a.phone.trim() ? normalizePhone(a.phone) : '';
        if (phone && !/^09\d{8}$/.test(phone)) throw new BookingError('INVALID', '手機應為 09 開頭的 10 位數字');
        if (a.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) throw new BookingError('INVALID', 'Email 格式不正確');
        const r = await createVip(db, who, { ...a, phone }, originOf(req));
        return { ...r, delivery: a.mode === 'now' ? await deliver(db, { orderId: r.orderId }) : undefined };
      }
      case 'vip.update': {
        mustBeAdmin();
        const phone = a.phone.trim() ? normalizePhone(a.phone) : '';
        if (phone && !/^09\d{8}$/.test(phone)) throw new BookingError('INVALID', '手機應為 09 開頭的 10 位數字');
        if (a.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) throw new BookingError('INVALID', 'Email 格式不正確');
        return updateVip(db, who, a.id, { ...a, phone }, originOf(req));
      }
      case 'vip.importPreview': mustBeAdmin(); return previewImport(db, a.file);
      case 'vip.import': mustBeAdmin(); return runImport(db, who, a.file);
      case 'vip.importSend': {
        mustBeAdmin();
        const ids = await sendImportMails(db, who, a.ids, originOf(req));
        const delivery = [];
        for (const id of ids) delivery.push(await deliver(db, { orderId: id }));
        return { sent: ids.length, delivery };
      }
      case 'vip.stickers': mustBeAdmin(); return stickerRows(db, a.vipRows ?? 3);
      case 'charity.create': mustBeAdmin(); return createCharity(db, who, a);
      case 'charity.cancel': mustBeAdmin(); return cancelCharity(db, who, a.code);
      case 'vipcard.set': mustBeAdmin(); return setVipCard(db, who, a, a.kind ?? 'vip');
      case 'vipcard.do': mustBeAdmin(); return vipCardAction(db, who, a.what, a.kind ?? 'vip');
      case 'vip.seats': mustBeAdmin(); return updateVipSeats(db, who, a.id, a.seatIds, originOf(req));
      case 'vip.mode': { mustBeAdmin(); const r = await setVipMode(db, who, a.id, a.mode, originOf(req)); return { ...r, delivery: a.mode === 'now' ? await deliver(db, { orderId: a.id }) : undefined }; }
      case 'vip.cancel': mustBeAdmin(); return cancelVip(db, who, a.id);
      case 'vip.days': mustBeAdmin(); return setVipDays(db, who, a.days);
      case 'vip.cat': mustBeAdmin(); return setVipCat(db, who, a.id, a.cat);
      case 'vip.cats': mustBeAdmin(); return setVipCats(db, who, a.text);
      case 'board.link': mustBeAdmin(); return updateBoardLink(db, who, a);
      case 'board.boxes': mustBeAdmin(); return saveBoxCfg(db, who, { boxes: a.boxes, assign: a.assign });
      case 'join.settings': { mustBeAdmin(); const r = await setJoinSettings(db, who, a.values); if (await tickQueue(db, joinBase(req))) dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.links.send': { const r = await sendLinks(db, who, joinBase(req), a.ids); dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.reg.renew': return renewPickCode(db, who, a.id);
      case 'join.pick.send': { const r = await sendPickLinks(db, who, joinBase(req), a.ids); dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.lock': mustBeAdmin(); return lockSlots(db, who);
      case 'join.unlock': mustBeAdmin(); return unlockSlots(db, who);
      case 'join.clear': mustBeAdmin(); return clearJoinTest(db, who, !!a.withRegs);
      case 'join.paint': return paintFloor3(db, who, a.kind, a.seatIds);
      case 'join.preset': return presetFloor3(db, who, a.which);
      case 'join.nextRound': mustBeAdmin(); return nextRound(db, who);
      case 'join.extend': return extendTurn(db, who, a.minutes ?? 5);
      case 'sales.caps': mustBeAdmin(); return setCaps(db, who, a.caps);
      case 'sales.seatmap': mustBeAdmin(); return addSeatmap(db, who, { statAt: a.statAt, floors: a.floors, thumb: a.thumb });
      case 'sales.seatmapUndo': mustBeAdmin(); return undoSeatmap(db, who);
      case 'upgrade.create': mustBeAdmin(); return createUpgrade(db, who, { orderId: a.id, seatIds: a.seatIds, zoneIds: a.zoneIds, blocks: a.blocks, oldTo: a.oldTo });
      case 'upgrade.cancel': mustBeAdmin(); return cancelUpgrade(db, who, a.token);
      case 'sales.hidePlan': mustBeAdmin(); return setPlanHidden(db, who, a.id, a.hidden);
      case 'join.era.upload': { const r = await uploadEra(db, who, a.rows, new Date(), joinBase(req), a.tickets); await tickQueue(db, joinBase(req)); dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.report.delete': mustBeAdmin(); return deleteReport(db, who, a.id);
      case 'join.group.rename': return renameGroup(db, who, a.id, a.name);
      case 'join.group.merge': mustBeAdmin(); return mergeGroups(db, who, a.id, a.into);
      case 'join.report.move': return moveReport(db, who, a.id, a.to);
      case 'join.queue.skip': { const r = await skipTurn(db, who); if (await tickQueue(db, joinBase(req))) dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.slot.restore': return restoreSlot(db, who, a.id);
      case 'join.slot.void': mustBeAdmin(); return voidSlot(db, who, a.id, a.reason);
      case 'join.slot.seat': return changeSlotSeat(db, who, a.id, a.seatId);
      case 'join.slot.rep': return setSlotRep(db, who, a.id, { repName: a.repName, repPhone: a.repPhone });
      case 'join.sent': return markSent(db, who, a.sent, a.ids);
      case 'join.venue.add': return addVenues(db, who, a.names);
      case 'join.venue.update': return updateVenue(db, who, a.id, a.values);
      case 'join.venue.merge': return mergeVenue(db, who, a.id, a.into);
      case 'join.venue.delete': return deleteVenue(db, who, a.id);
      case 'join.reg.venue': return setRegVenue(db, who, a.id, { venueId: a.venueId, newName: a.newName });
      case 'join.reg.decide': return decideReg(db, who, a.id, a.status, a.reason ?? '');
      case 'join.reg.edit': return editReg(db, who, a.id, a.values);
      case 'join.reg.delete': return deleteReg(db, who, a.id);
      case 'join.gift.settings': mustBeAdmin(); return saveGiftSettings(db, who, a.values);
      case 'join.seats.export': mustBeAdmin(); return groupSeatsExport(db);
      case 'join.gift.send': {
        // 寄全部只有系統管理員能按；試寄單一群、重寄單一群工作人員也可以
        if (!a.dry && (!a.ids || a.ids.length !== 1)) mustBeAdmin();
        const r = await sendGiftSurvey(db, who, joinBase(req), { ids: a.ids, resend: a.resend, dry: a.dry });
        if (!a.dry) dispatchQueued(db).catch(() => undefined);
        return r;
      }
      case 'join.gift.seat': { const r = await saveGiftSeats(db, who, null, { seats: [a.seat] }, new Date(), joinBase(req), true); dispatchQueued(db).catch(() => undefined); return r; }
      case 'join.gift.reset': mustBeAdmin(); return resetGiftGroup(db, who, a.id);
      case 'checkin.clearAll': mustBeAdmin(); return clearAllCheckins(db, who);
      case 'checkin.testUntil': mustBeAdmin(); return setTestUntil(db, who, a.until);
      case 'join.gift.mail': { const r = await resendGiftQr(db, who, null, a.slotId, new Date(), joinBase(req)); dispatchQueued(db).catch(() => undefined); return r; }
      case 'invoice.issue': mustBeAdmin(); return issueBatch(db, a.ids, who, !!a.force);
      case 'invoice.edit': mustBeAdmin(); return editInvoiceBuyer(db, a.id, who, a);
      case 'invoice.recheck': mustBeAdmin(); return recheckInvoice(db, a.id, who);
      case 'invoice.backfill': mustBeAdmin(); return backfillInvoices(db, who);
      case 'invoice.void': mustBeAdmin(); return voidInvoice(db, a.id, who, a.reason, !!a.reopen);
      case 'einvoice.save': mustBeAdmin(); return saveEinvConfig(db, who, a.values, a.reason ?? '');
      case 'order.cancel': { await A.cancelOrder(db, who, a.id, a.reason); return { delivery: await deliver(db, { orderId: a.id }) }; }
      case 'order.delete': return A.deleteOrder(db, who, a.id);
      case 'notify.save': return saveNotifyConfig(db, who, a.values);
      case 'notify.test': return sendTest(db, a.channel, a.to);
      case 'notify.resend': return resendNotification(db, who, a.id);
      case 'preorder.confirm': {
        const r = await confirmPreorder(db, who, a.id, originOf(req), new Date(), a.items);
        const delivery = await deliver(db, { linkId: r.linkId, templates: ['invite', 'preorder_link'] });
        if (r.fromForm) return { ...r, delivery, invoice: null }; // 表單來的：發票等賣完再處理
        // 收款開發票：建立待開發票並由電腦核對；「即開」且沒有異常就立刻開立
        const inv = await createForPreorder(db, a.id, who);
        return { ...r, delivery, invoice: inv && { status: inv.status, invoiceNo: inv.invoiceNo, checks: inv.checks, error: inv.error } };
      }
      case 'preorder.cancel': await cancelPreorder(db, who, a.id, a.reason); dispatchQueued(db).catch(() => undefined); return true;
      case 'preorder.seen': return markPreorderSeen(db, a.id);
      case 'preorder.pushLink': return setPushLink(db, who, a.on);
      case 'preorder.email': {
        const r = await updatePreorderEmail(db, who, a.id, a.email, !!a.resend, originOf(req));
        return { ...r, delivery: r.resent && r.linkId ? (await deliver(db, { linkId: r.linkId, templates: ['preorder_link'] })).slice(0, 1) : [] };
      }
      case 'preorder.settings': return setPreorderSettings(db, who, { rateLimit: a.rateLimit, waitlistCap: a.waitlistCap, intro: a.intro });
      case 'preorder.promote': return promoteWaitlist(db, who, a.id);
      case 'preorder.flowImage': return setFlowImage(db, who, a.dataUrl);
      case 'app.update': mustBeAdmin(); return requestUpdate(db, who);
      case 'preorder.resendReceived': {
        const r = await resendReceived(db, who, a.id);
        await dispatchQueued(db);
        const [n] = await db.select().from(t.notification).where(eq(t.notification.id, r.notificationId));
        return { email: r.email, status: n?.status, error: n?.error };
      }
      case 'preorder.check': return checkPreorder(db, who, a.id, { paid: a.paid, line: a.line });
      case 'invoice.print': return invoicePrintUrl(db, a.id);
      case 'invoice.lookup': return invoiceLookup(db, a.id);
      case 'invoice.notify': return notifyInvoice(db, a.id, who, a.email);
      case 'preorder.cancelConfirmed': mustBeAdmin(); return cancelConfirmedPreorder(db, who, a.id, a.reason);
      case 'preorder.restore': { const r = await restorePreorder(db, who, a.id, a.notify); if (a.notify) dispatchQueued(db).catch(() => undefined); return r; }
      case 'preorder.remits': return setPreorderRemits(db, who, a.id, a.remits);
      case 'preorder.checkMany': return checkPaidMany(db, who, a.ids, a.paid);
      case 'bank.import': return importBank(db, who, a.grid);
      case 'bank.ignore': return ignoreBank(db, who, a.id, a.on);
      case 'bank.clear': return clearBank(db, who);
      case 'preorder.items': return setPreorderItems(db, who, a.id, a.items);
      case 'preorder.release': {
        const r = await releasePreorder(db, who, a.id, a.keys, originOf(req));
        return { ...r, delivery: r.email ? (await deliver(db, { linkId: r.linkId, templates: ['preorder_link'] })).slice(0, 1) : [] };
      }
      case 'preorder.line': return setLineCfg(db, who, { groups: a.groups, map: a.map });
      case 'gate.create': return createGates(db, who, a.names);
      case 'gate.update': return updateGate(db, who, a.id, a.values);
      case 'checkin.undo': return undoCheckin(db, who, a.id);
      case 'checkin.liveAt': mustBeAdmin(); return setLiveAt(db, who, a.at);
      case 'checkin.clearPractice': mustBeAdmin(); return clearPractice(db, who);
      case 'crew.lead.save': mustBeAdmin(); return saveLead(db, who, a);
      case 'crew.lead.renew': mustBeAdmin(); return renewLeadLink(db, who, a.which);
      case 'crew.lead.active': mustBeAdmin(); return setLeadActive(db, who, a.active);
      case 'era.notice.preview': mustBeAdmin(); return noticePreview(db);
      case 'qr.lookup': mustBeAdmin(); return lookupQr(db, who, a.q);
      case 'era.notice.test': { mustBeAdmin(); const r = await noticeTest(db, who); dispatchQueued(db).catch(() => undefined); return r; }
      case 'era.notice.send': { mustBeAdmin(); const r = await noticeSend(db, who, a.emails); dispatchQueued(db).catch(() => undefined); return r; }
      case 'era.notice.upload': mustBeAdmin(); return uploadBuyers(db, who, a.rows);
      case 'era.notice.mail2': mustBeAdmin(); return saveMail2(db, who, a);
      case 'era.notice.cfg': mustBeAdmin(); return saveNoticeCfg(db, who, a);
      case 'crew.lead.mail': { mustBeAdmin(); const r = await mailLead(db, who, joinBase(req)); dispatchQueued(db).catch(() => undefined); return r; }
      case 'reset.preview': return resetPreview(db);
      case 'reset.run': return resetSales(db, who, { keepLinkIds: a.keepLinkIds, close: a.close });
      case 'bundle.create': return A.bundleByRule(db, who, a.rows, a.blocks, a.size);
      case 'bundle.clear': return A.unbundleByRule(db, who, a.rows, a.blocks);
      case 'bundle.auto': return A.bundleAuto(db, who, { rows: a.rows, blocks: a.blocks, size: a.size, shape: a.shape, crossAisle: a.crossAisle, skip: a.skip });
      case 'bundle.manual': return A.bundleManual(db, who, a.seatIds);
      case 'bundle.presets.save': return A.saveBundlePresets(db, who, a.presets);
      case 'bundle.presets.apply': return A.applyBundlePresets(db, who, a.index);
      case 'bundle.snapshot.save': return A.saveBundleSnapshot(db, who);
      case 'bundle.snapshot.restore': return A.restoreBundleSnapshot(db, who, a.which);
      case 'bundle.remove': return A.bundleRemove(db, who, a.seatIds);
    }
  });
}
