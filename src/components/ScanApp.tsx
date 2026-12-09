'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Cnt = { total: number; entered: number; here: number; era: number; practice?: boolean; liveAt?: string; prac?: number };
type Notice = { id: number; text: string; by: string; at: string; read: boolean };
type MyHelp = { id: number; kind: string; label: string; text: string; status: string; at: string };
type Info = Cnt & { gate: string; desk?: boolean; floor?: string; event: string; showAt: string; safeMode?: boolean; notices?: Notice[]; helps?: MyHelp[] };
const HELP_OPTS: [string, string][] = [['dispute', '有糾紛／已入場過'], ['support', '需要支援'], ['wristband', '手環不夠'], ['battery', '手機快沒電'], ['other', '其他']];
type Ok = { result: 'ok'; serial: string; label: string; code: string; zoneName: string; side: string; holderName: string; holderId4: string; orderNo: string; manual: boolean; isEra?: true; eraPaper?: true; giftPaper?: true };
type Used = { result: 'used'; serial: string; label: string; holderName: string; at: string; gate: string; isEra?: true };
type Bad = { result: 'invalid'; reason: string };
type Res = (Ok | Used | Bad) & Cnt & { pItem?: string; pNote?: string; qrNote?: string; prevQrNote?: string };
type Found = { serial: string; label: string; holderName: string; holderId4: string; entered: string | null; paper?: number; note?: string; buyer?: string; buyerPhone?: string; noQr?: true; deskOnly?: true };
const when = (iso: string) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });

async function call<T>(url: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const r = await fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json();
  } catch { return { ok: false, message: '網路連線異常，請確認手機網路。' }; }
}

/** 提示音：成功高音一聲、失敗低音兩聲 */
function beep(ok: boolean) {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    const tone = (f: number, start: number, len: number) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + start); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + len);
      o.start(ctx.currentTime + start); o.stop(ctx.currentTime + start + len);
    };
    if (ok) tone(1320, 0, 0.18); else { tone(220, 0, 0.22); tone(220, 0.3, 0.22); }
    navigator.vibrate?.(ok ? 80 : [200, 100, 200]);
  } catch { /* 無聲 */ }
}

/** 手機驗票頁：鏡頭連續掃描，結果以全螢幕綠／紅顯示 */
type EmptyData = { at: string | null; placed: Record<string, { by: string; at: string }>; floors: { floor: string; n: number; areas: { name: string; n: number; rows: { row: number; seats: string[] }[] }[] }[] };

