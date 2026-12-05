'use client';

import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';

type Pos = { id: number; name: string; active: boolean; desk?: boolean; deskOk?: boolean; crewId: number | null; crewName: string; openedAt: string | null; seenAt: string | null; online: boolean; here: number; prac: number; pracAll: number; kinds: string[];
  done: string[]; realScans: { at: string; kind: string; label: string; result: string; reason: string }[] };
type Crew = {
  id: number; name: string; email: string; walkin?: boolean; phone: string; friend: boolean; gateId: number | null; gateName: string;
  mail: { status: string; error: string; at: string } | null; mailStale: boolean; lineAt: string | null; line: string; createdAt: string;
};
type Notice = { id: number; text: string; by: string; at: string; target: string; targetLabel: string; read: number; total: number; unread: string[] };
type Help = { id: number; kind: string; label: string; text: string; status: string; practice: boolean; at: string; gate: string; by: string; phone: string; ticket: { serial?: string; label?: string; holder?: string; prevAt?: string; prevGate?: string; thisQr?: string; prevQr?: string } | null };
type Attempt = { id: number; at: string; gate: string; result: string; reason: string; label: string; prevAt: string | null; prevGate: string };
type State = { asAdmin?: boolean; practiceItems: { id: string; title: string }[]; notices: Notice[]; helps: Help[]; attempts: Attempt[]; floors: string[]; openHelps: number; event: string; showAt: string; liveAt: string; practice: boolean; now: string; lead: { name: string; lineId: string }; joinUrl: string; practiceUrl: string; positions: Pos[]; crew: Crew[] };
type Preview = { send: { id: number; name: string; email: string; gate: string; again: boolean }[]; skipSent: number; skipNoGate: number };
type Res<T> = { ok: true; data: T } | { ok: false; code?: string; message: string };
type Tab = 'join' | 'assign' | 'send' | 'prac' | 'day';

const tw = (iso: string) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const ago = (iso: string | null, now: string) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((new Date(now).getTime() - new Date(iso).getTime()) / 1000));
  return s < 60 ? '剛剛' : s < 3600 ? `${Math.round(s / 60)} 分鐘前` : tw(iso);
};
const lineShare = (text: string) => `https://line.me/R/share?text=${encodeURIComponent(text)}`;
const C = { ok: '#0f6e56', warn: '#854f0b', bad: '#a32d2d', muted: '#6b7488', line: '#e3e7ef', soft: '#f6f3ec', ink: '#1f2a44' };

