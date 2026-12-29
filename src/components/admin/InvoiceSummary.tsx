'use client';
/**
 * 發票合計＋下載 Excel（12-29 使用者）：後台「十、電子發票」與會計畫面共用。
 * 合計只算正式模式開的；測試、模擬另列，不混在一起。
 */
type I = {
  id: number; orderNo: string; status: string; env: string; invoiceNo: string; invoiceDate: string; randomNumber: string; amount: number; buyer: string;
  name: string; phone: string; email: string; issuedBy: string | null; voidReason: string | null; error: string | null;
  mail?: { to: string; problem: string; notified: { to: string; at: string }[] } | null;
};
const ST: Record<string, string> = { pending: '待開立', failed: '開立失敗', issued: '已開立', void: '已作廢' };
const ENV: Record<string, string> = { prod: '正式', test: '測試', mock: '模擬' };
const n = (v: number) => v.toLocaleString('en-US');

export function invoiceTotals(invs: I[]) {
  const sum = (xs: I[]) => ({ n: xs.length, amount: xs.reduce((a, x) => a + x.amount, 0) });
  return {
    issued: sum(invs.filter((x) => x.status === 'issued' && x.env === 'prod')),
    voided: sum(invs.filter((x) => x.status === 'void' && x.env === 'prod' && x.invoiceNo)),
    todo: sum(invs.filter((x) => x.status === 'pending' || x.status === 'failed')),
    test: sum(invs.filter((x) => x.status === 'issued' && x.env !== 'prod')),
  };
}

async function download(invs: I[], title: string) {
  const X = await import('xlsx');
  const tt = invoiceTotals(invs);
  const head = ['發票號碼', '開立日期', '隨機碼', '狀態', '模式', '訂單', '訂購人', '手機', '發票對象', '金額', '開立人', '作廢原因／錯誤', '通知信寄到', '補寄'];
  const rows = [...invs].sort((a, b) => (a.invoiceDate || '9').localeCompare(b.invoiceDate || '9') || a.orderNo.localeCompare(b.orderNo)).map((x) => [
    x.invoiceNo, x.invoiceDate, x.randomNumber, ST[x.status] ?? x.status, ENV[x.env] ?? x.env, x.orderNo, x.name, x.phone, x.buyer, x.amount, x.issuedBy ?? '',
    x.status === 'void' ? x.voidReason ?? '' : x.status === 'failed' ? x.error ?? '' : '',
    x.status === 'issued' ? (x.mail?.to || '（沒有 Email）') : '', (x.mail?.notified ?? []).map((m) => m.to).join('、'),
  ]);
  const wb = X.utils.book_new();
  const ws = X.utils.aoa_to_sheet([head, ...rows, [], ['', '', '', '正式已開立合計', '', '', '', '', `${tt.issued.n} 張`, tt.issued.amount]]);
  ws['!cols'] = head.map((h) => ({ wch: /對象|原因|通知|補寄/.test(h) ? 28 : /日期/.test(h) ? 20 : 12 }));
  X.utils.book_append_sheet(wb, ws, '發票清單');
  const sum = X.utils.aoa_to_sheet([
    ['項目', '張數', '金額'],
    ['正式・已開立', tt.issued.n, tt.issued.amount],
    ['正式・已作廢', tt.voided.n, tt.voided.amount],
    ['待開立（含開立失敗）', tt.todo.n, tt.todo.amount],
    ['測試／模擬開的（不是正式發票）', tt.test.n, tt.test.amount],
  ]);
  sum['!cols'] = [{ wch: 30 }, { wch: 8 }, { wch: 14 }];
  X.utils.book_append_sheet(wb, sum, '合計');
  const d = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16).replace(/[-: ]/g, '');
  X.writeFile(wb, `${title}-${d}.xlsx`);
}

export default function InvoiceSummary({ invs, title = '發票清單', note }: { invs: I[]; title?: string; note?: string }) {
  const tt = invoiceTotals(invs);
  return (
    <div className="note" style={{ marginBottom: 8, display: 'flex', flexWrap: 'wrap', gap: '4px 16px', alignItems: 'center' }}>
      <span>正式已開立 <b>{n(tt.issued.n)}</b> 張・<b>NT${n(tt.issued.amount)}</b></span>
      <span className="small">已作廢 {n(tt.voided.n)} 張・NT${n(tt.voided.amount)}</span>
      <span className="small">待開立 {n(tt.todo.n)} 張・NT${n(tt.todo.amount)}</span>
      {tt.test.n > 0 && <span className="small err-text">測試／模擬開的 {n(tt.test.n)} 張・NT${n(tt.test.amount)}（不算）</span>}
      <button className="btn small" style={{ marginLeft: 'auto' }} onClick={() => download(invs, title)}>下載發票清單 Excel</button>
      {note && <span className="small muted" style={{ flexBasis: '100%' }}>{note}</span>}
    </div>
  );
}
