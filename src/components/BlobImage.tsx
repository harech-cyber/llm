import { useEffect, useState } from 'react';

interface BlobImageProps {
  readonly blob: Blob | null;
  readonly alt: string;
  readonly className?: string;
}

export function BlobImage({ blob, alt, className = '' }: BlobImageProps) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [blob]);

  if (!url) {
    return (
      <div
        aria-label={alt}
        className={`flex items-center justify-center bg-[var(--color-canvas-muted)] text-[var(--color-text-muted)] ${className}`}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4" y="5" width="16" height="14" rx="2" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="9" cy="10" r="1.4" fill="currentColor" />
          <path
            d="M6 16.5L10.5 12.5L13.5 15L16 13L18 16.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  }

  return <img src={url} alt={alt} referrerPolicy="no-referrer" className={className} />;
}
