import { handle, originOf } from '@/lib/api';
import { rememberOrigin } from '@/lib/push';
import { requireAdmin } from '@/lib/adminApi';
import { getAdminState, recentAudit } from '@/lib/admin';
import { listNotifications, publicNotifyConfig } from '@/lib/notify';
import { listInvoices, publicEinvConfig } from '@/lib/einvoice';
import { listVips } from '@/lib/vip';
import { joinAdminState } from '@/lib/joinQueue';
import { giftAdminState } from '@/lib/joinGift';
import { salesOverview } from '@/lib/sales';
import { backupDir, listBackups } from '@/lib/backup';
import { listBank } from '@/lib/bank';
import { floor3State } from '@/lib/card';
import { listCardLinks } from '@/lib/cardLink';
import { getFlowImage, getLineCfg, getPreorderSettings, getPushLink, listPreorders, preorderMenuFull } from '@/lib/preorder';
import { getFormKey } from '@/lib/formIn';
import { checkinSummary, listGates } from '@/lib/ticket';
import { boardAdminState } from '@/lib/checkinBoard';
import { leadAdminView } from '@/lib/crew';
import { liveAt, practiceStats } from '@/lib/practice';
import { isSafeMode } from '@/lib/safeMode';
import { listUpgrades } from '@/lib/upgrade';
import { pendingImportMails } from '@/lib/vipImport';
import { listCharity } from '@/lib/charity';
import { adminView as vipCardView, getVipCard } from '@/lib/vipCard';
import { financeState, getFinanceCombos } from '@/lib/finance';
import { buyerCheck } from '@/lib/buyerCheck';
import { listUsers, pendingSetups } from '@/lib/accounts';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return handle(async () => {
    const { db, user } = await requireAdmin({ finance: true });
    if (user.role === 'finance') return financeState(db, user); // 會計：只給可開方案的發票
    // 系統管理員「看會計畫面」（12-29）：同一份會計資料，畫面只能看、不能操作
    if (user.role === 'admin' && new URL(req.url).searchParams.get('as') === 'finance') return { ...(await financeState(db, { ...user, role: 'finance' })), preview: true };
    await rememberOrigin(db, originOf(req));
    const charity = user.role === 'admin' ? await listCharity(db) : null; // 先做：確保有「保留：公益」用途，座位圖筆刷才看得到
    return { user, users: user.role === 'admin' ? await listUsers(db) : [], setups: user.role === 'admin' ? await pendingSetups(db) : {}, financeCombos: await getFinanceCombos(db), ...(await getAdminState(db)), notify: await publicNotifyConfig(db), einvoice: await publicEinvConfig(db), invoices: await listInvoices(db), vips: await listVips(db), backups: { dir: backupDir(), list: listBackups().slice(0, 3), count: listBackups().length }, notifications: await listNotifications(db, 300), preorders: await listPreorders(db), bank: await listBank(db), preMenu: (await preorderMenuFull(db)).items, form: { key: await getFormKey(db), base: (process.env.PUBLIC_BASE_URL || originOf(req)).replace(/\/$/, '') }, pushLink: await getPushLink(db), line: await getLineCfg(db), preorderSettings: await getPreorderSettings(db), flowImage: (await getFlowImage(db))?.ver ?? null, audit: await recentAudit(db), gates: await listGates(db), checkins: await checkinSummary(db), board: user.role === 'admin' ? await boardAdminState(db) : null, crewLead: user.role === 'admin' ? await leadAdminView(db) : null, practice: { liveAt: (await liveAt(db)).toISOString(), ...(await practiceStats(db)) }, safeMode: isSafeMode(), upgrades: user.role === 'admin' ? await listUpgrades(db) : [], vipMails: user.role === 'admin' ? await pendingImportMails(db) : [], charity, vipCard: user.role === 'admin' ? vipCardView(await getVipCard(db)) : null, charityCard: user.role === 'admin' ? vipCardView(await getVipCard(db, 'charity')) : null, influencerCard: user.role === 'admin' ? vipCardView(await getVipCard(db, 'influencer')) : null, paidCard: user.role === 'admin' ? vipCardView(await getVipCard(db, 'paid')) : null, floor3: await floor3State(db), cardLinks: await listCardLinks(db), join: await joinAdminState(db, (process.env.PUBLIC_BASE_URL || originOf(req)).replace(/\/$/, '')), gift: await giftAdminState(db, (process.env.PUBLIC_BASE_URL || originOf(req)).replace(/\/$/, '')), sales: await salesOverview(db), buyerCheck: user.role === 'admin' ? await buyerCheck(db) : null };
  });
}
