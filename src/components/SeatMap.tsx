'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { bundleClass, bundleIndex } from '@/lib/bundle';
import type { BookingState } from '@/lib/booking';
import { inkFor } from '@/lib/color';
import { rowLabelCols, rowLabels, type Floor } from '@/lib/layout';

type Seat = BookingState['seats'][number];

interface Props {
  seats: Seat[];
  zones: BookingState['zones'];
  vipInstalled: boolean;
  selected: Set<string>;
  onToggle: (id: string) => void;
  /** 點到不能選的座位：說明原因（不屬於這個購票方式／不開放／已被訂） */
  onBlocked?: (id: string, why: 'off' | 'blocked' | 'taken') => void;
  locked: boolean; // 暫存中：不可再改選
  /** 目前購票方式可選的票種；其他座位變淡、不能選 */
  allowed?: Set<number>;
  /** 送出後：只框出這些座位，其他全部淡化 */
  focus?: Set<string> | null;
  /** 只看、不能點（預購單用）：不顯示勾選相關說明 */
  view?: boolean;
  floor?: Floor;
}

export default function SeatMap({ seats, zones, vipInstalled, selected, onToggle, onBlocked, locked, allowed, focus, view, floor = '2M' }: Props) {
  // 只看模式：一開始縮到整張圖放得進畫面（手機上看得到全場）
  const maxX = Math.max(52, ...seats.map((x) => x.x));
  const [cell, setCell] = useState(() => (view && typeof window !== 'undefined' ? Math.max(6, Math.min(22, Math.floor((Math.min(window.innerWidth, 1100) - 72) / maxX))) : 22));
  const zone = Object.fromEntries(zones.map((z) => [z.id, z]));
  // 手機上座位圖比畫面寬：一進來先捲到中間（舞台正前方），並提示可左右滑動；縮放時維持在原本看的位置
  const scroller = useRef<HTMLDivElement>(null);
  const centerRatio = useRef(0.5);
  const [wide, setWide] = useState(false);
  const [pos, setPos] = useState(50); // 左右位置 0–100（給下方滑桿；有些電腦不顯示捲軸，12-01）
  const recenter = () => {
    const el = scroller.current;
    if (!el) return;
    const over = el.scrollWidth - el.clientWidth;
    setWide(over > 4);
    if (over > 0) el.scrollLeft = (el.scrollWidth * centerRatio.current) - el.clientWidth / 2;
    setPos(over > 0 ? Math.round((el.scrollLeft / over) * 100) : 50);
  };
  const slide = (v: number) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ left: ((el.scrollWidth - el.clientWidth) * v) / 100, behavior: 'smooth' });
    setPos(v);
  };
  useLayoutEffect(recenter, [cell, seats.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollWidth > 0) centerRatio.current = (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth;
      const over = el.scrollWidth - el.clientWidth;
      if (over > 0) setPos(Math.round((el.scrollLeft / over) * 100));
    };
    const onResize = () => recenter();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => { el.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { linkRight, groups } = bundleIndex(seats);

  const rows = rowLabels(floor, vipInstalled);

  return (
    <div className="card">
      <div className="mapbar">
        <div className="legend">
          {zones.filter((z) => seats.some((s) => s.zoneId === z.id)).map((z) => (
            <span key={z.id}><i style={{ background: z.color }} />{z.name}</span>
          ))}
          {!view && <span><i style={{ outline: '2px solid var(--red)', outlineOffset: -2 }} />已勾選</span>}
          {!view && <span><i style={{ background: 'repeating-linear-gradient(-45deg,var(--sold) 0 2px,transparent 2px 5px)' }} />他人暫存中</span>}
          {!view && <span><i style={{ background: 'var(--pending)' }} />待確認</span>}
          <span><i style={{ background: 'var(--sold)' }} />{view ? '已劃走' : '已售出'}</span>
          <span><i style={{ borderStyle: 'dashed' }} />{view ? '保留' : '不開放'}</span>
          {groups.size > 0 && <span><i className="pairi" />{view ? '相連的為一組' : '連座：按一下選整組'}</span>}
        </div>
        <span className="row zoom small muted">
          縮放
          <button className="btn" aria-label="縮小" onClick={() => setCell((c) => Math.max(view ? 6 : 14, c - 2))}>−</button>
          <button className="btn" aria-label="放大" onClick={() => setCell((c) => Math.min(34, c + 2))}>＋</button>
        </span>
      </div>
      {wide && <div className="small" style={{ textAlign: 'center', margin: '0 0 6px', color: 'var(--accent)', fontWeight: 700 }}>← 座位圖可左右滑動，看兩側座位（滑鼠請用下方滑桿或左右按鈕）→</div>}
      <div className="mapscroll" ref={scroller}>
        <div style={{ width: 'max-content', minWidth: '100%', margin: '0 auto' }}>{/* 舞台跟座位一起置中 */}
        <div className="stage">舞台</div>
        <div className={`hall${floor === '3F' ? ' f3' : ''}${cell < 13 ? ' tiny' : ''}`} style={{ ['--cell' as string]: `${cell}px` }}>
          {rows.flatMap((r) => rowLabelCols(floor).map((c) => (
            <div key={`${r.y}-${c}`} className="rl" style={{ gridColumn: c, gridRow: r.y }}>{r.label}</div>
          )))}
          {seats.map((s) => {
            const z = zone[s.zoneId];
            const isFocus = !!focus && focus.has(s.id);
            const isSel = selected.has(s.id) || isFocus;
            const off = focus ? !isFocus : !!allowed && s.status === 'free' && !allowed.has(s.zoneId) && !isSel; // 不屬於目前購票方式的座位
            const clickable = !view && !locked && !off && (s.status === 'free' || isSel);
            const title = `${s.label}・${s.code}${z ? `・${z.name}` : '・未開放'}${s.bundle ? `・連座 ${groups.get(s.bundle)?.length ?? 0} 位一組` : ''}`;
            return (
              <button
                key={s.id}
                type="button"
                className={`seat${s.status === 'blocked' && z ? ' zb' : ''}${off ? ' off' : ''}${isSel && (s.status !== 'mine' || isFocus) ? ' sel' : ''}${s.type === 'wheelchair' ? ' wheel' : ''}${bundleClass(s, linkRight)}`}
                data-k={s.status}
                style={{ gridColumn: s.x, gridRow: s.y, ['--z' as string]: z?.color, color: z && (s.status === 'free' || isSel) ? inkFor(z.color) : undefined }}
                title={title}
                aria-label={title}
                aria-pressed={isSel}
                aria-disabled={view ? undefined : !clickable}
                tabIndex={view ? -1 : undefined}
                onClick={() => (view ? undefined : clickable ? onToggle(s.id) : !locked && onBlocked?.(s.id, off ? 'off' : s.status === 'blocked' ? 'blocked' : 'taken'))}
              >
                {s.no}
              </button>
            );
          })}
        </div>
        </div>
      </div>
      {wide && <div className="mapslide">
        <button type="button" className="btn small" onClick={() => slide(0)}>◀ 左側</button>
        <input type="range" min={0} max={100} value={pos} aria-label="座位圖左右移動" onChange={(e) => slide(Number(e.target.value))} />
        <button type="button" className="btn small" onClick={() => slide(100)}>右側 ▶</button>
      </div>}
      <p className="small muted" style={{ margin: '10px 0 0' }}>
        {view ? '單號在左、雙號在右，由中央往兩側編號。相連的座位為一組。這張圖只供參考，選座位請等收到劃位連結。' : '單號在左、雙號在右，由中央往兩側編號。右上角圓點為輪椅席。按一下座位出現紅框表示勾選，再按一下取消；連座（下緣有粗線、彼此相連）按一下會同時選整組。游標停在座位上可看座位編號（排-席次-區）。'}
      </p>
    </div>
  );
}
