'use client';
/** 後台首頁：全場銷售總覽（2M 本系統即時＋年代 2–5 樓依最後上傳的名單） */
import { Fragment, useRef, useState } from 'react';
import type { SalesOverview } from '@/lib/sales';
import { countSeatmap } from '@/lib/seatmapCount';

type Act = (body: Record<string, unknown>, ok?: string) => Promise<unknown>;
const tw = (iso: string | null) => (iso ? new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
const n = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());

export function SalesCard({ s, act, admin, busy }: { s: SalesOverview | null; act: Act; admin: boolean; busy: boolean }) {
  const [edit, setEdit] = useState(false);
  const [caps, setCaps] = useState<Record<string, string>>({});
  if (!s) return null;
  const editable = s.hall.filter((h) => h.by === '年代' && h.key !== '3F');
  const startEdit = () => { setCaps(Object.fromEntries(editable.map((h) => [h.key, h.total ? String(h.total) : '']))); setEdit(true); };
  const save = async () => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(caps)) { const x = Number(v.replace(/[^\d]/g, '')); if (x > 0) out[k] = x; }
    if (await act({ action: 'sales.caps', caps: out }, '已儲存總席數')) setEdit(false);
  };
  const r = { textAlign: 'right' as const, paddingLeft: 10 };
  return (
    <div className="card sales" style={{ gridColumn: '1 / -1', justifySelf: 'start', maxWidth: '100%', width: 'fit-content' }}>
      <h3 style={{ marginTop: 0 }}>全場銷售總覽</h3>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 520 }}>總席數依 TICC 大會堂座位示意圖。2M、3F 兩側：本系統即時；年代（3F 中間、4F、5F、輪椅席）：依最後上傳的年代售出明細 <b>{tw(s.era.at)}</b>。</p>
      <div className="tbl" style={{ overflowX: 'auto' }}><table style={{ width: 'auto' }}>
        <thead><tr><th style={{ textAlign: 'left' }}>區域</th><th style={r}>總席數</th><th style={r}>已售</th><th style={r}>尚可售</th></tr></thead>
        <tbody>
          {s.hall.map((h) => (<Fragment key={h.key}>
            <tr>
              <td style={{ whiteSpace: 'nowrap' }}>{h.label}
                <div className="small muted" style={{ whiteSpace: 'normal', maxWidth: 230 }}>
                  {(h.note.startsWith('座位圖') // 座位圖的統計時間放最後，其餘照原本順序
                    ? [h.by, h.prices.map((p) => `${n(p.price)}×${n(p.n)}`).join('・'), h.refunded ? `退 ${n(h.refunded)}` : '', h.note]
                    : [h.by, h.note, h.prices.map((p) => `${n(p.price)}×${n(p.n)}`).join('・'), h.refunded ? `退 ${n(h.refunded)}` : '']).filter(Boolean).join('｜')}</div>
              </td>
              <td style={r}>{edit && caps[h.key] !== undefined
                ? <input inputMode="numeric" value={caps[h.key]} style={{ width: 70, textAlign: 'right' }} onChange={(e) => setCaps({ ...caps, [h.key]: e.target.value })} />
                : n(h.total)}</td>
              <td style={r}>{n(h.sold)}</td>
              <td style={{ ...r, fontWeight: 700, whiteSpace: 'nowrap', color: h.left === 0 ? 'var(--red)' : undefined }}>{h.left === 0 ? '售完' : <>{n(h.left)}{pct(h.left, h.total)}</>}</td>
            </tr>
            {h.key === '2M' && s.twoM.plans.map((p) => (
              <tr key={`p${p.id}`} className="small">
                <td style={{ paddingLeft: 14 }}>{p.name}<span className="muted">（{p.size} 席一組）</span>
                  {admin && edit && <button className="btn small" style={{ marginLeft: 6, padding: '0 6px' }} disabled={busy} onClick={() => act({ action: 'sales.hidePlan', id: p.id, hidden: true }, `「${p.name}」不列入銷售總覽`)}>不列入</button>}
                  <div className="muted" style={{ whiteSpace: 'normal', maxWidth: 230 }}>{[p.pending ? `待確認 ${p.pending}` : '', p.owed ? `已付未劃 ${p.owed}` : '', p.vip ? `VIP／公益／網紅佔 ${p.vip} 組` : ''].filter(Boolean).join('・') || '　'}</div></td>
                <td style={r}>{n(p.sold + p.pending + p.owed + p.vip + p.left)} 組</td>
                <td style={r}>{n(p.sold)} 組</td>
                <td style={{ ...r, fontWeight: 700, whiteSpace: 'nowrap', color: p.left === 0 ? 'var(--red)' : undefined }}>{p.left === 0 ? '售完' : <>{n(p.left)} 組{pct(p.left, p.sold + p.pending + p.owed + p.vip + p.left)}</>}</td>
              </tr>
            ))}
            {(h.key === '2M' || h.key === '3F側') && (s.detail.byArea.find((a) => a.area === (h.key === '2M' ? '2M' : '3F 兩側'))?.rows ?? [])
              .filter((x) => !(h.key === '2M' && x.paid && s.twoM.plans.some((p) => p.name === x.cat))).map((x) => (
              <tr key={`d${x.cat}${x.paid}`} className="small">
                <td style={{ paddingLeft: 14 }}>{h.key === '2M' ? '2M ' : '3F '}{x.cat}<span className="muted">（{x.paid ? `收費・${x.payer}` : '未收費'}）</span></td>
                <td style={r}></td><td style={r}>{n(x.n)} 席</td><td style={r}>{x.paid ? <span className="muted">NT${n(x.amount)}</span> : ''}</td>
              </tr>
            ))}
          </Fragment>))}
          <tr style={{ fontWeight: 800, borderTop: '2px solid var(--line)' }}><td>全場</td><td style={r}>{n(s.hallSum.total)}</td><td style={r}>{n(s.hallSum.sold)}</td><td style={{ ...r, whiteSpace: 'nowrap' }}>{n(s.hallSum.left)}{pct(s.hallSum.left, s.hallSum.total)}</td></tr>
        </tbody>
      </table></div>

      <h4 style={{ margin: '12px 0 4px' }}>樓層收費／未收費席數</h4>
      <div className="tbl" style={{ overflowX: 'auto' }}><table style={{ width: 'auto' }}>
        <thead><tr><th style={{ textAlign: 'left' }}>區域</th><th style={r}>收費・自己收</th><th style={r}>收費・年代收</th><th style={r}>未收費</th><th style={r}>金額 NT$</th><th style={{ textAlign: 'left', paddingLeft: 10 }}>未收費細分</th></tr></thead>
        <tbody>{s.detail.byArea.map((a) => (
          <tr key={a.area}>
            <td><b>{a.area}</b>{(a.gear > 0 || a.pending > 0) && <div className="small muted">{[a.gear ? `器材 ${a.gear}（不收費、不入場，另計）` : '', a.pending ? `待確認收款 ${a.pending}` : ''].filter(Boolean).join('・')}</div>}</td>
            <td style={r}>{a.ours ? n(a.ours) : ''}</td><td style={r}>{a.era ? n(a.era) : ''}</td><td style={r}>{a.freeN ? n(a.freeN) : ''}</td><td style={r}>{n(a.amount)}</td>
            <td className="small" style={{ paddingLeft: 10, whiteSpace: 'normal', maxWidth: 260 }}>{a.rows.filter((x) => !x.paid).map((x) => `${x.cat} ${n(x.n)}`).join('・')}</td>
          </tr>
        ))}
          <tr style={{ fontWeight: 800, borderTop: '2px solid var(--line)' }}><td>全場</td>
            <td style={r}>{n(s.detail.payers[0].n)}</td><td style={r}>{n(s.detail.payers[1].n)}</td><td style={r}>{n(s.detail.total.freeN)}</td><td style={r}>{n(s.detail.total.amount)}</td>
            <td className="small muted" style={{ paddingLeft: 10 }}>{s.detail.total.gear ? `另有器材 ${n(s.detail.total.gear)} 席` : ''}</td></tr>
        </tbody>
      </table></div>

      <MoneyTable m={s.detail.money} />

      <h4 style={{ margin: '12px 0 4px' }}>單價金額報表</h4>
      <div className="tbl" style={{ overflowX: 'auto' }}><table style={{ width: 'auto' }}>
        <thead><tr><th style={{ textAlign: 'left' }}>收款</th><th style={{ textAlign: 'left' }}>區域</th><th style={{ textAlign: 'left' }}>類別</th><th style={r}>單價</th><th style={r}>張數</th><th style={r}>金額 NT$</th></tr></thead>
        <tbody>{s.detail.payers.map((p) => (<Fragment key={p.payer}>
          {p.rows.map((x, i) => (
            <tr key={`${x.area}${x.cat}${x.price}`}><td>{i === 0 ? <b>{p.payer}</b> : ''}</td><td>{x.area}</td><td>{x.cat}</td><td style={r}>{n(x.price)}</td><td style={r}>{n(x.n)}</td><td style={r}>{n(x.amount)}</td></tr>
          ))}
          <tr style={{ fontWeight: 700, background: 'var(--soft, #f5f7fb)' }}><td colSpan={4}>{p.payer} 小計</td><td style={r}>{n(p.n)}</td><td style={r}>{n(p.amount)}</td></tr>
        </Fragment>))}
          <tr style={{ fontWeight: 800, borderTop: '2px solid var(--line)' }}><td colSpan={4}>合計（收費）</td><td style={r}>{n(s.detail.total.paidN)}</td><td style={r}>{n(s.detail.total.amount)}</td></tr>
          {s.detail.vsHome.diff !== 0 && <tr className="small"><td colSpan={6} style={{ whiteSpace: 'normal', maxWidth: 640 }}>
            <b>自己收 {n(s.detail.vsHome.ours)} 和首頁「已到帳金額」{n(s.detail.vsHome.home)} 差 {n(s.detail.vsHome.diff)}：</b>
            <ul style={{ margin: '2px 0 0 18px', padding: 0 }}>
              {s.detail.vsHome.items.map((it) => <li key={it.why}>{it.why}：<b>{it.amount > 0 ? '+' : ''}{n(it.amount)}</b>
                <div className="muted">{it.list.slice(0, 40).join('；')}{it.list.length > 40 ? `…（共 ${it.list.length} 筆）` : ''}</div></li>)}
              {s.detail.vsHome.rest !== 0 && <li className="err-text">其他差 {n(s.detail.vsHome.rest)}（請截圖給我查）</li>}
            </ul>
          </td></tr>}
          <tr className="small muted"><td colSpan={6}>未收費 {n(s.detail.total.freeN)} 席（VIP、公益、網紅、記者、贈席、志工、年代 0 元…）不列入金額。自己收的單價是每席實收（組合票照方案分攤）。</td></tr>
        </tbody>
      </table></div>

      <div className="note" style={{ marginTop: 8, maxWidth: 520 }}>
        <b>應入場（＝驗票看板「應驗」）：{n(s.expected.total)}</b>
        <div className="small">我們的票 {n(s.expected.ours)}・年代 {n(s.expected.era)}</div>
        <div className="small muted">和上面「已售」不同的地方：器材位算已售、不用入場（{n(s.expected.gear)} 席）；年代和上面一樣照售出明細張數。劃了位就算已售、也要入場{s.expected.noname ? `（其中 ${n(s.expected.noname)} 席還沒填名）` : ''}。</div>
        <details style={{ marginTop: 6 }}>
          <summary className="small" style={{ cursor: 'pointer' }}><b>對帳明細：已售 {n(s.hallSum.sold)} 和應入場 {n(s.expected.total)} 差在哪裡</b></summary>
          <div className="tbl"><table style={{ width: 'auto' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>區</th><th style={r}>已售</th><th style={r}>應入場</th><th style={r}>差</th></tr></thead>
            <tbody>{s.recon.rows.map((x) => (
              <Fragment key={x.area}>
                <tr><td><b>{x.area}</b></td><td style={r}>{n(x.sold)}</td><td style={r}>{n(x.expected)}</td>
                  <td style={{ ...r, fontWeight: 700, color: x.expected !== x.sold ? 'var(--red)' : undefined }}>{x.expected === x.sold ? '一致' : `${x.expected > x.sold ? '+' : '−'}${n(Math.abs(x.expected - x.sold))}`}</td></tr>
                {x.items.map((it) => (
                  <tr key={it.why} className="small"><td colSpan={4} style={{ paddingLeft: 14, whiteSpace: 'normal', maxWidth: 520 }}>
                    {it.why}：<b>{n(it.n)}</b>{it.list.length > 0 && <div className="muted">{it.list.join('、')}{it.n > it.list.length ? `…（共 ${it.n}）` : ''}</div>}
                  </td></tr>
                ))}
              </Fragment>
            ))}
              <tr style={{ fontWeight: 800, borderTop: '2px solid var(--line)' }}><td>合計</td><td style={r}>{n(s.recon.sumSold)}</td><td style={r}>{n(s.recon.sumExp)}</td><td style={r}>{s.recon.sumExp === s.recon.sumSold ? '一致' : `${s.recon.sumExp > s.recon.sumSold ? '+' : '−'}${n(Math.abs(s.recon.sumExp - s.recon.sumSold))}`}</td></tr>
            </tbody>
          </table></div>
          {(s.recon.sumSold !== s.hallSum.sold || s.recon.sumExp !== s.recon.expTotal) && <p className="small err-text">對帳合計和上面不同（已售 {n(s.hallSum.sold)}、應入場 {n(s.recon.expTotal)}），請把這段截圖給我查。</p>}
          {s.recon.checks.length > 0 && <div className="small" style={{ marginTop: 6 }}><b>全場「總席數 {n(s.hallSum.total)}」≠「已售＋尚可售 {n(s.hallSum.sold + s.hallSum.left)}」的原因：</b><ul style={{ margin: '2px 0 0 18px', padding: 0 }}>{s.recon.checks.map((c) => <li key={c}>{c}</li>)}</ul></div>}
        </details>
      </div>

      

      {admin && (edit
        ? <div className="row" style={{ gap: 8, marginTop: 8 }}><button className="btn pri small" disabled={busy} onClick={save}>儲存總席數</button><button className="btn small" onClick={() => setEdit(false)}>取消</button></div>
        : <button className="btn small" style={{ marginTop: 8 }} onClick={startEdit}>改總席數／不列入的方案</button>)}
      {edit && s.hiddenPlans.length > 0 && <p className="small">不列入的方案：{s.hiddenPlans.map((p) => <button key={p.id} className="btn small" style={{ marginLeft: 6 }} disabled={busy} onClick={() => act({ action: 'sales.hidePlan', id: p.id, hidden: false }, `「${p.name}」恢復列入`)}>{p.name} ↺ 恢復</button>)}</p>}
      {edit && <p className="small muted">方案列旁的「不列入」只是不顯示在這張表，不影響訂單、座位、發票。</p>}
      {edit && <p className="small muted">預設依 TICC 座位圖（4F 748、5F 686）。年代實際開賣的席數不同時再改；清空＝用預設。</p>}

      {s.daily.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="small" style={{ cursor: 'pointer' }}><b>每天售出張數</b>（最近 14 天）</summary>
          <div className="tbl"><table style={{ width: 'auto' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>日期</th><th style={r}>2M</th><th style={r}>年代</th><th style={r}>合計</th></tr></thead>
            <tbody>{s.daily.map((d) => <tr key={d.day}><td>{d.day}</td><td style={r}>{n(d.twoM)}</td><td style={r}>{n(d.era)}</td><td style={{ ...r, fontWeight: 700 }}>{n(d.twoM + d.era)}</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </div>
  );
}

/** 尚可售佔總數的百分比（小字） */
function pct(left: number | null, total: number | null) {
  if (left == null || !total) return null;
  // 放在數字下面一行，表格才不會變寬（手機放得下）
  return <div className="muted" style={{ fontWeight: 400, fontSize: '0.8em', lineHeight: 1.2 }}>{Math.round((left / total) * 100)}%</div>;
}

/** 上傳年代座位圖截圖 → 手機上算 4F／5F 已售 → 確認後存（總席數對得上才收） */
function SeatmapUpload({ s, act, busy }: { s: SalesOverview; act: Act; busy: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [res, setRes] = useState<{ floors: { key: string; total: number; sold: number }[]; thumb: string; statAt: string } | null>(null);
  const [err, setErr] = useState('');
  const [working, setWorking] = useState(false);
  const [sureUndo, setSureUndo] = useState(false);
  const caps = [{ key: '4F', total: s.caps['4F'] ?? 748 }, { key: '5F', total: s.caps['5F'] ?? 686 }];
  const local = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 16); // 台北時間給 datetime-local
  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(''); setRes(null); setWorking(true);
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 2400 / bmp.width);
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0, c.width, c.height);
      const r = countSeatmap(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, caps);
      if (!r.ok) { setErr(r.message); return; }
      const t = document.createElement('canvas');
      const tk = Math.min(1, 480 / c.width);
      t.width = Math.round(c.width * tk); t.height = Math.round(c.height * tk);
      t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
      // 統計時間預設＝截圖檔案的時間（3 天內），不然用現在
      const when = Date.now() - f.lastModified < 3 * 86400_000 && f.lastModified <= Date.now() ? new Date(f.lastModified) : new Date();
      setRes({ floors: r.floors, thumb: t.toDataURL('image/jpeg', 0.6), statAt: local(when) });
    } catch { setErr('讀不到這張圖，請換一張截圖（PNG 或 JPG）。'); } finally { setWorking(false); if (file.current) file.current.value = ''; }
  }
  async function save() {
    if (!res) return;
    const statAt = new Date(`${res.statAt}:00+08:00`).toISOString();
    if (await act({ action: 'sales.seatmap', statAt, floors: res.floors, thumb: res.thumb }, '已更新 4F／5F 銷售數字')) setRes(null);
  }
  const last = s.seatmaps[0];
  const tw2 = (iso: string) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  return (
    <div style={{ marginTop: 10, maxWidth: 520 }}>
      <input ref={file} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => pick(e.target.files?.[0])} />
      <button className="btn small pri" disabled={busy || working} onClick={() => file.current?.click()}>{working ? '計算中…' : '上傳年代座位圖（4F／5F）'}</button>
      <span className="small muted" style={{ marginLeft: 6 }}>綠色＝已售；要含 4F、5F 每一排</span>
      {err && <div className="note err" style={{ marginTop: 6 }}>{err}</div>}
      {res && (
        <div className="note" style={{ marginTop: 6 }}>
          <img src={res.thumb} alt="座位圖縮圖" style={{ maxWidth: '100%', display: 'block', marginBottom: 6 }} />
          {res.floors.map((f) => <div key={f.key}><b>{f.key}</b> 已售 <b>{f.sold.toLocaleString()}</b>／{f.total.toLocaleString()}（尚可售 {(f.total - f.sold).toLocaleString()}）</div>)}
          <label className="f" style={{ marginTop: 6 }}>統計時間<input type="datetime-local" value={res.statAt} onChange={(e) => setRes({ ...res, statAt: e.target.value })} /></label>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <button className="btn pri small" disabled={busy || !res.statAt} onClick={save}>確認，更新銷售數字</button>
            <button className="btn small" onClick={() => setRes(null)}>取消</button>
          </div>
        </div>
      )}
      {last && (
        <details style={{ marginTop: 6 }}>
          <summary className="small" style={{ cursor: 'pointer' }}>座位圖紀錄：最近 {tw2(last.statAt)}（{last.floors.map((f) => `${f.key} ${f.sold}`).join('、')}）</summary>
          {last.thumb && <img src={last.thumb} alt="最近一次座位圖" style={{ maxWidth: '100%', display: 'block', margin: '6px 0' }} />}
          <div className="tbl"><table style={{ width: 'auto' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>統計時間</th>{last.floors.map((f) => <th key={f.key} style={{ textAlign: 'right', paddingLeft: 10 }}>{f.key} 已售</th>)}<th style={{ textAlign: 'left', paddingLeft: 10 }}>上傳</th></tr></thead>
            <tbody>{s.seatmaps.map((m) => <tr key={m.at}><td>{tw2(m.statAt)}</td>{m.floors.map((f) => <td key={f.key} style={{ textAlign: 'right', paddingLeft: 10 }}>{f.sold.toLocaleString()}</td>)}<td className="small muted" style={{ paddingLeft: 10 }}>{m.by}・{tw2(m.at)}</td></tr>)}</tbody>
          </table></div>
          <button className="btn small" style={{ marginTop: 6 }} disabled={busy} onClick={async () => {
            if (!sureUndo) { setSureUndo(true); setTimeout(() => setSureUndo(false), 4000); return; }
            setSureUndo(false); await act({ action: 'sales.seatmapUndo' }, '已刪掉最近一次座位圖');
          }}>{sureUndo ? '再按一次確認刪除' : '刪掉最近一次（上傳錯圖時）'}</button>
        </details>
      )}
    </div>
  );
}

/** 三個金額對帳表（12-29）：入帳（首頁已到帳）／座位（自己收）／發票（正式已開立），一筆一列 */
function MoneyTable({ m }: { m: SalesOverview['detail']['money'] }) {
  const [all, setAll] = useState(false);
  const r = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const };
  const rows = all ? m.rows : m.rows.filter((x) => x.home !== x.seat || x.seat !== x.inv || x.notes.length);
  const download = async () => {
    const X = await import('xlsx');
    const head = ['單號', '買方', '方案', '入帳（首頁已到帳）', '座位（自己收）', '發票（正式已開立）', '說明'];
    const ws = X.utils.aoa_to_sheet([head, ...m.rows.map((x) => [x.no, x.buyer, x.plan, x.home, x.seat, x.inv, x.notes.join('；')]), [], ['合計', '', '', m.total.home, m.total.seat, m.total.inv, '']]);
    ws['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 60 }];
    const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, '三個金額對帳');
    X.writeFile(wb, `三個金額對帳-${new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16).replace(/[-: ]/g, '')}.xlsx`);
  };
  return (
    <details style={{ marginTop: 12 }}>
      <summary style={{ cursor: 'pointer' }}><b>三個金額對帳表</b>　入帳 {n(m.total.home)}・座位 {n(m.total.seat)}・發票 {n(m.total.inv)}　<span className={m.diffN ? 'err-text' : 'muted'}>{m.diffN} 筆不一致</span></summary>
      <p className="small muted" style={{ margin: '4px 0' }}>
        <b>入帳</b>＝首頁「已到帳金額」（2 樓劃位連結、核帳時的實際入帳）；<b>座位</b>＝銷售總表「自己收」（座位表上每席的訂單金額）；<b>發票</b>＝正式已開立的發票金額。一列＝一張認購單（或沒有認購單的訂單），三欄合計就是你看到的三個數字。
      </p>
      <div className="row" style={{ gap: 10, marginBottom: 4 }}>
        <label className="switch small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />全部列出（{m.rows.length} 筆）</label>
        <button className="btn small" onClick={download}>下載 Excel</button>
      </div>
      <div className="tbl" style={{ overflowX: 'auto' }}><table style={{ width: 'auto' }}>
        <thead><tr><th style={{ textAlign: 'left' }}>單號</th><th style={{ textAlign: 'left' }}>買方</th><th style={r}>入帳</th><th style={r}>座位</th><th style={r}>發票</th><th style={{ textAlign: 'left' }}>說明</th></tr></thead>
        <tbody>
          {rows.map((x) => {
            const bad = x.home !== x.seat || x.seat !== x.inv;
            return (
              <tr key={x.key} className="small">
                <td className="mono">{x.no}</td><td>{x.buyer}<div className="muted">{x.plan}</div></td>
                <td style={{ ...r, color: bad && x.home !== x.seat ? 'var(--red)' : undefined }}>{n(x.home)}</td>
                <td style={r}>{n(x.seat)}</td>
                <td style={{ ...r, color: bad && x.inv !== x.seat ? 'var(--red)' : undefined }}>{n(x.inv)}</td>
                <td style={{ whiteSpace: 'normal', maxWidth: 360 }}>{x.notes.join('；')}</td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={6} className="small muted">三個金額每一筆都一致。</td></tr>}
          <tr style={{ fontWeight: 800, borderTop: '2px solid var(--line)' }}><td colSpan={2}>合計（全部 {m.rows.length} 筆）</td><td style={r}>{n(m.total.home)}</td><td style={r}>{n(m.total.seat)}</td><td style={r}>{n(m.total.inv)}</td><td /></tr>
        </tbody>
      </table></div>
    </details>
  );
}
