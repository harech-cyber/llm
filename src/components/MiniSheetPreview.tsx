import type { RefObject } from 'react';
import type { SheetPageRecord } from '../db/models';
import { getPageDimensionsMm } from '../utils/sheetGeometry';

interface MiniSheetPreviewProps {
  readonly sheet: SheetPageRecord;
  readonly paperUsedPct: number;
  readonly paperUsedLabel: string;
  readonly sheetCount: number;
  readonly activeSheetIndex: number;
  readonly sheetPrefix: string;
  readonly compact?: boolean;
  readonly miniSheetRef?: RefObject<HTMLDivElement | null>;
  readonly onSelectSheet?: (sheetId: string) => void;
  readonly sheets?: readonly SheetPageRecord[];
  readonly onCreateSheet?: () => void;
}

export function MiniSheetPreview({
  sheet,
  paperUsedPct,
  paperUsedLabel,
  sheetCount,
  activeSheetIndex,
  sheetPrefix,
  compact = false,
  miniSheetRef,
  onSelectSheet,
  sheets,
  onCreateSheet,
}: MiniSheetPreviewProps) {
  const dims = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
  const thumbHeight = compact ? 38 : 52;
  const thumbWidth = Math.max(24, Math.round((dims.widthMm / dims.heightMm) * thumbHeight));

  return (
    <div
      ref={miniSheetRef}
      data-testid="mini-sheet-preview"
      className="flex items-center justify-between gap-2.5 w-full"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {/* Invariant white paper miniature preview */}
        <div
          className="shrink-0 rounded-[6px] border border-[var(--color-paper-border)] shadow-[var(--shadow-subtle)] overflow-hidden"
          style={{
            width: `${thumbWidth}px`,
            height: `${thumbHeight}px`,
            backgroundColor: 'var(--color-paper)',
          }}
          aria-hidden="true"
        >
          <svg
            width={thumbWidth}
            height={thumbHeight}
            viewBox={`0 0 ${dims.widthMm} ${dims.heightMm}`}
            className="block w-full h-full"
          >
            <rect x={0} y={0} width={dims.widthMm} height={dims.heightMm} fill="var(--color-paper)" />
            {(sheet.usedAreas ?? []).map((u) => (
              <rect
                key={u.id}
                x={u.xMm}
                y={u.yMm}
                width={u.widthMm}
                height={u.heightMm}
                fill="var(--color-cut-guide)"
                fillOpacity={0.28}
              />
            ))}
            {sheet.placements.map((p) => (
              <g
                key={p.id}
                transform={`translate(${p.xMm + p.widthMm / 2} ${p.yMm + p.heightMm / 2}) rotate(${p.rotationDeg})`}
              >
                <rect
                  x={-p.widthMm / 2}
                  y={-p.heightMm / 2}
                  width={p.widthMm}
                  height={p.heightMm}
                  rx={3}
                  fill="var(--color-accent-soft)"
                  stroke="var(--color-primary)"
                  strokeWidth={2}
                />
              </g>
            ))}
          </svg>
        </div>

        <div className="min-w-0 flex flex-col">
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[var(--color-text)] tabular-nums">
            <span className="truncate">{paperUsedLabel}:</span>
            <span className="text-[var(--color-primary)] shrink-0">{paperUsedPct}%</span>
          </div>
          <span className="text-xs text-[var(--color-text-muted)] tabular-nums truncate">
            {sheetPrefix} {activeSheetIndex + 1}/{sheetCount} · {sheet.paperSize}
          </span>
        </div>
      </div>

      {sheets && onSelectSheet && (
        <div className="flex items-center gap-1 overflow-x-auto max-w-[180px] shrink-0">
          {sheets.map((s, idx) => {
            const active = s.id === sheet.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectSheet(s.id);
                }}
                aria-pressed={active}
                className={`min-h-[44px] min-w-[44px] px-2 rounded-[10px] text-xs font-semibold tabular-nums cursor-pointer active:scale-95 transition-[color,background-color,transform] ${
                  active
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                    : 'bg-[var(--color-surface-2)] text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)]'
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
          {onCreateSheet && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateSheet();
              }}
              aria-label="+"
              className="min-h-[44px] min-w-[44px] rounded-[10px] border border-dashed border-[var(--color-border)] text-xs font-semibold text-[var(--color-text)]/80 hover:text-[var(--color-primary)] hover:border-[var(--color-primary)] active:scale-95 cursor-pointer transition-[color,border-color,transform]"
            >
              +
            </button>
          )}
        </div>
      )}
    </div>
  );
}
