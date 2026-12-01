import { getDb } from '@/db/client';
import { handle } from '@/lib/api';
import { receiptConfirm, receiptLost, receiptView } from '@/lib/vipCard';

export const dynamic = 'force-dynamic';

/** 收件確認頁：打開（GET）只顯示，不算確認；按「我收到了」（POST）才記；{ action: 'lost' }＝找不到 QR，請重寄（12-02） */
export async function GET(_req: Request, { params }: { params: { t: string } }) {
  return handle(async () => receiptView(await getDb(), params.t));
}
export async function POST(req: Request, { params }: { params: { t: string } }) {
  const body = await req.json().catch(() => ({})) as { action?: string };
  return handle(async () => (body.action === 'lost' ? receiptLost(await getDb(), params.t) : receiptConfirm(await getDb(), params.t)));
}
