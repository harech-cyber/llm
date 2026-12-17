import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { useStudioStore } from '../store/studioStore';
import { BlobImage } from './BlobImage';
import { useToast } from './ToastContext';
import {
  Button,
  EmptyState,
  IconClose,
  IconLibrary,
  IconPlus,
  IconSearch,
  IconTrash,
} from './ui';

interface MyStickersDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function MyStickersDrawer({ open, onClose }: MyStickersDrawerProps) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const stickers = useStudioStore((s) => s.stickers);
  const addInboxItemToSheet = useStudioStore((s) => s.addInboxItemToSheet);
  const removeInboxItem = useStudioStore((s) => s.removeInboxItem);

  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...stickers].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter((s) => s.name.toLowerCase().includes(q));
  }, [stickers, query]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.studio.libraryTitle}
      data-testid="my-stickers-drawer"
      className="fixed inset-0 z-50 flex justify-end bg-[var(--color-scrim)] backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="animate-drawer-enter w-full max-w-md h-full bg-[var(--color-surface)] border-s border-[var(--color-border)] shadow-[var(--shadow-elevated)] flex flex-col">
        <div className="pt-safe border-b border-[var(--color-border)] shrink-0">
          <div className="px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-10 h-10 rounded-[14px] bg-[var(--color-accent-soft)] text-[var(--color-primary)] inline-flex items-center justify-center shrink-0">
              <IconLibrary size={20} />
            </span>
            <div className="min-w-0">
              <h2 className="font-heading text-base font-bold text-[var(--color-text)] truncate">
                {t.studio.libraryTitle}
              </h2>
              <p className="text-xs text-[var(--color-text-muted)] tabular-nums">
                {stickers.length}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t.studio.closeDialog}
            data-testid="library-drawer-close"
            className="touch-target inline-flex items-center justify-center rounded-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 cursor-pointer transition-[color,background-color,transform]"
          >
            <IconClose size={20} />
          </button>
          </div>
        </div>

        {/* Search */}
        <div className="px-4 py-3 border-b border-[var(--color-border)] shrink-0">
          <div className="relative flex items-center">
            <IconSearch
              size={16}
              className="text-[var(--color-text-muted)] absolute start-3 pointer-events-none"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.studio.librarySearchPlaceholder}
              data-testid="library-search-input"
              className="min-h-[44px] w-full ps-9 pe-11 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)]"
            />
            {query.trim().length > 0 && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={t.studio.closeDialog}
                className="touch-target absolute end-0 inline-flex items-center justify-center rounded-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] active:scale-95 cursor-pointer transition-[color,transform]"
              >
                <IconClose size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Saved Cutouts & Labels Grid */}
        <div className="flex-1 overflow-y-auto p-4 pb-safe">
          {filtered.length === 0 ? (
            <EmptyState
              illustration="library"
              title={t.studio.libraryTitle}
              description={t.studio.libraryEmptyHint}
            />
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {filtered.map((stk) => (
                <div
                  key={stk.id}
                  data-testid={`library-item-${stk.inboxId}`}
                  className="rounded-[20px] border border-[var(--color-border)] bg-[var(--color-bg)] p-2.5 flex flex-col gap-2"
                >
                  <div className="h-28 rounded-[14px] cutout-checkerboard border border-[var(--color-border)]/70 p-2 flex items-center justify-center overflow-hidden">
                    <BlobImage
                      blob={stk.thumbnailBlob}
                      alt={stk.name}
                      className="max-w-full max-h-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--color-text)] truncate">
                      {stk.name}
                    </p>
                    <p
                      className="text-[11px] text-[var(--color-text-muted)] tabular-nums"
                      dir="ltr"
                    >
                      {stk.widthMm} × {stk.heightMm} {t.studio.mmUnit}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="primary"
                      size="sm"
                      fullWidth
                      icon={<IconPlus size={14} />}
                      onClick={() => {
                        addInboxItemToSheet(stk.inboxId, {
                          switchToSheet: true,
                          sheetPrefix: t.studio.sheetPrefix,
                        });
                        showToast(t.system.addedToSheetNotice, 'success');
                        onClose();
                      }}
                      data-testid={`library-add-${stk.inboxId}`}
                    >
                      {t.studio.libraryAddToSheet}
                    </Button>
                    <button
                      type="button"
                      onClick={() => void removeInboxItem(stk.inboxId)}
                      aria-label={`${t.studio.deleteAction}: ${stk.name}`}
                      data-testid={`library-delete-${stk.inboxId}`}
                      className="min-h-[44px] min-w-[44px] rounded-[10px] border border-[var(--color-danger)] bg-[var(--color-surface)] hover:bg-[var(--color-danger-soft)] active:scale-95 text-[var(--color-danger)] inline-flex items-center justify-center cursor-pointer transition-[background-color,transform]"
                    >
                      <IconTrash size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
