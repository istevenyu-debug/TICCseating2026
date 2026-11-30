'use client';

import { useEffect, useState } from 'react';

type Res<T> = { ok: true; data: T } | { ok: false; message: string };

/**
 * 現場報到（一次性交接 QR）：新人用手機相機掃負責人的 QR → 填姓名、手機 → 看 4 行重點 → 開始驗票。
 * LINE、Facebook 內建瀏覽器的相機常常不能用：先提示改用 Safari／Chrome 開啟（碼還沒用掉，換瀏覽器再開一次即可）。
 */
export default function HandoffApp({ code }: { code: string }) {
  const url = `/api/crew/h/${encodeURIComponent(code)}`;
  const key = `handoff:${code}`;
  const [info, setInfo] = useState<{ event: string; gate: string } | null>(null);
  const [fatal, setFatal] = useState('');
  const [f, setF] = useState({ name: '', phone: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ token: string; gate: string } | null>(null);
  const [inApp, setInApp] = useState(false);
  const [ignoreInApp, setIgnoreInApp] = useState(false);

  useEffect(() => {
    setInApp(/\bLine\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent));
    // 同一支手機已經報到過：直接回到驗票頁
    try { const s = localStorage.getItem(key); if (s) { setDone(JSON.parse(s)); return; } } catch { /* 不能存 */ }
    fetch(url, { cache: 'no-store' }).then((r) => r.json()).then((r: Res<{ event: string; gate: string }>) => (r.ok ? setInfo(r.data) : setFatal(r.message))).catch(() => setFatal('網路連線異常，請再試一次。'));
  }, [url, key]);

  const box = { maxWidth: 480, margin: '0 auto', padding: 16 };
  if (done) {
    return (
      <main style={box}>
        <div className="card">
          <h2>✓ 報到完成：{done.gate}</h2>
          <p style={{ marginTop: 0 }}>開始前，記住四件事：</p>
          <ol style={{ lineHeight: 1.9, paddingLeft: 22, margin: '0 0 12px' }}>
            <li><b>綠色</b>：核對姓名 → <b>戴手環</b> → 指路</li>
            <li><b>貴賓券不要掃</b>：在搜尋框打票上的排號（例 18-3）→「紙本入場」</li>
            <li><b>紅色「已入場過」</b>：「請稍等」→ 按「<b>送協調</b>」</li>
            <li>要幫忙：按下方「<b>求助負責人</b>」；上方黃色公告看完按「知道了」</li>
          </ol>
          <a className="btn pri" href={`/scan/${done.token}`} style={{ display: 'block', textAlign: 'center', padding: '13px 0', fontSize: 17 }}>開始驗票</a>
          <p className="small muted" style={{ marginBottom: 0 }}>驗票頁打開後請<b>加入書籤</b>或不要關掉。找不到時請負責人再顯示一次 QR。</p>
        </div>
      </main>
    );
  }
  if (fatal) return <main style={box}><div className="card"><h2>無法開啟</h2><p>{fatal}</p></div></main>;
  if (inApp && !ignoreInApp) {
    return (
      <main style={box}>
        <div className="card">
          <h2>請改用 Safari 或 Chrome 開啟</h2>
          <p>你現在是在 LINE（或 Facebook）裡面開的，驗票時相機可能打不開。</p>
          <ol style={{ lineHeight: 1.8, paddingLeft: 22 }}>
            <li>按右上角「⋯」或分享圖示</li>
            <li>選「<b>用預設瀏覽器開啟</b>」（iPhone 是 Safari，Android 是 Chrome）</li>
          </ol>
          <p className="small muted">下次請直接用<b>手機的相機 App</b> 掃 QR，不要用 LINE 掃。</p>
          <button className="btn small" onClick={() => setIgnoreInApp(true)}>我知道了，仍在這裡繼續</button>
        </div>
      </main>
    );
  }
  if (!info) return <main style={box}><div className="card">載入中…</div></main>;
  return (
    <main style={box}>
      <div className="card">
        <h2>驗票報到：{info.gate}</h2>
        <p className="small muted" style={{ marginTop: 0 }}>{info.event}<br />請填姓名和手機，負責人需要時會打電話給你。</p>
        <form onSubmit={async (e) => {
          e.preventDefault();
          setErr(''); setBusy(true);
          try {
            const r: Res<{ token: string; gate: string }> = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) })).json();
            if (r.ok) { try { localStorage.setItem(key, JSON.stringify(r.data)); } catch { /* 不能存 */ } setDone(r.data); } else setErr(r.message);
          } catch { setErr('網路連線異常，請再試一次。'); }
          setBusy(false);
        }} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label>姓名<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" required style={{ width: '100%' }} /></label>
          <label>手機<input type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} autoComplete="tel" inputMode="tel" required placeholder="0912345678" style={{ width: '100%' }} /></label>
          {err && <div className="note err">{err}</div>}
          <button className="btn pri" disabled={busy} style={{ padding: '12px 0', fontSize: 16 }}>{busy ? '送出中…' : '報到'}</button>
        </form>
      </div>
    </main>
  );
}
