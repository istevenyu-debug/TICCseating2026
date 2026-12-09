import { z } from 'zod';
import { getDb } from '@/db/client';
import { BookingError } from '@/lib/booking';
import { handle, readJson } from '@/lib/api';
import { gateByToken, gateInfo, resetPractice, scan, searchTickets } from '@/lib/ticket';
import { emptySeats, placeSeat } from '@/lib/emptySeats';
import { HELP_KINDS, type HelpKind, postHelp, readNotice } from '@/lib/crewComms';

export const dynamic = 'force-dynamic';

/** 驗票頁：門口資訊與人數；?q= 搜尋 */
export async function GET(req: Request, { params }: { params: { token: string } }) {
  return handle(async () => {
    const db = await getDb();
    const sp = new URL(req.url).searchParams;
    if (sp.get('empty')) { await gateByToken(db, params.token); return emptySeats(db); } // 空位（臨時安置，12-09）
    const q = sp.get('q');
    return q !== null ? { results: await searchTickets(db, params.token, q) } : gateInfo(db, params.token);
  });
}

const body = z.object({ qr: z.string().max(200).optional(), serial: z.string().max(40).optional(), paper: z.number().int().min(-1).max(100000).optional(), resetPractice: z.literal(true).optional(),
  eraSeat: z.string().max(20).optional(),
  noQr: z.object({ name: z.string().max(40), phone: z.string().max(30), reason: z.string().max(60) }).optional(),
  noticeRead: z.number().int().positive().optional(),
  place: z.object({ id: z.string().max(20), on: z.boolean() }).optional(),
  help: z.object({ kind: z.string().refine((k) => k in HELP_KINDS), text: z.string().max(200).optional(), ticket: z.record(z.string().max(80)).optional() }).optional(),
});

/** 掃描（qr）或手動輸入序號（serial）入場 */
export async function POST(req: Request, { params }: { params: { token: string } }) {
  return handle(async () => {
    const p = body.safeParse(await readJson(req));
    if (!p.success) throw new BookingError('INVALID', '資料格式不正確');
    if (p.data.resetPractice) return resetPractice(await getDb(), params.token);
    if (p.data.place) { const db = await getDb(); const g = await gateByToken(db, params.token); return placeSeat(db, g, p.data.place.id, p.data.place.on); }
    if (p.data.noticeRead || p.data.help) {
      const db = await getDb();
      const g = await gateByToken(db, params.token);
      return p.data.noticeRead ? readNotice(db, g, p.data.noticeRead) : postHelp(db, g, { ...p.data.help!, kind: p.data.help!.kind as HelpKind });
    }
    return scan(await getDb(), params.token, p.data);
  });
}