export default function ScanApp({ token }: { token: string }) {
  const url = `/api/scan/${encodeURIComponent(token)}`;
  const [info, setInfo] = useState<Info | null>(null);
  const [fatal, setFatal] = useState('');
  const [res, setRes] = useState<Res | null>(null);
  const [cam, setCam] = useState<'off' | 'starting' | 'on' | 'error'>('off');
  const [camErr, setCamErr] = useState('');
  const [serial, setSerial] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [eraSeat, setEraSeat] = useState('');
  const [nq, setNq] = useState<{ serial: string; name: string; phone: string; ok: boolean } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const busy = useRef(false);
  const last = useRef({ text: '', at: 0 });
  const hold = useRef(0); // 顯示結果期間暫停掃描
  const [resetSure, setResetSure] = useState(false);
  const [notice, setNotice] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpText, setHelpText] = useState('');
  const [helpMsg, setHelpMsg] = useState('');
  const [sentDispute, setSentDispute] = useState('');
  const [empty, setEmpty] = useState<EmptyData | null>(null);
  const [emptyFl, setEmptyFl] = useState('');
  const [placing, setPlacing] = useState('');
  const loadEmpty = useCallback(async () => {
    const r = await call<EmptyData>(`${url}?empty=1`);
    if (r.ok) setEmpty(r.data);
    return r;
  }, [url]);
  const place = async (id: string, on: boolean, by?: string) => {
    if (!on && !window.confirm(`釋放 ${id.replace(/^(\dF)-(\d+)-(\d+)$/, '$1 $2 排 $3 號')}？${by ? `（${by} 安置的）` : ''}`)) return;
    setPlacing(id);
    const r = await call<{ already?: boolean; by?: string }>(url, { place: { id, on } });
    setPlacing('');
    if (r.ok && r.data.already) window.alert(`這一席剛剛已被「${r.data.by}」安置了，請換一席。`);
    await loadEmpty();
  };
  useEffect(() => { if (!empty) return; const i = setInterval(loadEmpty, 10000); return () => clearInterval(i); }, [empty !== null, loadEmpty]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenNotice = useRef<Set<number> | null>(null);
  const post = (body: unknown) => call<unknown>(url, body);

  const load = useCallback(async () => {
    const r = await call<Info>(url);
    if (!r.ok) { setFatal(r.message); return; }
    setInfo(r.data);
    // 新公告：嗶一聲（第一次載入不響）
    const ids = (r.data.notices ?? []).filter((n) => !n.read).map((n) => n.id);
    if (seenNotice.current && ids.some((x) => !seenNotice.current!.has(x))) { beep(true); try { navigator.vibrate?.([200, 100, 200]); } catch { /* 不支援 */ } }
    seenNotice.current = new Set([...(seenNotice.current ?? []), ...ids]);
  }, [url]);
  const sendHelp = async (kind: string, text: string, ticket?: Record<string, string>) => {
    const r = await post({ help: { kind, text, ticket } });
    if (r.ok) { setHelpMsg('已送給負責人，請稍等。'); setHelpOpen(false); setHelpText(''); load(); } else setHelpMsg(r.message);
    return r.ok;
  };
  useEffect(() => { load(); const i = setInterval(load, 20_000); return () => clearInterval(i); }, [load]);

  const submit = useCallback(async (body: { qr?: string; serial?: string; paper?: number; eraSeat?: string; noQr?: { name: string; phone: string; reason: string } }) => {
    if (busy.current) return;
    const bad = (reason: string) => { setRes({ result: 'invalid', reason, total: info?.total ?? 0, entered: info?.entered ?? 0, here: info?.here ?? 0, era: info?.era ?? 0, practice: info?.practice }); beep(false); hold.current = Date.now() + 3500; };
    busy.current = true;
    const r = await call<Res>(url, body);
    busy.current = false;
    if (!r.ok) { bad(r.message); return; }
    setRes(r.data);
    setInfo((p) => (p ? { ...p, total: r.data.total, entered: r.data.entered, here: r.data.here, era: r.data.era, practice: r.data.practice, liveAt: r.data.liveAt, prac: r.data.prac } : p));
    beep(r.data.result === 'ok');
    hold.current = Date.now() + (r.data.result === 'ok' ? 1800 : 3500);
  }, [url, info]);

  async function startCam() {
    setCam('starting'); setCamErr('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      stream.current = s;
      if (video.current) { video.current.srcObject = s; await video.current.play(); }
      setCam('on');
    } catch (e) {
      setCam('error');
      const n = (e as Error).name;
      setCamErr(n === 'NotAllowedError' ? '沒有相機權限：請在瀏覽器設定允許此網站使用相機，再重新整理。' : n === 'NotFoundError' ? '找不到相機。' : '無法開啟相機，可改用下方手動輸入序號。');
    }
  }
  useEffect(() => () => stream.current?.getTracks().forEach((x) => x.stop()), []);

  // 掃描迴圈：優先用瀏覽器內建 BarcodeDetector，沒有就用 jsQR
  useEffect(() => {
    if (cam !== 'on') return;
    let alive = true;
    let detector: { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } | null = null;
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => typeof detector }).BarcodeDetector;
    if (BD) { try { detector = new BD({ formats: ['qr_code'] }); } catch { detector = null; } }
    let jsQR: ((d: Uint8ClampedArray, w: number, h: number) => { data: string } | null) | null = null;
    import('jsqr').then((m) => { jsQR = m.default as unknown as typeof jsQR; });
    const tick = async () => {
      if (!alive) return;
      const v = video.current;
      if (v && v.readyState >= 2 && Date.now() > hold.current && !busy.current) {
        let text = '';
        try {
          if (detector) text = (await detector.detect(v))[0]?.rawValue ?? '';
          else if (jsQR) {
            const w = 640; const h = Math.round((v.videoHeight / v.videoWidth) * w) || 360;
            const c = canvas.current ?? (canvas.current = document.createElement('canvas'));
            c.width = w; c.height = h;
            const g = c.getContext('2d', { willReadFrequently: true })!;
            g.drawImage(v, 0, 0, w, h);
            text = jsQR(g.getImageData(0, 0, w, h).data, w, h)?.data ?? '';
          }
        } catch { text = ''; }
        if (text && !(text === last.current.text && Date.now() - last.current.at < 4000)) {
          last.current = { text, at: Date.now() };
          await submit({ qr: text });
        }
      }
      setTimeout(tick, 120);
    };
    tick();
    return () => { alive = false; };
  }, [cam, submit]);

  if (fatal) return <main className="scan"><div className="scan-card bad"><div className="scan-big">無法使用</div><div>{fatal}</div></div></main>;
  if (!info) return <main className="scan"><div className="scan-card">載入中…</div></main>;

  const kind = res ? res.result : null;
  return (
    <main className="scan">
      {info.safeMode && <div style={{ background: '#b42318', color: '#fff', padding: '6px 16px', fontSize: 14 }}>⚠ 測試機：這裡的入場紀錄不算正式</div>}
      {info.practice && <div style={{ background: '#fdd835', color: '#3d2c00', padding: '6px 16px', fontSize: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span>練習中，不算入場・{info.liveAt ? when(info.liveAt) : ''} 起正式驗票</span>
        <button style={{ background: 'none', border: '1px solid #3d2c00', borderRadius: 6, padding: '2px 8px', color: '#3d2c00', fontSize: 13 }} onClick={async () => {
          if (!resetSure) { setResetSure(true); setTimeout(() => setResetSure(false), 4000); return; }
          setResetSure(false);
          const r = await post({ resetPractice: true });
          if (r.ok) { setRes(null); last.current = { text: '', at: 0 }; setInfo((p) => (p ? { ...p, prac: 0 } : p)); setNotice(`已清除這支手機的練習紀錄（${(r.data as { count: number }).count} 筆），可以從頭練習。`); }
        }}>{resetSure ? '確定清除？' : '重新練習'}</button>
      </div>}
      {notice && <div style={{ background: '#e3f3ec', color: '#0f6e56', padding: '6px 16px', fontSize: 14 }} onClick={() => setNotice('')}>{notice}</div>}
      <header className="scan-head">
        <div><b>驗票・{info.gate}</b><div className="scan-sub">{info.event}</div></div>
        {info.practice
          ? <div className="scan-count"><b>{info.prac ?? 0}</b><div className="scan-sub">這支手機練習張數</div></div>
          : <div className="scan-count"><b>{info.entered}</b> / {info.total}<div className="scan-sub">本門 {info.here}・年代 {info.era}</div></div>}
      </header>

      {(info.notices ?? []).filter((n) => !n.read).slice(0, 3).map((n) => (
        <div key={n.id} style={{ background: '#fff4c2', color: '#3d2c00', borderBottom: '2px solid #b58b00', padding: '8px 16px', display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <span style={{ flex: 1, fontSize: 16, lineHeight: 1.5 }}><b>公告</b>　{n.text}<span style={{ display: 'block', fontSize: 12, opacity: 0.75 }}>{n.by ? `${n.by}・` : ''}{hhmm(n.at)}</span></span>
          <button style={{ background: '#3d2c00', color: '#fff4c2', border: 0, borderRadius: 6, padding: '6px 10px', fontSize: 14, flex: 'none' }}
            onClick={async () => { await post({ noticeRead: n.id }); load(); }}>知道了</button>
        </div>
      ))}
      <div className="scan-cam">
        <video ref={video} playsInline muted aria-label="相機畫面" style={{ display: cam === 'on' ? 'block' : 'none' }} />
        {cam === 'on' && <div className="scan-frame" aria-hidden="true" />}
        {cam !== 'on' && (
          <div className="scan-start">
            <button className="scan-btn" onClick={startCam} disabled={cam === 'starting'}>{cam === 'starting' ? '開啟相機中…' : '開始掃描'}</button>
            {camErr && <p className="scan-err">{camErr}</p>}
          </div>
        )}
        {res && (
          <div className={`scan-result ${kind === 'ok' ? 'good' : 'bad'}`} role="status" onClick={() => { setRes(null); hold.current = 0; }}>
            {res.practice && <div className="scan-sub" style={{ background: '#fdd835', color: '#3d2c00', borderRadius: 6, padding: '2px 8px', marginBottom: 6 }}>{res.pItem ? `練習 ${res.pItem}` : '練習（真的票），不算入場'}</div>}
            {res.pNote && <div style={{ background: '#ffffff', color: '#1f2a44', borderRadius: 8, padding: '8px 10px', margin: '8px 0', fontSize: 16, fontWeight: 700 }}>{res.pNote}</div>}
            {res.result === 'ok' && res.isEra && <>
              <div className="scan-big">✓ {res.eraPaper ? '年代紙本票' : '年代票'}</div>
              <div className="scan-holder">{res.eraPaper ? '請看票上印的座位' : '請看對方手機上的座位'}</div>
              {res.eraPaper && <div className="scan-sub">票上若寫「貴賓券」，下次請改用搜尋排號（揪團贈席）</div>}
              {res.qrNote && <div className="scan-sub" style={{ opacity: 0.85 }}>{res.qrNote}</div>}
            </>}
            {res.result === 'used' && res.isEra && <>
              <div className="scan-big">✗ 已入場過</div>
              <div className="scan-seat">年代票</div>
              <div className="scan-holder">已於 <b>{hhmm(res.at)}</b> 從 <b>{res.gate}</b> 入場</div>
              {(res.qrNote || res.prevQrNote) && <div style={{ background: '#ffffff', color: '#1f2a44', borderRadius: 8, padding: '6px 10px', margin: '6px 0', fontSize: 15 }}>
                這次：<b>{res.qrNote || '看不出'}</b><br />第一次入場：<b>{res.prevQrNote || '看不出'}</b>
              </div>}
              <div className="scan-sub">即時畫面通常才是真正的票主。請看對方手機上的座位，按「送協調」交給負責人。</div>
            </>}
            {res.result === 'ok' && res.giftPaper && <>
              <div className="scan-big">✓ 紙本贈席</div>
              <div className="scan-seat">{res.label}</div>
              <div className="scan-holder">{res.holderName}</div>
              <div className="scan-sub">{res.orderNo ? `${res.orderNo}・` : ''}請核對貴賓券上的座位</div>
            </>}
            {res.result === 'ok' && !res.isEra && !res.giftPaper && <>
              <div className="scan-big">✓ 可入場</div>
              <div className="scan-seat">{res.label}</div>
              <div>{[res.zoneName, res.code, res.side].filter(Boolean).join('・')}</div>
              <div className="scan-holder">持票人 <b>{res.holderName}</b>{res.holderId4 && <>　證 <b>{res.holderId4}</b></>}</div>
              <div className="scan-sub">請核對持票人姓名{res.manual ? '・手動入場' : ''}</div>
            </>}
            {res.result === 'used' && !res.isEra && <>
              <div className="scan-big">✗ 已入場過</div>
              <div className="scan-seat">{res.label}</div>
              <div>持票人 {res.holderName}</div>
              <div className="scan-holder">已於 <b>{hhmm(res.at)}</b> 從 <b>{res.gate}</b> 入場</div>
            </>}
            {res.result === 'used' && (
              sentDispute === `${res.serial}|${res.at}` ? <div className="scan-sub" style={{ marginTop: 8, fontWeight: 700 }}>已送協調，請對方到旁邊稍等</div>
                : <button className="scan-btn small" style={{ marginTop: 10, background: '#fff', color: '#b3261e' }} onClick={async (e) => {
                  e.stopPropagation();
                  const ok = await sendHelp('dispute', '', { serial: res.serial, label: res.label, holder: res.holderName, prevAt: res.at, prevGate: res.gate, ...(res.qrNote ? { thisQr: res.qrNote } : {}), ...(res.prevQrNote ? { prevQr: res.prevQrNote } : {}) });
                  if (ok) setSentDispute(`${res.serial}|${res.at}`);
                }}>送協調（通知負責人）</button>
            )}
            {res.result === 'invalid' && <>
              <div className="scan-big">✗ 無效</div>
              <div className="scan-holder">{res.reason}</div>
            </>}
            <div className="scan-sub" style={{ marginTop: 10 }}>點一下繼續</div>
          </div>
        )}
      </div>

      <section className="scan-tools">
        <form onSubmit={async (e) => {
          e.preventDefault();
          const r = await call<{ results: Found[] }>(`${url}?q=${encodeURIComponent(q.trim())}`);
          setFound(r.ok ? r.data.results : []);
        }} className="scan-row">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜尋姓名、手機；貴賓券打排號，例 18-3" aria-label="搜尋票券" />
          <button className="scan-btn small ghost" disabled={q.trim().length < 2}>搜尋</button>
        </form>
        {found && (
          <div className="scan-found">
            {found.length ? found.map((f, i) => (
              <div key={`${f.serial}|${f.label}|${i}`} className="scan-item" style={{ flexWrap: 'wrap' }}>
                <span><b>{f.label}</b>　{f.holderName}{f.holderId4 ? `（${f.holderId4}）` : ''}<br />
                  <span className="scan-sub">{f.note ?? (f.deskOnly ? (['2M', '2F', '3F'].includes(info.floor ?? '') ? '沒帶 QR：請交給本樓處理台' : '沒帶 QR：我們的票請到 2 樓或 3 樓處理台') : f.serial)}</span>
                  {f.noQr && f.buyer && <><br /><span className="scan-sub">{f.buyer}{f.buyerPhone && <>　<a href={`tel:${f.buyerPhone}`}>打電話 {f.buyerPhone}</a></>}</span></>}
                </span>
                {f.entered ? <span className="scan-sub">已入場 {hhmm(f.entered)}</span>
                  : f.paper !== undefined ? <button className="scan-btn small" onClick={async () => { await submit({ paper: f.paper }); setFound(null); setQ(''); }}>紙本入場</button>
                  : f.deskOnly ? null
                  : f.noQr ? <button className="scan-btn small" onClick={() => setNq({ serial: f.serial, name: '', phone: '', ok: false })}>沒 QR 入場</button>
                  : <button className="scan-btn small" onClick={async () => { await submit({ serial: f.serial }); setFound(null); setQ(''); }}>入場</button>}
                {nq && nq.serial === f.serial && (
                  <div style={{ width: '100%', marginTop: 8, background: '#fff8e1', borderRadius: 8, padding: 10 }}>
                    <div style={{ fontSize: 14, marginBottom: 6 }}>① 先打電話給{f.buyer?.replace(/^(購票人|群主) /, '') || '購票人'}，確認這位是他的群友、可以用這一席。</div>
                    <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}><input type="checkbox" checked={nq.ok} onChange={(e) => setNq({ ...nq, ok: e.target.checked })} />購票人已在電話中確認</label>
                    <div className="scan-row" style={{ marginTop: 6 }}>
                      <input value={nq.name} onChange={(e) => setNq({ ...nq, name: e.target.value })} placeholder="入場者姓名" aria-label="入場者姓名" />
                      <input value={nq.phone} onChange={(e) => setNq({ ...nq, phone: e.target.value })} placeholder="入場者手機" inputMode="tel" aria-label="入場者手機" />
                    </div>
                    <div className="scan-row" style={{ marginTop: 6 }}>
                      <button className="scan-btn small" disabled={!nq.ok || !nq.name.trim() || nq.phone.replace(/\D/g, '').length < 8}
                        onClick={async () => { await submit({ serial: f.serial, noQr: { name: nq.name, phone: nq.phone, reason: '購票人電話確認' } }); setNq(null); setFound(null); setQ(''); }}>確認入場</button>
                      <button className="scan-btn small ghost" onClick={() => setNq(null)}>取消</button>
                    </div>
                    <div className="scan-sub" style={{ marginTop: 4 }}>聯絡不到或購票人說不是：不要用這一席，請樓層協調安排安置席。</div>
                  </div>
                )}
              </div>
            )) : <div className="scan-sub">{/^\s*\d{1,2}\s*[-排\s]\s*\d{1,3}/.test(q) ? '這個座位不是紙本贈席：若是年代票，請直接掃 QR' : '查無資料'}</div>}
          </div>
        )}
        <p className="scan-sub" style={{ margin: '4px 0' }}>{info.desk ? '你是處理台：沒帶 QR 的我們的票，搜購票人（群主）姓名或手機，先打電話確認。' : '沒帶 QR 的我們的票：請交給 2 樓、3 樓處理台。年代票請打開年代售票 App。'}</p>
        <form onSubmit={(e) => { e.preventDefault(); if (eraSeat.trim()) { submit({ eraSeat: eraSeat.trim() }); setEraSeat(''); } }} className="scan-row" style={{ marginTop: 6 }}>
          <input value={eraSeat} onChange={(e) => setEraSeat(e.target.value)} placeholder="年代紙本掃不出來：打排-號（例 35-12）" aria-label="年代紙本排號" />
          <button className="scan-btn small">年代紙本入場</button>
        </form>
        <form onSubmit={(e) => { e.preventDefault(); if (serial.trim()) { submit({ serial: serial.trim() }); setSerial(''); } }} className="scan-row">
          <input value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} placeholder="手動輸入序號，例 T1-00001-01" aria-label="手動輸入序號" autoCapitalize="characters" />
          <button className="scan-btn small" disabled={!serial.trim()}>入場</button>
        </form>
        <div className="scan-row" style={{ alignItems: 'center' }}>
          <button className="scan-btn small ghost" onClick={async () => {
            if (empty) { setEmpty(null); return; }
            const r = await call<EmptyData>(`${url}?empty=1`);
            if (r.ok) { setEmpty(r.data); setEmptyFl(r.data.floors.some((f) => f.floor === info.floor) ? info.floor! : r.data.floors[0]?.floor ?? ''); }
          }}>{empty ? '關閉空位' : '空位（臨時安置）'}</button>
        </div>
        {empty && (
          <div className="scan-found">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
              {empty.floors.map((f) => <button key={f.floor} className={`scan-btn small${emptyFl === f.floor ? '' : ' ghost'}`} onClick={() => setEmptyFl(f.floor)}>{f.floor}　{f.n} 席</button>)}
            </div>
            {empty.floors.filter((f) => f.floor === emptyFl).map((f) => (
              <div key={f.floor}>
                {f.areas.length ? f.areas.map((a) => (
                  <div key={a.name} style={{ marginBottom: 8 }}>
                    <div style={{ fontWeight: 700 }}>{a.name}　{a.n} 席</div>
                    {a.rows.map((r) => (
                      <div key={r.row} style={{ fontSize: 14, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, margin: '3px 0' }}>
                        <b style={{ minWidth: 44 }}>{r.row} 排</b>
                        {r.seats.map((n) => {
                          const id = `${f.floor}-${r.row}-${n}`; const pl = empty.placed[id];
                          return (
                            <button key={n} type="button" disabled={placing === id}
                              title={pl ? `${pl.by} ${new Date(pl.at).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false })} 安置` : '點一下＝安置'}
                              onClick={() => place(id, !pl, pl?.by)}
                              style={{ minWidth: 40, padding: '5px 6px', borderRadius: 6, fontSize: 14, fontWeight: 700, cursor: 'pointer',
                                border: pl ? '2px solid #f79009' : '1px solid #475467', background: pl ? '#f79009' : '#1d2939', color: pl ? '#fff' : '#e4e7ec', textDecoration: pl ? 'line-through' : 'none' }}>{n}</button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )) : <div className="scan-sub">沒有空位</div>}
              </div>
            ))}
            <div className="scan-sub">點座號＝<b>安置</b>（變橘色，所有驗票人同步看到）；再點一次＝<b>釋放</b>。{Object.keys(empty.placed).length ? `目前已安置 ${Object.keys(empty.placed).length} 席。` : ''}</div>
            <div className="scan-sub">依年代售出明細{empty.at ? `（${new Date(empty.at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} 上傳）` : ''}。年代現場還在賣票，安置前先看一眼位子上有沒有人。</div>
          </div>
        )}
        <div className="scan-row" style={{ alignItems: 'center' }}>
          <button className="scan-btn small ghost" onClick={() => { setHelpOpen(!helpOpen); setHelpMsg(''); }}>{helpOpen ? '關閉' : '求助負責人'}</button>
          {(info.helps ?? [])[0] && <span className="scan-sub">最近一次：{info.helps![0].label}・{info.helps![0].status === 'done' ? '已處理' : info.helps![0].status === 'doing' ? '處理中' : '已送出'}</span>}
        </div>
        {helpOpen && (
          <div className="scan-found">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {HELP_OPTS.map(([k, l]) => <button key={k} className="scan-btn small" onClick={() => sendHelp(k, helpText)}>{l}</button>)}
            </div>
            <input value={helpText} onChange={(e) => setHelpText(e.target.value)} placeholder="補充說明（可不填），再按上面的按鈕" aria-label="求助說明" style={{ marginTop: 8, width: '100%' }} />
          </div>
        )}
        {helpMsg && <p className="scan-sub" style={{ fontWeight: 700 }}>{helpMsg}</p>}
        <p className="scan-sub">手動入場請先核對持票人姓名。結果畫面點一下即可繼續掃下一張。</p>
      </section>
    </main>
  );
}
