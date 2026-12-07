'use client';

import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/utils';

interface BrandLogoProps {
  /** 是否显示右侧品牌文字（顶栏默认显示，极窄屏自动精简） */
  showText?: boolean;
  /** 图标尺寸 */
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * 全新矢量品牌 Logo（光影 · LuminaTV）
 * 纯 SVG 实现，高清无损且天然适配明暗双主题。
 */
export function BrandLogo({ showText = true, size = 'md', className }: BrandLogoProps) {
  const iconSize = size === 'sm' ? 'w-7 h-7' : size === 'lg' ? 'w-10 h-10' : 'w-8 h-8';

  return (
    <span className={cn('inline-flex items-center gap-2.5 select-none group', className)}>
      <span
        className={cn(
          'relative inline-flex items-center justify-center shrink-0 rounded-xl shadow-sm',
          'transition-transform duration-300 group-hover:scale-105',
          iconSize
        )}
      >
        <svg viewBox="0 0 64 64" fill="none" className="w-full h-full" aria-hidden="true">
          <defs>
            <linearGradient id="lumina-mark-bg" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#fbbf24" />
              <stop offset="52%" stopColor="#f97316" />
              <stop offset="100%" stopColor="#e11d48" />
            </linearGradient>
            <linearGradient id="lumina-mark-shine" x1="16" y1="10" x2="48" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
          </defs>
          <rect x="3" y="3" width="58" height="58" rx="16" fill="url(#lumina-mark-bg)" />
          <rect x="3" y="3" width="58" height="58" rx="16" fill="url(#lumina-mark-shine)" />
          <circle cx="32" cy="32" r="19" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="2" />
          <path
            d="M27 21.8C27 20.4 28.5 19.6 29.7 20.3L45.1 29.8C46.2 30.5 46.2 32.1 45.1 32.8L29.7 42.3C28.5 43 27 42.2 27 40.8V21.8Z"
            fill="#ffffff"
          />
          <circle cx="20.5" cy="21.5" r="2.2" fill="#fef3c7" />
        </svg>
      </span>

      {showText && (
        <span className="inline-flex flex-col leading-none w-fit">
          <span className="inline-flex items-baseline gap-0.5 whitespace-nowrap">
            <span className="text-[17px] font-extrabold tracking-tight text-content">
              {BRAND.name}
            </span>
            <span className="text-[12px] font-extrabold tracking-tight uppercase brand-gradient">
              TV
            </span>
          </span>
          <span
            className="hidden sm:flex items-center justify-between w-full text-[8.5px] font-semibold uppercase text-faint mt-[3px]"
            aria-label={BRAND.enName}
          >
            {BRAND.enName.split('').map((ch, i) => (
              <span key={i}>{ch}</span>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}
