import { BRAND_CONFIG } from '../config';
import { useI18n } from '../i18n/I18nContext';

interface BrandLogoProps {
  readonly size?: 'sm' | 'md';
  readonly showWordmark?: boolean;
}

export function BrandLogo({ size = 'md', showWordmark = true }: BrandLogoProps) {
  const { brandName } = useI18n();
  const dim = size === 'sm' ? 32 : 40;
  const { cornerRadius } = BRAND_CONFIG.logo;

  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={dim}
        height={dim}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        {/* Flat 2D rounded sticker body */}
        <path
          d={`M${cornerRadius} 4H26L36 14V${40 - cornerRadius}C36 ${40 - cornerRadius * 0.45} ${40 - cornerRadius * 0.45} 36 ${40 - cornerRadius} 36H${cornerRadius}C6.686 36 4 33.314 4 30V${cornerRadius}C4 6.686 6.686 4 ${cornerRadius} 4Z`}
          fill="var(--color-primary)"
        />
        {/* Flat 2D peeled corner */}
        <path d="M26 4L36 14H28C26.895 14 26 13.105 26 12V4Z" fill="var(--color-slate)" />
        {/* Crisp interior cut-sheet registration mark */}
        <rect
          x="10.5"
          y="16.5"
          width="13"
          height="13"
          rx="3"
          stroke="var(--color-on-primary)"
          strokeWidth="2.2"
        />
        <path
          d="M17 19.5V26.5M13.5 23H20.5"
          stroke="var(--color-on-primary)"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
      {showWordmark && (
        <span className="font-heading text-lg font-bold tracking-tight text-[var(--color-text)] whitespace-nowrap shrink-0">
          {brandName}
        </span>
      )}
    </span>
  );
}
