'use client';

/**
 * 尊榮席／感恩席票卡頁（12-02）：同一位負責人，張數多 → 分區看。
 * - 分頁：尊榮席、感恩席、其他付費；感恩席一筆訂單＝一區（左邊清單點一區只看那一區）。
 * - 一筆一張卡：買方、座位與持票人、Email（跟購買時不同＝紅字，列出寄過的信箱）、寄送／確認收到／找不到 QR。
 * - 看 QR（每席一個，可下載圖片）、寄出（先看信、可加話、可改 Email）、這一區全部寄出（先列清單）。
 */
import { useMemo, useState } from 'react';
import TicketQR from './TicketQR';
import { downloadCard } from './vipCardImage';
import { MailBox, type MailPv } from './VipCardApp';

type Res<T> = { ok: true; data: T } | { ok: false; message: string; code?: string };
type Tab = 'honor' | 'thanks' | 'other';
export type PaidOrder = {
  orderId: number; orderNo: string; combo: string; tab: Tab; sets: number; name: string; phone: string; email: string;
  purchaseEmail: string; emails: { email: string; at: string; how: string }[]; changed: boolean;
  seats: { serial: string; value: string; seat: string; holder: string; entered: boolean }[];
  sentAt: string | null; sending: boolean; failed: boolean; receivedAt: string | null; lostAt: string | null; lastNote: string;
};
export type PaidData = { kind: 'paid'; label: string; event: { name: string; showAt: string }; leader: string; asAdmin?: boolean; off?: boolean; orders: PaidOrder[]; log: { at: string; actor: string; what: string; text: string }[] };
type Call = <T>(method: string, body?: unknown) => Promise<Res<T>>;
type Preview = { list: { orderId: number; name: string; email: string; seats: string[] }[]; sentCount: number; noEmail: { orderId: number; name: string; seats: string[] }[] };

const TABS: { k: Tab; name: string }[] = [{ k: 'honor', name: '尊榮席' }, { k: 'thanks', name: '感恩席' }, { k: 'other', name: '其他付費' }];
const tw = (iso: string) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/** 找不到 QR 之後還沒重寄 */
const lostOpen = (o: PaidOrder) => !!o.lostAt && (!o.sentAt || o.sentAt < o.lostAt);
const FILTERS: { k: string; name: string; test: (o: PaidOrder) => boolean }[] = [
  { k: 'all', name: '全部', test: () => true },
  { k: 'lost', name: '找不到 QR', test: lostOpen },
  { k: 'unsent', name: '未寄', test: (o) => !o.sentAt && !o.sending },
  { k: 'wait', name: '已寄未確認', test: (o) => !!o.sentAt && !o.receivedAt },
  { k: 'ok', name: '已確認', test: (o) => !!o.receivedAt },
  { k: 'changed', name: 'Email 改過', test: (o) => o.changed },
];
const RED = '#b42318';

