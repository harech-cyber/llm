interface SkeletonProps {
  readonly className?: string;
}

export function Skeleton({ className = 'h-4 w-full' }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`rounded-[10px] bg-[var(--color-surface-2)] animate-pulse ${className}`}
    />
  );
}
