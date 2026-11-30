/**
 * 年代電子票 QR（年代售票 App「電子票券」）。
 * 實測（2026-11-23，7 張票）：內容是「票 ID（14 碼英數）-日時分秒（8 碼）＋2 碼＋1 個檢查字元」，例：
 *   C136DSP1IGZL8E-23033250027
 * 橫線前的 ID 每張票固定（隔幾分鐘、轉贈接收後都一樣），橫線後隨時間變（動態 QR）。
 * 轉贈尚未接收時，QR 內容是文字「轉贈待接收」。
 * 我們驗不了真假（不知道年代的檢查算法），只用 ID 計數：同一張票只算一次。
 */
export type EraQr = { kind: 'era'; id: string; paper?: true } | { kind: 'pending' } | null;

const RE = /^([A-Z0-9]{10,20})-(\d{8}[0-9A-Z]{2,4})$/;
/**
 * 年代紙本票（11/24 樣本「貴賓券」3樓-15排-36號）：QR 是一串固定英數，例 D136DSP1IL8XQYN（15 碼，沒有橫線）。
 * 只有一張樣本：放寬成 12–20 碼、同時有英文和數字；練習時會記下原文，再依實際樣本調整。
 */
const PAPER_RE = /^(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{12,20}$/;

export function parseEraQr(text: string): EraQr {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (s.includes('轉贈')) return { kind: 'pending' };
  const u = s.toUpperCase();
  const m = u.match(RE);
  if (m) return { kind: 'era', id: m[1] };
  return PAPER_RE.test(s) ? { kind: 'era', id: s, paper: true } : null;
}

export const ERA_FLOORS = ['3F', '4F', '5F'] as const;
export type EraFloor = (typeof ERA_FLOORS)[number];
export const isEraFloor = (f: unknown): f is EraFloor => ERA_FLOORS.includes(f as EraFloor);

/** 入場紀錄：序號 ERA:<ID>、座位欄 ERA（11-25 起不分樓層；11-23 版留下的 ERA-3F 仍看得懂） */
export const eraSerial = (id: string) => `ERA:${id}`;
export const ERA_SEAT = 'ERA';
export const eraSeat = (f: EraFloor) => `ERA-${f}`;
export const eraFloorOfSeat = (seatId: string) => (seatId.startsWith('ERA-') ? seatId.slice(4) : '');
export const isEraSerial = (s: string) => s.startsWith('ERA:');

/** 年代名單的「區樓」→ 3F／4F／5F；看不懂回傳空字串 */
export function eraFloorOf(floor: string): string {
  const s = String(floor ?? '').trim();
  const m = s.match(/(\d)\s*(樓|F|f)/) ?? s.match(/^(\d)$/);
  if (m) return `${m[1]}F`;
  const zh: Record<string, string> = { 三: '3F', 四: '4F', 五: '5F' };
  const z = s.match(/([三四五])樓/);
  return z ? zh[z[1]] : '';
}

/**
 * 年代電子票 QR 裡的時間（11/30 實測 4 張：橫線後前 8 碼＝日時分秒，台北時間，例 2908271802B＝29 日 08:27:18）。
 * 沒有年、月：取「現在」的年月，比現在晚 5 分鐘以上就算上個月。紙本票、格式不對回 null。
 */
export function eraQrTime(text: string, now = new Date()): Date | null {
  const m = String(text ?? '').trim().toUpperCase().match(RE);
  if (!m) return null;
  const [dd, hh, mi, ss] = [0, 2, 4, 6].map((i) => parseInt(m[2].slice(i, i + 2), 10));
  if (dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  const [y, mo] = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }).split('-').map(Number);
  const at = (yy: number, mm: number) => new Date(`${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}+08:00`);
  let d = at(y, mo);
  if (Number.isNaN(d.getTime()) || d.getTime() > now.getTime() + 5 * 60_000) d = mo === 1 ? at(y - 1, 12) : at(y, mo - 1);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 年代 QR 是即時畫面還是截圖／列印：2 分鐘內＝即時；其餘寫多久以前。看不出來回空字串 */
export function eraQrNote(text: string, now = new Date()) {
  const t = eraQrTime(text, now);
  if (!t) return '';
  const min = Math.max(0, Math.round((now.getTime() - t.getTime()) / 60_000));
  if (min <= 2) return '即時畫面';
  const ago = min < 60 ? `${min} 分鐘前` : min < 48 * 60 ? `${Math.round(min / 60)} 小時前` : `${Math.round(min / 1440)} 天前`;
  return `截圖或列印（${ago}的畫面）`;
}
