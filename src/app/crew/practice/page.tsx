import type { Metadata, Viewport } from 'next';
import QRCode from 'qrcode';
import { PRACTICE_ITEMS, PRACTICE_NAME, PRACTICE_SEAT, type PracticeItem } from '@/lib/practice';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '驗票練習單', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

const PAGES: { no: 1 | 2 | 3; title: string; lead: string }[] = [
  { no: 1, title: '第 1 頁：四種可以進場的票', lead: '掃完都是綠色（貴賓券例外：不掃，用搜尋）。' },
  { no: 2, title: '第 2 頁：異議情況', lead: '掃完都是紅色。看懂紅色畫面寫什麼，照「你要做」那欄處理。' },
  { no: 3, title: '第 3 頁：驗不了的時候、求助與公告', lead: 'QR 掃不到、沒帶票，改用打字；要幫忙按求助；看到公告按知道了。' },
];

/**
 * 驗票練習單（11-29 改版）：志工在家用電腦開這頁、用手機掃。一頁最多 4 題、QR 放大拉開，不容易掃錯。
 * 正式驗票時間以前掃這些練習票會照劇本顯示，並寫「練習 x-x：正確！…」；正式時間後一律「練習票，不可入場」。
 */
export default async function PracticePage({ searchParams }: { searchParams: { p?: string } }) {
  const page = (['1', '2', '3'].includes(searchParams.p ?? '') ? Number(searchParams.p) : 1) as 1 | 2 | 3;
  const items = PRACTICE_ITEMS.filter((x) => x.page === page);
  const svgs = await Promise.all(items.map((x) => (x.qr ? QRCode.toString(x.qr, { type: 'svg', margin: 1, width: x.tiny ? 56 : 240 }) : Promise.resolve(''))));
  const P = PAGES[page - 1];
  return (
    <main className="pg">
      <style>{`
        .pg{max-width:1100px;margin:0 auto;padding:20px 24px 48px;font-family:'PingFang TC','Microsoft JhengHei','Noto Sans TC',sans-serif;color:#1f2a44;background:#f6f3ec;min-height:100vh}
        .pg h1{font-size:26px;margin:0}
        .pg .how{background:#1f2a44;color:#f6f3ec;border-radius:12px;padding:12px 16px;font-size:16px;line-height:1.7;margin:12px 0}
        .pg .how b{color:#f0c060}
        .pg nav{display:flex;gap:8px;margin:12px 0 4px;flex-wrap:wrap}
        .pg nav a{padding:8px 16px;border-radius:999px;border:2px solid #1f2a44;color:#1f2a44;text-decoration:none;font-weight:700;font-size:15px}
        .pg nav a.on{background:#1f2a44;color:#f6f3ec}
        .pg h2{font-size:22px;margin:16px 0 2px}
        .pg .lead{color:#5b6579;font-size:15px;margin:0 0 14px}
        .pg .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:40px 56px}
        .pg .it{background:#fffdf8;border:2px solid #e3dccb;border-radius:16px;padding:18px;display:flex;gap:18px;align-items:flex-start}
        .pg .q{width:240px;height:240px;flex:none;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:8px}
        .pg .q svg{width:100%;height:100%}
        .pg .q:not(.tiny)>span{display:block;width:100%;height:100%}
        .pg .q.tiny{flex-direction:column;gap:8px}
        .pg .q.tiny svg{width:56px;height:56px;filter:blur(1.4px)}
        .pg .q .ser{font-family:monospace;font-size:15px;color:#5b6579}
        .pg .no{display:inline-block;background:#1f2a44;color:#f6f3ec;border-radius:999px;font-weight:700;font-size:18px;padding:2px 14px}
        .pg .t{font-weight:700;font-size:19px;margin:8px 0 6px}
        .pg .row{font-size:15px;line-height:1.6;margin-top:6px}
        .pg .row b{display:inline-block;min-width:4.5em}
        .pg .ok{color:#0f6e56}.pg .bad{color:#a32d2d}
        .pg .card{width:240px;height:240px;flex:none;border-radius:12px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;line-height:1.6}
        .pg .card.vip{border:3px dashed #b08a3a;background:#fff8e6;color:#7a5a1e;font-size:18px}
        .pg .card.vip b{font-size:26px}
        .pg .card.nt{border:3px dashed #8a93a6;background:#f1f3f7;color:#3b4560;font-size:17px}
        .pg .own{margin-top:28px;background:#e3f3ec;border:2px solid #0f6e56;border-radius:16px;padding:16px 20px;font-size:16px;line-height:1.7}
        .pg .own h3{margin:0 0 4px;font-size:20px;color:#0f6e56}
        .pg .next{margin-top:24px;text-align:right}
        .pg .next a{font-weight:700;color:#1f2a44;font-size:17px}
        @media (max-width:760px){.pg .grid{grid-template-columns:1fr}.pg .it{flex-direction:column}}
      `}</style>
      <h1>驗票練習單</h1>
      <div className="how">
        請用<b>電腦或平板</b>打開這一頁，用<b>手機</b>打開你自己的驗票連結 → 按「開始掃描」→ 對著螢幕上的 QR 掃。<br />
        掃完畫面會寫「<b>練習 1-1：正確！…</b>」。想從頭再練，按驗票頁上方黃條的「<b>重新練習</b>」。<br />
        正式驗票時間以前，所有掃描都只算練習，<b>放心，12/9 當日仍可入場</b>。
      </div>
      <nav>{PAGES.map((x) => <a key={x.no} href={`?p=${x.no}`} className={x.no === page ? 'on' : ''}>第 {x.no} 頁</a>)}</nav>
      <h2>{P.title}</h2>
      <p className="lead">{P.lead}</p>
      <div className="grid">
        {items.map((x, i) => <Item key={x.id} x={x} svg={svgs[i]} />)}
      </div>
      {page === 3 && (
        <div className="own">
          <h3>最後：拿出你自己的票，掃一次</h3>
          掃你自己手上的真票（我們的 QR、年代電子票或紙本票都可以），看畫面上的座位跟票上的一樣。<br />
          拿貴賓券的人：在搜尋框打你票上的排號，例如 18-3，確認找得到。<br />
          可以跟夥伴互掃，看看自己沒有的票種。<b>放心，12/9 當日仍可入場。</b>
        </div>
      )}
      <div className="next">{page < 3 ? <a href={`?p=${page + 1}`}>下一頁 →</a> : <a href="?p=1">← 回第 1 頁</a>}</div>
    </main>
  );
}