/** 驗票負責人管理頁（可加入主畫面）：招募、分配、發送、當天 */
export default function CrewLeadApp({ token }: { token: string }) {
  const url = `/api/crew/m/${encodeURIComponent(token)}`;
  const [st, setSt] = useState<State | null>(null);
  const [fatal, setFatal] = useState('');
  const [tab, setTab] = useState<Tab>('join');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [edit, setEdit] = useState<Crew | null>(null);
  const [newPos, setNewPos] = useState('');
  const [editPos, setEditPos] = useState(false);
  const [nText, setNText] = useState('');
  const [nTarget, setNTarget] = useState('all');
  const [showDone, setShowDone] = useState(false);
  const [qr, setQr] = useState<{ gateId: number; gate: string; url: string; img: string; expiresAt: string; replaces: string | null } | null>(null);
  const showQr = async (gateId: number) => {
    const r = await act<{ url: string; gate: string; expiresAt: string; replaces: string | null }>({ action: 'pos.handoff', gateId });
    if (r) setQr({ gateId, ...r, img: await QRCode.toDataURL(r.url, { margin: 1, width: 600 }) });
  };
  const [standalone, setStandalone] = useState(true);
  const [needAuth, setNeedAuth] = useState(false);
  const tkKey = `crew-tk:${token}`;
  const headers = useCallback((): Record<string, string> => {
    try { const tk = localStorage.getItem(tkKey); return tk ? { 'x-crew-token': tk } : {}; } catch { return {}; }
  }, [tkKey]);

  const load = useCallback(async () => {
    try {
      const r: Res<State> = await (await fetch(url, { cache: 'no-store', headers: headers() })).json();
      if (r.ok) { setSt(r.data); setNeedAuth(false); } else if (r.code === 'AUTH') setNeedAuth(true); else setFatal(r.message);
    } catch { /* 網路暫時不通：下次再試 */ }
  }, [url, headers]);
  useEffect(() => { load(); const i = setInterval(load, tab === 'day' ? 10_000 : 20_000); return () => clearInterval(i); }, [load, tab]);
  useEffect(() => {
    try { setStandalone(window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true); } catch { /* 不支援 */ }
    try { const t = localStorage.getItem('crew-tab') as Tab | null; if (t) setTab(t); } catch { /* 不能存 */ }
  }, []);
  const go = (t: Tab) => { setTab(t); setSure(''); try { localStorage.setItem('crew-tab', t); } catch { /* 不能存 */ } };

  async function act<T = unknown>(body: unknown, ok?: string): Promise<T | null> {
    setBusy(true); setMsg(null);
    try {
      const r: Res<T> = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers() }, body: JSON.stringify(body) })).json();
      if (!r.ok) { if (r.code === 'AUTH') setNeedAuth(true); setMsg({ ok: false, text: r.message }); return null; }
      if (ok) setMsg({ ok: true, text: ok });
      await load();
      return r.data;
    } catch { setMsg({ ok: false, text: '網路連線異常，請再試一次。' }); return null; } finally { setBusy(false); setSure(''); }
  }
  const twice = (key: string, fn: () => void) => { if (sure === key) fn(); else setSure(key); };

  if (fatal) return <main className="wrap" style={{ maxWidth: 520, padding: 16 }}><div className="card"><h2>無法開啟</h2><p>{fatal}</p></div></main>;
  if (needAuth) return <Verify url={url} tkKey={tkKey} onDone={() => { setNeedAuth(false); load(); }} />;
  if (qr) return <QrOverlay qr={qr} onAgain={() => showQr(qr.gateId)} onClose={() => { setQr(null); load(); }} />;
  if (!st) return <main className="wrap" style={{ maxWidth: 520, padding: 16 }}><div className="card">載入中…</div></main>;

  const assigned = st.crew.filter((c) => c.gateId);
  const free = st.crew.filter((c) => !c.gateId);
  const staffed = st.positions.filter((p) => p.crewId && p.active);
  const online = staffed.filter((p) => p.online).length;
  const posOf = (c: Crew) => st.positions.find((p) => p.id === c.gateId);
  const mailBadge = (c: Crew) => {
    if (!c.mail) return { t: '未寄信', c: C.muted };
    if (c.mailStale) return { t: '位置或連結改了，要重寄', c: C.warn };
    if (c.mail.status === 'failed') return { t: `寄送失敗：${c.mail.error}`, c: C.bad };
    if (c.mail.status === 'queued') return { t: c.mail.error ? `寄送中（${c.mail.error}）` : '寄送中', c: C.warn };
    if (c.mail.status === 'simulated') return { t: '未設定寄件信箱，信沒有寄出', c: C.bad };
    return { t: `已寄信 ${tw(c.mail.at)}`, c: C.ok };
  };
  const linkBadge = (p?: Pos) => (!p ? null : p.online ? { t: '🟢 在線', c: C.ok } : p.openedAt ? { t: `🟡 已開啟（${ago(p.seenAt, st.now)}）`, c: C.warn } : { t: '⚪ 還沒點開連結', c: C.muted });

  const tabs: [Tab, string][] = [['join', '招募'], ['assign', '分配'], ['send', '發送'], ['prac', '練習'], ['day', '當天']];
  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '0 0 72px', minHeight: '100vh', background: C.soft }}>
      <header style={{ position: 'sticky', top: 0, zIndex: 5, background: C.ink, color: '#fff', padding: '12px 16px 0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <b style={{ fontSize: 17 }}>驗票管理</b>
          <span style={{ fontSize: 12, opacity: 0.85 }}>{st.practice ? `練習中・${tw(st.liveAt)} 起正式` : '正式驗票中'}</span>
        </div>
        <div style={{ fontSize: 12, opacity: 0.8, marginTop: 2 }}>{st.event}{st.lead.name ? `・負責人 ${st.lead.name}` : ''}{st.asAdmin ? '・系統管理員檢視' : ''}</div>
        <nav style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', marginTop: 10 }}>
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => go(k)} style={{ background: 'none', border: 0, color: '#fff', padding: '8px 0 10px', fontSize: 15, borderBottom: tab === k ? '3px solid #f0c060' : '3px solid transparent', opacity: tab === k ? 1 : 0.75 }}>{label}{k === 'day' && st.openHelps > 0 && <span style={{ marginLeft: 4, background: '#e24b4a', color: '#fff', borderRadius: 999, padding: '0 6px', fontSize: 12 }}>{st.openHelps}</span>}</button>
          ))}
        </nav>
      </header>

      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {msg && <div className={`note ${msg.ok ? 'ok' : 'err'}`} onClick={() => setMsg(null)}>{msg.text}</div>}

        {tab === 'join' && <>
          {!standalone && (
            <div className="card" style={{ fontSize: 14 }}>
              <b>加入主畫面，像 APP 一樣使用</b>
              <div className="small muted" style={{ marginTop: 4, lineHeight: 1.7 }}>
                iPhone：Safari 下方「分享」→「加入主畫面」<br />Android：Chrome 右上「⋮」→「加到主畫面」或「安裝應用程式」
              </div>
            </div>
          )}
          <div className="card">
            <h2>志工報名連結</h2>
            <p className="small muted" style={{ marginTop: 0 }}>分享到驗票志工群組。志工填姓名、Email、手機，報名後會看到「加您 LINE 好友」的按鈕。</p>
            <div className="row">
              <a className="btn pri" href={lineShare(`【${st.event}】驗票志工報名，請填姓名、Email、手機：\n${st.joinUrl}`)}>分享到 LINE</a>
              <button className="btn" onClick={() => navigator.clipboard?.writeText(st.joinUrl).then(() => setMsg({ ok: true, text: '已複製報名連結' }), () => undefined)}>複製連結</button>
            </div>
            {!st.lead.lineId && <p className="small" style={{ color: C.warn, marginBottom: 0 }}>還沒設定您的 LINE ID，報名完成頁不會有「加好友」按鈕。請聯絡系統管理員補上。</p>}
          </div>
          <div className="card">
            <h2>已報名 {st.crew.length} 人 <span className="small muted">已分配 {assigned.length}</span></h2>
            {!st.crew.length && <p className="small muted" style={{ margin: 0 }}>還沒有人報名。</p>}
            {st.crew.map((c) => (
              <div key={c.id} style={{ borderTop: `1px solid ${C.line}`, padding: '8px 0', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <b>{c.name}</b>{c.walkin && <span className="pill" style={{ marginLeft: 6 }}>現場報到</span>}{c.gateName && <span className="pill" style={{ marginLeft: 6, color: C.ok }}>{c.gateName}</span>}
                  <div className="small muted" style={{ wordBreak: 'break-all' }}><a href={`tel:${c.phone}`}>{c.phone}</a>{c.email ? `・${c.email}` : ''}</div>
                  {!c.walkin && <div className="small" style={{ color: c.friend ? C.ok : C.muted }}>{c.friend ? '已按加好友' : '還沒按加好友'}</div>}
                </div>
                <button className="btn small" onClick={() => setEdit(c)}>修改</button>
              </div>
            ))}
          </div>
          {edit && <EditCrew c={edit} busy={busy} sure={sure} twice={twice} onClose={() => setEdit(null)}
            onSave={async (v) => { if (await act({ action: 'crew.edit', crewId: edit.id, ...v }, '已更新')) setEdit(null); }}
            onRemove={async () => { if (await act({ action: 'crew.remove', crewId: edit.id }, `已移除 ${edit.name}（若已給過連結，那個位置的連結已換新）`)) setEdit(null); }} />}
        </>}

        {tab === 'assign' && <>
          <div className="card">
            <h2>位置 {st.positions.filter((p) => p.active).length} 個 <button className="btn small" onClick={() => setEditPos(!editPos)}>{editPos ? '完成' : '改名／停用／刪除'}</button></h2>
            {editPos && st.positions.map((p) => <PosEdit key={p.id} p={p} busy={busy} sure={sure} twice={twice}
              onSave={(name) => act({ action: 'pos.edit', gateId: p.id, name }, `已改名為 ${name}`)}
              onActive={(active) => act({ action: 'pos.edit', gateId: p.id, active }, active ? `已啟用 ${p.name}` : `已停用 ${p.name}（連結暫時不能用）`)}
              onDelete={() => act({ action: 'pos.delete', gateId: p.id }, `已刪除 ${p.name}`)} />)}
            {!editPos && st.positions.filter((p) => p.active).map((p) => (
              <div key={p.id} style={{ borderTop: `1px solid ${C.line}`, padding: '8px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <b style={{ minWidth: 72 }}>{p.name}{!p.active && <span className="small" style={{ color: C.bad }}>（停用）</span>}</b>
                <select value={p.crewId ?? ''} disabled={busy} style={{ flex: 1, maxWidth: 220 }} onChange={async (e) => {
                  const v = e.target.value ? Number(e.target.value) : null;
                  const r = await act<{ renewed: boolean }>({ action: 'assign', gateId: p.id, crewId: v });
                  if (r) setMsg({ ok: true, text: r.renewed ? `已改派。${p.name} 的舊連結已失效，請到「發送」把新連結給新的人。` : '已分配，請到「發送」寄出連結' });
                }}>
                  <option value="">（未分配）</option>
                  {[...st.crew.filter((c) => c.gateId === p.id), ...free].map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <button className="btn small" disabled={busy} title="現場新人用相機掃" onClick={() => showQr(p.id)}>QR</button>
                {p.deskOk && <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 2, whiteSpace: 'nowrap' }} title="可看購票人電話、辦沒有 QR 入場">
                  <input type="checkbox" checked={!!p.desk} disabled={busy} onChange={(e) => act({ action: 'pos.edit', gateId: p.id, desk: e.target.checked }, e.target.checked ? `${p.name} 設為處理台` : `${p.name} 取消處理台`)} />處理台</label>}
              </div>
            ))}
            <form className="row" style={{ marginTop: 10 }} onSubmit={async (e) => {
              e.preventDefault();
              const names = newPos.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
              if (names.length && await act({ action: 'pos.add', names }, `已新增 ${names.join('、')}`)) setNewPos('');
            }}>
              <input value={newPos} onChange={(e) => setNewPos(e.target.value)} placeholder="新增位置，例：4F右-A 4F右-B" style={{ flex: 1 }} />
              <button className="btn" disabled={busy || !newPos.trim()}>新增</button>
            </form>
            {!editPos && st.positions.some((p) => !p.active) && <p className="small muted">已停用：{st.positions.filter((p) => !p.active).map((p) => p.name).join('、')}</p>}
            <p className="small muted">「處理台」：只有 2M、3F 的位置可以設。處理台看得到購票人電話，可辦「沒有 QR 入場」（先打電話向購票人確認）。建議每樓開 B 位置與服務台。</p>
            <p className="small muted">「QR」：現場新人用手機<b>相機 App</b> 掃，填姓名手機就拿到這個位置的驗票連結（5 分鐘內、只能用一次）。</p>
            <p className="small muted" style={{ marginBottom: 0 }}>建議一門兩人：A 專門掃 QR，B 處理貴賓券、問題票。換人時，若舊的人已經拿到連結，系統會自動換新連結（舊的立即失效）。</p>
          </div>
          {!!free.length && <div className="card"><h2>還沒分配 {free.length} 人</h2><div className="small">{free.map((c) => c.name).join('、')}</div></div>}
        </>}

        {tab === 'send' && <>
          <div className="card">
            <h2>寄出驗票連結</h2>
            <p className="small muted" style={{ marginTop: 0 }}>只寄給已分配位置、還沒寄過（或位置改過）的人。按下會先列出名單給您核對。</p>
            <button className="btn pri" disabled={busy} style={{ width: '100%', padding: '11px 0', fontSize: 15 }} onClick={async () => setPreview(await act<Preview>({ action: 'mail.preview' }))}>寄出全部…</button>
            {preview && (
              <div style={{ marginTop: 10, border: `1px solid ${C.line}`, borderRadius: 8, padding: 10, background: '#fff' }}>
                {preview.send.length ? <>
                  <b>要寄 {preview.send.length} 封：</b>
                  {preview.send.map((x) => <div key={x.id} className="small" style={{ padding: '3px 0', wordBreak: 'break-all' }}>{x.gate}・{x.name}・{x.email}{x.again ? '（重寄）' : ''}</div>)}
                </> : <b>沒有要寄的信</b>}
                <div className="small muted" style={{ marginTop: 6 }}>已寄過不再寄 {preview.skipSent} 人・還沒分配不寄 {preview.skipNoGate} 人</div>
                <div className="row" style={{ marginTop: 8 }}>
                  {!!preview.send.length && <button className="btn pri" disabled={busy} onClick={async () => { const r = await act<{ sent: number }>({ action: 'mail.send', ids: preview.send.map((x) => x.id) }); if (r) { setMsg({ ok: true, text: `已寄出 ${r.sent} 封` }); setPreview(null); } }}>確定寄出這 {preview.send.length} 封</button>}
                  <button className="btn" onClick={() => setPreview(null)}>取消</button>
                </div>
              </div>
            )}
          </div>
          <div className="card">
            <h2>每個人 <a className="small" href={st.practiceUrl} target="_blank" rel="noreferrer">練習單</a></h2>
            {!assigned.length && <p className="small muted" style={{ margin: 0 }}>先到「分配」把志工排到位置。</p>}
            {assigned.map((c) => {
              const m = mailBadge(c); const p = posOf(c); const lb = linkBadge(p);
              return (
                <div key={c.id} style={{ borderTop: `1px solid ${C.line}`, padding: '9px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span><b>{c.name}</b>・{c.gateName}</span>
                    <span className="row" style={{ flexWrap: 'nowrap' }}>
                      {!c.walkin && <a className="btn small pri" href={lineShare(c.line)} onClick={() => { act({ action: 'line', crewId: c.id }); }}>LINE</a>}
                      {!c.walkin && <button className="btn small" disabled={busy} onClick={() => twice(`m${c.id}`, () => act({ action: 'mail.one', crewId: c.id }, `已重寄給 ${c.name}`))}>{sure === `m${c.id}` ? '確定寄？' : c.mail ? '重寄' : '寄信'}</button>}
                    </span>
                  </div>
                  {c.walkin ? <div className="small" style={{ color: C.ok }}>現場 QR 報到 {tw(c.createdAt)}・<a href={`tel:${c.phone}`}>{c.phone}</a></div> : <>
                    <div className="small" style={{ color: m.c }}>{m.t}</div>
                    <div className="small" style={{ color: c.lineAt ? C.ok : C.muted }}>{c.lineAt ? `已用 LINE 傳 ${tw(c.lineAt)}` : '還沒用 LINE 傳'}{c.friend ? '' : '・對方還沒按加好友'}</div>
                  </>}
                  {lb && <div className="small" style={{ color: lb.c }}>{lb.t}{p && p.pracAll ? `・練習 ${p.prac} 張` : ''}</div>}
                </div>
              );
            })}
            <p className="small muted" style={{ marginBottom: 0 }}>「LINE」會打開 LINE、訊息已寫好，選這位志工再按傳送。請一對一傳，不要傳到群組。</p>
          </div>
        </>}

        {tab === 'prac' && <>
          <div className="card">
            <h2>練習進度 <span className="small muted">每 20 秒更新・{st.practice ? `${tw(st.liveAt)} 前都算練習` : '已是正式驗票'}</span></h2>
            <p className="small muted" style={{ marginTop: 0 }}>志工在家用電腦開<a href={st.practiceUrl} target="_blank" rel="noreferrer">練習單</a>、用手機掃。這裡看得到每個人做完哪幾題、掃過哪些真的票，開會時可以逐一核對。</p>
            {!staffed.length && <p className="small muted" style={{ margin: 0 }}>先到「分配」把志工排到位置。</p>}
            {st.positions.filter((p) => p.active && p.crewId).map((p) => {
              const n = p.done.length; const all = st.practiceItems.length;
              return (
                <div key={p.id} style={{ borderTop: `1px solid ${C.line}`, padding: '10px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <b>{p.crewName}・{p.name}</b>
                    <span style={{ fontWeight: 700, color: n >= all ? C.ok : n ? C.warn : C.muted }}>{n >= all ? `✓ 練完 ${all} 題` : `練習 ${n}/${all} 題`}</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {st.practiceItems.map((it) => {
                      const ok = p.done.includes(it.id);
                      return <span key={it.id} title={it.title} style={{ fontSize: 12, padding: '2px 7px', borderRadius: 6, border: `1px solid ${ok ? C.ok : C.line}`, background: ok ? '#e3f3ec' : '#fff', color: ok ? C.ok : C.muted }}>{it.id}</span>;
                    })}
                  </div>
                  <div className="small" style={{ marginTop: 6 }}>
                    <b>真的票</b>{!p.realScans.length && <span className="muted">　還沒掃過</span>}
                    {p.realScans.map((r, i) => (
                      <div key={i} style={{ color: r.result === 'ok' ? C.ink : r.result === 'used' ? C.warn : C.bad }}>
                        {tw(r.at)}　{r.result === 'ok' ? '✓' : r.result === 'used' ? '已入場過' : '無效'}　{r.label || r.kind}{r.result === 'invalid' && r.reason ? `（${r.reason}）` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            <p className="small muted" style={{ marginBottom: 0 }}>志工按「重新練習」會清掉自己的紀錄，這裡也會跟著歸零。</p>
          </div>
        </>}

        {tab === 'day' && <>
          <div className="card" style={{ borderColor: st.openHelps ? '#a32d2d' : undefined }}>
            <h2>求助 {st.openHelps > 0 ? <span style={{ color: C.bad }}>{st.openHelps} 筆待處理</span> : <span className="small muted">目前沒有</span>}
              <button className="btn small" onClick={() => setShowDone(!showDone)}>{showDone ? '隱藏已處理' : '看已處理'}</button></h2>
            {st.helps.filter((h) => showDone || h.status !== 'done').map((h) => (
              <div key={h.id} style={{ borderTop: `1px solid ${C.line}`, padding: '8px 0', opacity: h.status === 'done' ? 0.6 : 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <b style={{ color: h.status === 'open' ? C.bad : h.status === 'doing' ? C.warn : C.ok }}>{h.label}{h.practice ? '（練習）' : ''}</b>
                  <span className="small muted">{tw(h.at)}</span>
                </div>
                <div className="small">{h.gate}・{h.by || '（未分配）'}{h.phone && <>　<a href={`tel:${h.phone}`}>打電話</a></>}</div>
                {h.text && <div className="small">「{h.text}」</div>}
                {h.ticket && <div className="small" style={{ background: '#fbe9e7', borderRadius: 6, padding: '4px 8px', marginTop: 4 }}>
                  {h.ticket.label}{h.ticket.holder ? `・${h.ticket.holder}` : ''}{h.ticket.prevAt ? `｜第一次入場 ${tw(h.ticket.prevAt)} ${h.ticket.prevGate ?? ''}` : ''}
                  {(h.ticket.thisQr || h.ticket.prevQr) && <><br />這次：{h.ticket.thisQr || '看不出'}｜第一次：{h.ticket.prevQr || '看不出'}</>}
                </div>}
                <div className="row" style={{ marginTop: 6 }}>
                  {h.status !== 'doing' && h.status !== 'done' && <button className="btn small" disabled={busy} onClick={() => act({ action: 'help.status', id: h.id, status: 'doing' })}>處理中</button>}
                  {h.status !== 'done' && <button className="btn small pri" disabled={busy} onClick={() => act({ action: 'help.status', id: h.id, status: 'done' })}>已處理</button>}
                  {h.status === 'done' && <button className="btn small" disabled={busy} onClick={() => act({ action: 'help.status', id: h.id, status: 'open' })}>改回待處理</button>}
                </div>
              </div>
            ))}
          </div>
          <div className="card">
            <h2>發公告 <span className="small muted">出現在志工驗票頁上方</span></h2>
            <textarea value={nText} onChange={(e) => setNText(e.target.value)} rows={2} maxLength={300} placeholder="例：3F 餘位：18 排 1–4 號；19:20 起請到座位區協助帶位" style={{ width: '100%' }} />
            <div className="row" style={{ marginTop: 6 }}>
              <select value={nTarget} onChange={(e) => setNTarget(e.target.value)}>
                <option value="all">全部</option>
                {st.floors.map((f) => <option key={f} value={`floor:${f}`}>{f} 全部</option>)}
                {st.positions.filter((p) => p.active && p.crewId).map((p) => <option key={p.id} value={`gate:${p.id}`}>{p.name}・{p.crewName}</option>)}
              </select>
              <button className="btn pri" disabled={busy || !nText.trim()} onClick={async () => { if (await act({ action: 'notice.post', text: nText, target: nTarget }, '已發佈公告')) setNText(''); }}>發佈</button>
            </div>
            {st.notices.map((n) => (
              <div key={n.id} style={{ borderTop: `1px solid ${C.line}`, padding: '8px 0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span className="small muted">{tw(n.at)}・給 {n.targetLabel}</span>
                  <b className="small" style={{ color: n.total && n.read >= n.total ? C.ok : C.warn }}>已讀 {n.read}/{n.total}</b>
                </div>
                <div>{n.text}</div>
                {!!n.unread.length && <div className="small muted">未讀：{n.unread.join('、')}</div>}
                <button className="btn small" style={{ marginTop: 4 }} disabled={busy} onClick={() => twice(`nd${n.id}`, () => act({ action: 'notice.delete', id: n.id }, '已刪除公告'))}>{sure === `nd${n.id}` ? '確定刪除？' : '刪除'}</button>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
            <div className="card" style={{ textAlign: 'center' }}><div className="small muted">在線</div><div style={{ fontSize: 26, fontWeight: 700 }}>{online} / {staffed.length}</div></div>
            <div className="card" style={{ textAlign: 'center' }}><div className="small muted">{st.practice ? '練習張數' : '已入場'}</div><div style={{ fontSize: 26, fontWeight: 700 }}>{st.positions.reduce((a, p) => a + (st.practice ? p.prac : p.here), 0)}</div></div>
          </div>
          <div className="card">
            <h2>各位置 <span className="small muted">每 10 秒更新</span></h2>
            {st.positions.filter((p) => p.active).map((p) => {
              const c = st.crew.find((x) => x.id === p.crewId);
              const dot = !p.crewId ? '⚪' : p.online ? '🟢' : p.openedAt ? '🔴' : '⚪';
              return (
                <div key={p.id} style={{ borderTop: `1px solid ${C.line}`, padding: '8px 0', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <b>{dot} {p.name}</b> {c ? c.name : <span className="muted">未分配</span>}
                    <div className="small muted">
                      {p.online ? '在線' : p.seenAt ? `離線（最後 ${ago(p.seenAt, st.now)}）` : '還沒點開連結'}
                      {st.practice ? `・練習 ${p.prac} 張` : `・已掃 ${p.here} 張`}
                      {st.practice && p.kinds.length ? `（${p.kinds.join('、')}）` : ''}
                    </div>
                    {c && <a className="small" href={`tel:${c.phone}`}>打電話 {c.phone}</a>}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <button className="btn small pri" disabled={busy} onClick={() => showQr(p.id)}>顯示 QR</button>
                  <button className="btn small" disabled={busy} onClick={() => twice(`r${p.id}`, () => act({ action: 'pos.renew', gateId: p.id }, `已換新 ${p.name} 的連結，舊的立即失效。請到「發送」重寄、用 LINE 傳，或按「顯示 QR」讓他重新報到。`))}>{sure === `r${p.id}` ? '確定換新？' : '換新連結'}</button>
                  </div>
                </div>
              );
            })}
            <p className="small muted" style={{ marginBottom: 0 }}>手機遺失、連結外流時按「換新連結」。🔴＝打開過但現在離線（可能沒電、沒網路或關掉頁面），請打電話確認。</p>
          </div>
          <div className="card">
            <h2>紅色紀錄 <span className="small muted">正式驗票時每次「已入場過」「無效」</span></h2>
            {!st.attempts.length && <p className="small muted" style={{ margin: 0 }}>{st.practice ? '正式驗票開始後才會記錄（練習的在「練習」分頁）。' : '目前沒有。'}</p>}
            {st.attempts.map((a) => (
              <div key={a.id} className="small" style={{ borderTop: `1px solid ${C.line}`, padding: '6px 0', color: a.result === 'used' ? C.warn : C.bad }}>
                {tw(a.at)}　{a.gate}　{a.result === 'used' ? '已入場過' : a.result === 'noqr' ? '沒有 QR 入場' : '無效'}　{a.label}
                {a.result === 'used' && a.prevAt ? `｜第一次 ${tw(a.prevAt)} ${a.prevGate}` : ''}{a.reason ? `（${a.reason}）` : ''}
              </div>
            ))}
          </div>
        </>}
      </div>
    </main>
  );
}

function PosEdit({ p, busy, sure, twice, onSave, onActive, onDelete }: {
  p: Pos; busy: boolean; sure: string; twice: (k: string, fn: () => void) => void; onSave: (name: string) => void; onActive: (v: boolean) => void; onDelete: () => void;
}) {
  const [name, setName] = useState(p.name);
  return (
    <div style={{ borderTop: '1px solid #e3e7ef', padding: '8px 0', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
      <input value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1, minWidth: 110 }} />
      <button className="btn small" disabled={busy || !name.trim() || name.trim() === p.name} onClick={() => onSave(name.trim())}>改名</button>
      <button className="btn small" disabled={busy} onClick={() => onActive(!p.active)}>{p.active ? '停用' : '啟用'}</button>
      <button className="btn small danger" disabled={busy} onClick={() => twice(`pd${p.id}`, onDelete)}>{sure === `pd${p.id}` ? '確定刪除？' : '刪除'}</button>
      {p.crewName && <span className="small muted" style={{ width: '100%' }}>目前：{p.crewName}（刪除或停用後他的連結不能用）</span>}
    </div>
  );
}

function EditCrew({ c, busy, sure, twice, onClose, onSave, onRemove }: {
  c: Crew; busy: boolean; sure: string; twice: (k: string, fn: () => void) => void; onClose: () => void;
  onSave: (v: { name: string; email: string; phone: string }) => void; onRemove: () => void;
}) {
  const [v, setV] = useState({ name: c.name, email: c.email, phone: c.phone });
  return (
    <div className="card">
      <h2>修改 {c.name} <button className="btn small" onClick={onClose}>關閉</button></h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label>姓名<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} style={{ width: '100%' }} /></label>
        <label>Email<input value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} style={{ width: '100%' }} /></label>
        <label>手機<input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} style={{ width: '100%' }} /></label>
        <div className="row">
          <button className="btn pri" disabled={busy} onClick={() => onSave(v)}>儲存</button>
          <button className="btn danger" disabled={busy} onClick={() => twice(`rm${c.id}`, onRemove)}>{sure === `rm${c.id}` ? '確定移除？再按一次' : '移除這位志工'}</button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>改了 Email 要重新寄信。</p>
      </div>
    </div>
  );
}

/** 第一次打開：輸入負責人 Email → 收 6 位數驗證碼 → 這支手機記到演出當天 */
function Verify({ url, tkKey, onDone }: { url: string; tkKey: string; onDone: () => void }) {
  const [g, setG] = useState<{ event: string; leadName: string; email: string; ready: boolean } | null>(null);
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState('');
  const [otp, setOtp] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch(`${url}?gate=1`, { cache: 'no-store' }).then((r) => r.json()).then((r: Res<{ event: string; leadName: string; email: string; ready: boolean }>) => (r.ok ? setG(r.data) : setErr(r.message))).catch(() => setErr('網路連線異常')); }, [url]);
  const post = async <T,>(body: unknown): Promise<Res<T>> => {
    try { return await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json(); } catch { return { ok: false, message: '網路連線異常，請再試一次。' }; }
  };
  return (
    <main className="wrap" style={{ maxWidth: 480, padding: 16 }}>
      <div className="card">
        <h2>驗票管理・驗證</h2>
        {g && <p className="small muted" style={{ marginTop: 0 }}>{g.event}{g.leadName ? `・負責人 ${g.leadName}` : ''}<br />只有主辦方登記的負責人 Email（{g.email || '尚未設定'}）可以使用。驗證過的手機可以用到演出當天。</p>}
        {!sent ? (
          <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); const r = await post<{ sentTo: string }>({ action: 'otp', email }); setBusy(false); if (r.ok) setSent(r.data.sentTo); else setErr(r.message); }} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label>負責人 Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" autoComplete="email" required style={{ width: '100%' }} /></label>
            <button className="btn pri" disabled={busy || !g?.ready} style={{ padding: '11px 0' }}>{busy ? '寄送中…' : '寄驗證碼'}</button>
          </form>
        ) : (
          <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); const r = await post<{ token: string }>({ action: 'verify', otp }); setBusy(false); if (r.ok) { try { localStorage.setItem(tkKey, r.data.token); } catch { /* 記不住就每次驗證 */ } onDone(); } else setErr(r.message); }} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p style={{ margin: 0 }}>驗證碼已寄到 {sent}（10 分鐘內有效，也看一下垃圾郵件匣）。</p>
            <label>6 位數驗證碼<input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required style={{ width: '100%', fontSize: 20, letterSpacing: 4 }} /></label>
            <button className="btn pri" disabled={busy || otp.length !== 6} style={{ padding: '11px 0' }}>{busy ? '驗證中…' : '確認'}</button>
            <button type="button" className="btn small" onClick={() => { setSent(''); setOtp(''); }}>重新寄送</button>
          </form>
        )}
        {err && <div className="note err" style={{ marginTop: 10 }}>{err}</div>}
      </div>
    </main>
  );
}

/** 一次性交接 QR（全螢幕）：新人用相機 App 掃；5 分鐘倒數 */
function QrOverlay({ qr, onAgain, onClose }: { qr: { gate: string; img: string; expiresAt: string; replaces: string | null }; onAgain: () => void; onClose: () => void }) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, Math.round((new Date(qr.expiresAt).getTime() - Date.now()) / 1000)));
    tick(); const i = setInterval(tick, 1000); return () => clearInterval(i);
  }, [qr.expiresAt]);
  return (
    <main style={{ minHeight: '100vh', background: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '20px 16px', gap: 10, textAlign: 'center' }}>
      <div style={{ fontSize: 15, color: '#6b7488' }}>驗票報到</div>
      <div style={{ fontSize: 30, fontWeight: 700, color: '#1f2a44' }}>{qr.gate}</div>
      <img src={qr.img} alt={`${qr.gate} 驗票報到 QR`} style={{ width: 'min(86vw, 360px)', height: 'auto', opacity: left ? 1 : 0.15 }} />
      {left ? <div style={{ fontSize: 16 }}>請新人用手機<b>相機 App</b> 掃（不要用 LINE 掃）<br /><span style={{ color: '#854f0b' }}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} 內有效・只能用一次</span></div>
        : <div style={{ fontSize: 16, color: '#a32d2d' }}>已過期，請按「重新產生」</div>}
      {qr.replaces && <div className="small" style={{ color: '#a32d2d' }}>這個位置目前是 {qr.replaces}。新人報到後會換成新人，{qr.replaces} 的連結會失效。</div>}
      <div className="row" style={{ justifyContent: 'center' }}>
        <button className="btn" onClick={onAgain}>重新產生</button>
        <button className="btn pri" onClick={onClose}>完成</button>
      </div>
    </main>
  );
}
