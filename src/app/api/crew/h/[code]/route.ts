import { z } from 'zod';
import { getDb } from '@/db/client';
import { handle } from '@/lib/api';
import { BookingError } from '@/lib/booking';
import { handoffInfo, redeemHandoff } from '@/lib/crew';

export const dynamic = 'force-dynamic';

/** 一次性交接 QR：看是哪個位置 */
export async function GET(_req: Request, { params }: { params: { code: string } }) {
  return handle(async () => handoffInfo(await getDb(), params.code));
}

const body = z.object({ name: z.string().max(40), phone: z.string().max(30) });

/** 填姓名、手機 → 拿到這個位置的驗票連結（碼用掉就失效） */
export async function POST(req: Request, { params }: { params: { code: string } }) {
  return handle(async () => {
    const p = body.safeParse(await req.json().catch(() => null));
    if (!p.success) throw new BookingError('INVALID', '資料格式不正確');
    return redeemHandoff(await getDb(), params.code, p.data);
  });
}
