export type TvModeSetting = 'auto' | 'on' | 'off';
export type NavDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

export interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface FocusCandidate<T = HTMLElement> {
  el: T;
  rect: SimpleRect;
}

declare global {
  interface Window {
    __luminaTv?: boolean;
  }
}

export function isNativeTvDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__luminaTv === true) return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return /\b(Android TV|AFT[A-Z0-9]+|SmartTV|GoogleTV|MIBOX|Tizen|Web0S)\b/i.test(ua);
}

export function resolveTvMode(
  setting: TvModeSetting,
  queryOverride?: string | null,
  nativeTv = isNativeTvDevice()
): boolean {
  if (queryOverride === '1' || queryOverride === 'true') return true;
  if (queryOverride === '0' || queryOverride === 'false') return false;
  // 原生 Android TV 设备无触屏/鼠标，强制保持 TV 遥控模式，防止旧缓存 tvMode='off' 把用户锁死在不可操作状态
  if (nativeTv) return true;
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return false;
}

const TV_SESSION_KEY = 'lumina-tv-session';

export function readTvQueryParam(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const q = new URLSearchParams(window.location.search).get('tv');
    if (q === '1' || q === 'true') {
      sessionStorage.setItem(TV_SESSION_KEY, '1');
      return '1';
    }
    if (q === '0' || q === 'false') {
      sessionStorage.removeItem(TV_SESSION_KEY);
      return '0';
    }
    return sessionStorage.getItem(TV_SESSION_KEY);
  } catch {
    return null;
  }
}

export function clearTvSessionOverride(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(TV_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * 10-foot TV 遥控器空间导航核心算法：
 * 根据当前焦点矩形与目标方向，在候选中挑选主轴向前且垂直偏移惩罚最小的元素。
 */
export function findNextFocusable<T>(
  origin: SimpleRect,
  candidates: ReadonlyArray<FocusCandidate<T>>,
  direction: NavDirection
): T | null {
  const ox = origin.left + origin.width / 2;
  const oy = origin.top + origin.height / 2;

  let best: T | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    const r = cand.rect;
    if (r.width <= 0 || r.height <= 0) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    let primary = 0;
    let secondary = 0;

    if (direction === 'ArrowRight') {
      if (cx <= ox + 2 || r.left < origin.left + 4) continue;
      primary = Math.max(0, r.left - origin.right) + (cx - ox) * 0.25;
      const verticalOverlap = Math.min(origin.bottom, r.bottom) - Math.max(origin.top, r.top);
      secondary = verticalOverlap > 0 ? Math.abs(cy - oy) * 0.4 : Math.abs(cy - oy);
    } else if (direction === 'ArrowLeft') {
      if (cx >= ox - 2 || r.right > origin.right - 4) continue;
      primary = Math.max(0, origin.left - r.right) + (ox - cx) * 0.25;
      const verticalOverlap = Math.min(origin.bottom, r.bottom) - Math.max(origin.top, r.top);
      secondary = verticalOverlap > 0 ? Math.abs(cy - oy) * 0.4 : Math.abs(cy - oy);
    } else if (direction === 'ArrowDown') {
      if (cy <= oy + 2 || r.top < origin.top + 4) continue;
      primary = Math.max(0, r.top - origin.bottom) + (cy - oy) * 0.25;
      const horizOverlap = Math.min(origin.right, r.right) - Math.max(origin.left, r.left);
      secondary = horizOverlap > 0 ? Math.abs(cx - ox) * 0.35 : Math.abs(cx - ox);
    } else {
      if (cy >= oy - 2 || r.bottom > origin.bottom - 4) continue;
      primary = Math.max(0, origin.top - r.bottom) + (oy - cy) * 0.25;
      const horizOverlap = Math.min(origin.right, r.right) - Math.max(origin.left, r.left);
      secondary = horizOverlap > 0 ? Math.abs(cx - ox) * 0.35 : Math.abs(cx - ox);
    }

    const score = primary + secondary * 3.2;
    if (score < bestScore) {
      bestScore = score;
      best = cand.el;
    }
  }

  return best;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [data-tv-focus]';

export function collectVisibleFocusables(root: ParentNode = document): FocusCandidate<HTMLElement>[] {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const out: FocusCandidate<HTMLElement>[] = [];
  const vh = typeof window !== 'undefined' ? window.innerHeight || 1080 : 1080;
  for (const el of nodes) {
    if (el.getAttribute('aria-hidden') === 'true') continue;
    // 用 offsetParent 快速跳过 display:none 节点（比对每个元素调用 getComputedStyle 快 10 倍，不触发强制样式重算）
    if (el.offsetParent === null && !el.closest('[data-tv-rail="1"], [role="dialog"]')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) continue;
    // 跳过远在可视区外的元素，避免电视上按方向键误跳到屏幕外很远的位置
    if (rect.bottom < -360 || rect.top > vh + 360) continue;
    out.push({ el, rect });
  }
  return out;
}

let currentTvFocusedEl: HTMLElement | null = null;

export function getCurrentTvFocused(): HTMLElement | null {
  if (currentTvFocusedEl && document.contains(currentTvFocusedEl)) {
    return currentTvFocusedEl;
  }
  const marked = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('[data-tv-focused="1"]') : null;
  if (marked) {
    currentTvFocusedEl = marked;
    return marked;
  }
  return null;
}

export function markTvFocusElement(el: HTMLElement | null): void {
  if (!el || el === document.body || el === document.documentElement) return;
  if (currentTvFocusedEl && currentTvFocusedEl !== el) {
    currentTvFocusedEl.removeAttribute('data-tv-focused');
    currentTvFocusedEl.removeAttribute('data-tv-has-img');
  }
  if (typeof document !== 'undefined') {
    const stale = document.querySelectorAll<HTMLElement>('[data-tv-focused="1"]');
    for (const node of stale) {
      if (node !== el) {
        node.removeAttribute('data-tv-focused');
        node.removeAttribute('data-tv-has-img');
      }
    }
  }
  el.setAttribute('data-tv-focused', '1');
  if (el.querySelector('img')) {
    el.setAttribute('data-tv-has-img', '1');
  } else {
    el.removeAttribute('data-tv-has-img');
  }
  currentTvFocusedEl = el;
}

export function focusElementForTv(el: HTMLElement | null): boolean {
  if (!el) return false;
  markTvFocusElement(el);
  if (!el.hasAttribute('tabindex') && el.tabIndex < 0) {
    el.setAttribute('tabindex', '0');
  }
  el.focus({ preventScroll: true });
  try {
    // 电视遥控器移动用 instant/auto 立即滚入可视区，比 smooth 动画快得多且不卡顿
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
  } catch {
    el.scrollIntoView();
  }
  return true;
}