export default function PaidView({ data, call, reload }: { data: PaidData; call: Call; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>(() => (data.orders.some((o) => o.tab === 'honor') ? 'honor' : 'thanks'));
  const [area, setArea] = useState<number | null>(null); // 感恩席：只看某一筆（一區）
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ id: number; ok: boolean; text: string } | null>(null);
  const [showQr, setShowQr] = useState<number | null>(null);
  const [compose, setCompose] = useState<{ o: PaidOrder; email: string; pv: MailPv; note: string } | null>(null);
  const [all, setAll] = useState<Preview | null>(null);
  const [allNote, setAllNote] = useState<Record<number, string>>({});
  const [allMsg, setAllMsg] = useState('');

  const inTab = data.orders.filter((o) => o.tab === tab);
  const ft = FILTERS.find((f) => f.k === filter)!;
  const k = q.trim().toLowerCase();
  // 找不到 QR 的排最上面
  const list = useMemo(() => inTab.filter((o) => (area == null || o.orderId === area) && ft.test(o)
    && (!k || o.name.toLowerCase().includes(k) || o.email.includes(k) || o.phone.includes(k) || o.orderNo.toLowerCase().includes(k) || o.seats.some((s) => s.seat.includes(k) || s.holder.toLowerCase().includes(k))))
    .sort((a, b) => Number(lostOpen(b)) - Number(lostOpen(a))), [inTab, area, ft, k]);
  const seatsN = (os: PaidOrder[]) => os.reduce((a, o) => a + o.seats.length, 0);
  const lostN = data.orders.filter(lostOpen).length;

  async function openSend(o: PaidOrder) {
    setMsg(null); setBusy(true);
    const r = await call<MailPv>('POST', { action: 'preview', orderId: o.orderId });
    setBusy(false);
    if (!r.ok) { setMsg({ id: o.orderId, ok: false, text: r.message }); return; }
    setCompose({ o, email: o.email, pv: r.data, note: r.data.lastNote });
  }
  async function sendNow() {
    if (!compose) return;
    const { o, email, note } = compose;
    setBusy(true);
    const r = await call<{ to: string }>('POST', { action: 'send', orderId: o.orderId, email: email.trim() !== o.email ? email.trim() : undefined, note: note.trim() || undefined });
    setBusy(false);
    setMsg({ id: o.orderId, ok: r.ok, text: r.ok ? `已寄到 ${r.data.to}（約 1 分鐘內收到）` : r.message });
    if (r.ok) { setCompose(null); await reload(); }
  }
  async function previewAll() {
    setAllMsg(''); setBusy(true);
    const r = await call<Preview>('POST', { action: 'sendAll', dry: true, only: list.map((o) => o.orderId) });
    setBusy(false);
    if (r.ok) { setAll(r.data); setAllNote({}); } else setAllMsg(r.message);
  }
  async function sendAll() {
    if (!all) return;
    setBusy(true);
    const r = await call<{ done: { orderId: number }[]; skipped: { orderId: number; why: string }[] }>('POST', { action: 'sendAll', dry: false, only: list.map((o) => o.orderId), pick: all.list.map((x) => ({ orderId: x.orderId, email: x.email, note: (allNote[x.orderId] ?? '').trim() || undefined })) });
    setBusy(false);
    setAllMsg(r.ok ? `已寄出 ${r.data.done.length} 封${r.data.skipped.length ? `，${r.data.skipped.length} 封沒寄（${r.data.skipped.map((x) => x.why).join('、')}）` : ''}` : r.message);
    if (r.ok) { setAll(null); await reload(); }
  }
  async function img(o: PaidOrder, s: PaidOrder['seats'][number]) {
    try {
      await downloadCard({ seat: s.seat, name: s.holder || o.name, org: '', serial: s.serial, value: s.value, eventName: data.event.name, showAt: data.event.showAt, badge: o.tab === 'honor' ? '尊榮席' : o.tab === 'thanks' ? '感恩席' : o.combo, prefix: o.tab === 'honor' ? 'ZR' : 'GE' });
    } catch (e) { setMsg({ id: o.orderId, ok: false, text: (e as Error).message || '下載失敗' }); }
  }

  return (
    <main className="wrap" style={{ maxWidth: 1180 }}>
      <div className="card" style={{ marginBottom: 12 }}>
        {data.asAdmin && <div className="note small" style={{ margin: '0 0 8px', background: '#eef2ff' }}>系統管理員檢視：畫面與負責人 {data.leader} 看到的相同；您的操作會記在您的帳號。{data.off ? '　※ 連結目前停用中，負責人進不來。' : ''}</div>}
        <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>尊榮席／感恩席 票卡</h1>
        <div className="small muted">{data.event.name}・{data.leader} 您好</div>
        <p style={{ margin: '8px 0 0' }}>共 <b>{data.orders.length}</b> 筆・<b>{seatsN(data.orders)}</b> 席・已寄 <b>{data.orders.filter((o) => o.sentAt).length}</b>・已確認收到 <b>{data.orders.filter((o) => o.receivedAt).length}</b>
          {lostN > 0 && <>・<b style={{ color: RED }}>找不到 QR {lostN}</b></>}</p>
        <p className="small" style={{ margin: '4px 0 0' }}>一筆一張卡。按「看 QR」可截圖或下載圖片用 LINE 傳；按「寄出」會先顯示信的內容，可加一段話、也可以改 Email。<span style={{ color: RED }}>紅字＝Email 跟購買時不一樣</span>，下面列出寄過的信箱。</p>
      </div>

      <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        {TABS.filter((x) => x.k !== 'other' || data.orders.some((o) => o.tab === 'other')).map((x) => {
          const os = data.orders.filter((o) => o.tab === x.k);
          return <button key={x.k} className={`btn${tab === x.k ? ' pri' : ''}`} onClick={() => { setTab(x.k); setArea(null); setAll(null); }}>{x.name}（{os.length} 筆・{seatsN(os)} 席{os.some(lostOpen) ? `・找不到 ${os.filter(lostOpen).length}` : ''}）</button>;
        })}
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {tab !== 'honor' && inTab.length > 1 && <div className="card" style={{ flex: '0 0 250px', maxHeight: '80vh', overflow: 'auto', padding: 8 }}>
          <div className="small muted" style={{ margin: '2px 4px 6px' }}>{tab === 'thanks' ? '感恩席：一組一區' : '每一筆一區'}</div>
          <button className={`btn small${area == null ? ' pri' : ''}`} style={{ width: '100%', marginBottom: 4 }} onClick={() => { setArea(null); setAll(null); }}>全部（{inTab.length}）</button>
          {inTab.map((o, i) => (
            <button key={o.orderId} className={`btn small${area === o.orderId ? ' pri' : ''}`} style={{ width: '100%', marginBottom: 4, textAlign: 'left', borderColor: lostOpen(o) ? RED : undefined }} onClick={() => { setArea(o.orderId); setAll(null); }}>
              <b>第 {i + 1} 區</b> {o.name}<div className="muted" style={{ fontSize: 12 }}>{o.seats.length} 席・{o.receivedAt ? '✅ 已確認' : o.sentAt ? '已寄' : '未寄'}{lostOpen(o) ? '・找不到 QR' : ''}{o.changed ? '・Email 改過' : ''}</div>
            </button>
          ))}
        </div>}

        <div style={{ flex: '1 1 520px', minWidth: 0 }}>
          <div className="card" style={{ padding: 10, marginBottom: 10 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {FILTERS.map((f) => { const n = inTab.filter((o) => (area == null || o.orderId === area) && f.test(o)).length; return <button key={f.k} className={`btn small${filter === f.k ? ' pri' : ''}`} style={f.k === 'lost' && n ? { color: filter === f.k ? undefined : RED, borderColor: RED } : undefined} onClick={() => setFilter(f.k)}>{f.name} {n}</button>; })}
              <input placeholder="搜尋姓名、Email、手機、座位" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: '1 1 180px' }} />
            </div>
            <div className="row" style={{ gap: 6, marginTop: 8 }}>
              <button className="btn" disabled={busy || !list.length} onClick={previewAll}>這裡的 {list.length} 筆全部寄出…</button>
              {allMsg && <span className="small">{allMsg}</span>}
            </div>
            {all && <div className="note" style={{ marginTop: 8 }}>
              {all.list.length ? <>
                <b>要寄出 {all.list.length} 封</b>（還沒寄過、或按了「找不到 QR」之後還沒重寄的）：
                <table className="tbl small" style={{ width: '100%', marginTop: 4 }}><tbody>
                  {all.list.map((x) => <tr key={x.orderId}><td>{x.seats.join('、')}</td><td>{x.name}<div className="mono muted">{x.email}</div>
                    <textarea rows={2} maxLength={500} placeholder="想對他說的話（選填，會放在信的開頭）" value={allNote[x.orderId] ?? ''} onChange={(e) => setAllNote((m) => ({ ...m, [x.orderId]: e.target.value }))} style={{ width: '100%', marginTop: 4 }} /></td></tr>)}
                </tbody></table>
              </> : <b>這裡都寄過了。</b>}
              {all.sentCount > 0 && <div className="small muted">已寄過 {all.sentCount} 筆，不會重複寄（要重寄請在那一筆按「再寄一次」）。</div>}
              {all.noEmail.length > 0 && <div className="small" style={{ color: RED }}>沒有 Email、不會寄：{all.noEmail.map((x) => x.name).join('、')}</div>}
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                {all.list.length > 0 && <button className="btn pri" disabled={busy} onClick={sendAll}>確定寄出這 {all.list.length} 封</button>}
                <button className="btn" onClick={() => setAll(null)}>取消</button>
              </div>
            </div>}
          </div>

          {!list.length && <div className="card muted">沒有符合的資料。</div>}
          {list.map((o) => (
            <div key={o.orderId} className="card" style={{ marginBottom: 10, borderColor: lostOpen(o) ? RED : undefined, borderWidth: lostOpen(o) ? 2 : undefined }}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div><b style={{ fontSize: 17 }}>{o.name}</b> <span className="small muted">{o.orderNo}・{o.combo}{o.sets > 1 ? ` ${o.sets} 份` : ''}・{o.seats.length} 席{o.phone ? `・${o.phone}` : ''}</span></div>
                <div className="small">
                  {lostOpen(o) && <b style={{ color: RED }}>🔴 找不到 QR（{tw(o.lostAt!)}）・請重寄　</b>}
                  {o.receivedAt ? <span className="ok-text">✅ 已確認收到 {tw(o.receivedAt)}</span> : o.sending ? '寄送中…' : o.sentAt ? `已寄 ${tw(o.sentAt)}・未確認` : o.failed ? <span style={{ color: RED }}>寄送失敗</span> : <span className="muted">未寄</span>}
                </div>
              </div>
              <div className="small" style={{ marginTop: 4 }}>座位：{o.seats.map((s) => `${s.seat}${s.holder && s.holder !== o.name ? `（${s.holder}）` : ''}${s.entered ? '✓入場' : ''}`).join('、')}</div>
              <div className="small" style={{ marginTop: 4 }}>寄到：<b className="mono" style={{ color: o.changed ? RED : undefined }}>{o.email || '（沒有 Email）'}</b></div>
              {o.changed && <div className="small" style={{ marginTop: 4, padding: '6px 8px', border: `1px solid ${RED}`, borderRadius: 6, color: RED, background: '#fff5f4' }}>
                ⚠ Email 跟購買時不一樣（購買時：<span className="mono">{o.purchaseEmail || '—'}</span>）。寄過的信箱：
                {o.emails.map((x) => <div key={x.email + x.at} className="mono">・{x.email}（{x.how} {tw(x.at)}）</div>)}
              </div>}
              <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="btn small" onClick={() => setShowQr(showQr === o.orderId ? null : o.orderId)}>{showQr === o.orderId ? '收起 QR' : `看 QR（${o.seats.length}）`}</button>
                <button className={`btn small${lostOpen(o) || !o.sentAt ? ' pri' : ''}`} disabled={busy} onClick={() => openSend(o)}>{o.sentAt ? '再寄一次…' : '寄出…'}</button>
              </div>
              {showQr === o.orderId && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
                {o.seats.map((s) => <div key={s.serial} style={{ border: '1px solid #e3e7ef', borderRadius: 8, padding: 8, textAlign: 'center', width: 170 }}>
                  <div style={{ fontWeight: 700 }}>{s.seat}</div><div className="small muted">{s.holder || o.name}</div>
                  <div style={{ display: 'flex', justifyContent: 'center', margin: '6px 0' }}><TicketQR serial={s.serial} value={s.value} size={140} /></div>
                  {s.entered ? <div className="small ok-text">已入場</div> : <button className="btn small" onClick={() => img(o, s)}>下載圖片</button>}
                </div>)}
              </div>}
              {compose?.o.orderId === o.orderId && <div className="card" style={{ marginTop: 8, padding: 10, borderColor: '#8a6a2a' }}>
                <label className="f">寄到（可改；改了會記下來，紅字提醒）<input type="email" value={compose.email} onChange={(e) => setCompose({ ...compose, email: e.target.value })} /></label>
                {compose.email.trim().toLowerCase() !== o.email && <div className="small" style={{ color: RED }}>會改寄到新的 Email：{compose.email.trim()}</div>}
                <b>信的內容</b>
                <MailBox pv={compose.pv} note={compose.note} edit={(note) => setCompose({ ...compose, note })} />
                <div className="row" style={{ gap: 6, marginTop: 8 }}>
                  <button className="btn pri" disabled={busy || !compose.email.trim()} onClick={sendNow}>確定寄出</button>
                  <button className="btn" onClick={() => setCompose(null)}>取消</button>
                </div>
              </div>}
              {msg?.id === o.orderId && <div className={`note${msg.ok ? '' : ' err'}`} style={{ marginTop: 6 }}>{msg.text}</div>}
            </div>
          ))}
        </div>
      </div>

      {data.log.length > 0 && <details className="card"><summary>紀錄（最近 {data.log.length} 筆）</summary>
        <table className="tbl small" style={{ width: '100%' }}><tbody>{data.log.map((x, i) => <tr key={i}><td style={{ whiteSpace: 'nowrap' }}>{tw(x.at)}</td><td>{x.text}</td><td className="muted">{x.actor}</td></tr>)}</tbody></table>
      </details>}
    </main>
  );
}