function Item({ x, svg }: { x: PracticeItem; svg: string }) {
  return (
    <div className="it">
      {x.card === 'vip-paper' ? <div className="card vip"><b>貴賓券</b>3 樓<br />{PRACTICE_SEAT.row} 排 {PRACTICE_SEAT.seat} 號<br /><span style={{ fontSize: 14 }}>（練習用，沒有 QR）</span></div>
        : x.card === 'no-ticket' ? <div className="card nt"><b style={{ fontSize: 22 }}>沒帶票</b>姓名：{PRACTICE_NAME}<br />手機沒電、找不到信</div>
        : x.card === 'help' ? <div className="card nt"><b style={{ fontSize: 22 }}>求助負責人</b>不用掃<br />在驗票頁下方按按鈕</div>
        : x.card === 'notice' ? <div className="card vip" style={{ background: '#fff4c2' }}><b>公告</b>不用掃<br />看完按「知道了」</div>
        : <div className={`q${x.tiny ? ' tiny' : ''}`}><span dangerouslySetInnerHTML={{ __html: svg }} />{x.tiny && <span className="ser">序號 {x.serial}</span>}</div>}
      <div>
        <span className="no">{x.id}</span>
        <div className="t">{x.title}</div>
        <div className={`row ${x.tone}`}><b>你會看到</b>{x.see}</div>
        <div className="row"><b>你要做</b>{x.todo}</div>
      </div>
    </div>
  );
}
