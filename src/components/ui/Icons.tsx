import type { SVGProps } from 'react';

export interface IconProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

function Svg({
  size = 20,
  className = '',
  children,
  ...rest
}: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      {...rest}
    >
      {children}
    </svg>
  );
}

export function IconHome(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 10.5L12 3.5L21 10.5" />
      <path d="M5.5 9.5V20H18.5V9.5" />
      <path d="M9.5 20V14H14.5V20" />
    </Svg>
  );
}

export function IconLibrary(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 16.2C12 16.2 7.5 13.4 7.5 10.2C7.5 8.7 8.7 7.6 10.1 7.6C11 7.6 11.7 8.1 12 8.8C12.3 8.1 13 7.6 13.9 7.6C15.3 7.6 16.5 8.7 16.5 10.2C16.5 13.4 12 16.2 12 16.2Z" />
    </Svg>
  );
}

export function IconProjects(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
    </Svg>
  );
}

export function IconLabels(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 7V5H20V7" />
      <path d="M12 5V19" />
      <path d="M9 19H15" />
    </Svg>
  );
}

export function IconBackup(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5" />
      <path d="M5 9V18.5C5 19.3 5.7 20 6.5 20H17.5C18.3 20 19 19.3 19 18.5V9" />
      <path d="M10 13.5H14" />
    </Svg>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5V5.5M12 18.5V20.5M4.6 7.5L6.3 8.5M17.7 15.5L19.4 16.5M3.5 12H5.5M18.5 12H20.5M4.6 16.5L6.3 15.5M17.7 8.5L19.4 7.5" />
    </Svg>
  );
}

export function IconUndo({ className = '', ...props }: IconProps) {
  return (
    <Svg className={`rtl:-scale-x-100 ${className}`} {...props}>
      <path d="M9 14L4 9L9 4" />
      <path d="M4 9H14.5C17.5 9 20 11.2 20 14C20 16.8 17.5 19 14.5 19H11" />
    </Svg>
  );
}

export function IconRedo({ className = '', ...props }: IconProps) {
  return (
    <Svg className={`rtl:-scale-x-100 ${className}`} {...props}>
      <path d="M15 14L20 9L15 4" />
      <path d="M20 9H9.5C6.5 9 4 11.2 4 14C4 16.8 6.5 19 9.5 19H13" />
    </Svg>
  );
}

export function IconSun(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3V5M12 19V21M3 12H5M19 12H21M5.6 5.6L7 7M17 17L18.4 18.4M18.4 5.6L17 7M7 17L5.6 18.4" />
    </Svg>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4A8 8 0 1 0 20 14.5Z" />
    </Svg>
  );
}

export function IconAutoTheme(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5V20.5" />
      <path d="M12 7A5 5 0 0 1 12 17" />
    </Svg>
  );
}

export function IconMenu(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 7H20M4 12H20M4 17H20" />
    </Svg>
  );
}

export function IconChevronBack({ className = '', ...props }: IconProps) {
  return (
    <Svg className={`rtl:-scale-x-100 ${className}`} {...props}>
      <path d="M15 5L8 12L15 19" />
    </Svg>
  );
}

export function IconChevronForward({ className = '', ...props }: IconProps) {
  return (
    <Svg className={`rtl:-scale-x-100 ${className}`} {...props}>
      <path d="M9 5L16 12L9 19" />
    </Svg>
  );
}

export function IconClose(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 6L18 18M18 6L6 18" />
    </Svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5V19M5 12H19" />
    </Svg>
  );
}

export function IconMinus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 12H19" />
    </Svg>
  );
}

export function IconScissors(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="6.5" cy="7" r="2.75" />
      <circle cx="6.5" cy="17" r="2.75" />
      <path d="M8.8 8.6L20 18M8.8 15.4L20 6" />
    </Svg>
  );
}

export function IconSheet(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="4" y="3.5" width="16" height="17" rx="2.5" />
      <rect x="7.5" y="7" width="4" height="4" rx="1" />
      <rect x="13" y="7" width="3.5" height="6" rx="1" />
      <rect x="7.5" y="13" width="4" height="4" rx="1" />
    </Svg>
  );
}

export function IconBolt(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M13 3L5.5 13.5H12L11 21L18.5 10.5H12L13 3Z" />
    </Svg>
  );
}

export function IconHistory({ className = '', ...props }: IconProps) {
  return (
    <Svg className={`rtl:-scale-x-100 ${className}`} {...props}>
      <path d="M4 12A8 8 0 1 0 7.2 5.6L4 8" />
      <path d="M4 4V8H8" />
      <path d="M12 8.5V12.5L14.5 14" />
    </Svg>
  );
}

export function IconGallery(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M5.5 17L10.5 12.5L13.5 15L16 13L18.5 17" />
    </Svg>
  );
}

export function IconCamera(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3.5 8.5C3.5 7.4 4.4 6.5 5.5 6.5H7.5L9 4.5H15L16.5 6.5H18.5C19.6 6.5 20.5 7.4 20.5 8.5V17.5C20.5 18.6 19.6 19.5 18.5 19.5H5.5C4.4 19.5 3.5 18.6 3.5 17.5V8.5Z" />
      <circle cx="12" cy="13" r="3" />
    </Svg>
  );
}

export function IconWand(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M15 4L20 9L8 21L3 16L15 4Z" />
      <path d="M12 7L17 12" />
    </Svg>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 4V15" />
      <path d="M7.5 10.5L12 15L16.5 10.5" />
      <path d="M4.5 19H19.5" />
    </Svg>
  );
}

export function IconUpload(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 15V4" />
      <path d="M7.5 8.5L12 4L16.5 8.5" />
      <path d="M4.5 19H19.5" />
    </Svg>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 6.5H19.5" />
      <path d="M9 6.5V4.5H15V6.5" />
      <path d="M6.5 6.5L7.5 19.5H16.5L17.5 6.5" />
    </Svg>
  );
}

export function IconPack(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="10" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="16" width="7" height="4.5" rx="1.2" />
    </Svg>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16L20.5 20.5" />
    </Svg>
  );
}

export function IconGlobe(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 9.5H20.5M3.5 14.5H20.5" />
      <path d="M12 3C14.8 5.6 14.8 18.4 12 21C9.2 18.4 9.2 5.6 12 3Z" />
    </Svg>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 9L12 15L18 9" />
    </Svg>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 12.5L9.5 17L19 7.5" />
    </Svg>
  );
}
