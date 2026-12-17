import { useMemo, useRef, type ChangeEvent, type RefObject } from 'react';
import type { InboxItemState, InboxRecord, StickerRecord } from '../db/models';
import { useI18n } from '../i18n/I18nContext';
import type { StudioTab } from '../i18n/types';
import { BlobImage } from './BlobImage';
import { IconCamera, IconClose, IconGallery, IconPlus } from './ui';

interface ImageStripProps {
  readonly items: readonly InboxRecord[];
  readonly stickers?: readonly StickerRecord[];
  readonly selectedId: string | null;
  readonly activeTab: StudioTab;
  readonly layout?: 'horizontal' | 'vertical';
  readonly galleryInputRef?: RefObject<HTMLInputElement | null>;
  readonly cameraInputRef?: RefObject<HTMLInputElement | null>;
  readonly onSelect: (id: string) => void;
  readonly onAddToSheet: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onAddFiles: (files: FileList | File[]) => void;
}

function getStateLabel(state: InboxItemState, t: ReturnType<typeof useI18n>['t']): string {
  switch (state) {
    case 'processing':
      return t.studio.stateProcessing;
    case 'cutout_done':
      return t.studio.stateCutoutDone;
    case 'error':
      return t.studio.stateError;
    case 'ready':
    default:
      return t.studio.stateReady;
  }
}

function getStateDotColor(state: InboxItemState): string {
  switch (state) {
    case 'cutout_done':
      return 'bg-[var(--color-success)]';
    case 'processing':
      return 'bg-[var(--color-warn)] animate-pulse';
    case 'error':
      return 'bg-[var(--color-danger)]';
    case 'ready':
    default:
      return 'bg-[var(--color-primary)]';
  }
}

export function ImageStrip({
  items,
  stickers = [],
  selectedId,
  activeTab,
  layout = 'horizontal',
  galleryInputRef: externalGalleryRef,
  cameraInputRef: externalCameraRef,
  onSelect,
  onAddToSheet,
  onRemove,
  onAddFiles,
}: ImageStripProps) {
  const { t } = useI18n();
  const internalGalleryRef = useRef<HTMLInputElement | null>(null);
  const internalCameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = externalGalleryRef ?? internalGalleryRef;
  const cameraRef = externalCameraRef ?? internalCameraRef;

  const stickerThumbMap = useMemo(() => {
    const map = new Map<string, Blob>();
    for (const sticker of stickers) {
      map.set(sticker.inboxId, sticker.thumbnailBlob);
    }
    return map;
  }, [stickers]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onAddFiles(files);
    }
    e.target.value = '';
  };

  const fileInputs = (
    <>
      <input
        ref={galleryRef}
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileChange}
        data-testid="gallery-file-input"
        className="sr-only"
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileChange}
        data-testid="camera-file-input"
        className="sr-only"
      />
    </>
  );

  if (layout === 'vertical') {
    return (
      <aside
        aria-label={t.studio.imageStripLabel}
        data-testid="image-strip"
        className="w-[104px] shrink-0 h-full bg-[var(--color-surface)] border-e border-[var(--color-border)] p-2.5 flex flex-col gap-2.5 overflow-hidden"
      >
        {fileInputs}

        {/* Vertical Add Triggers */}
        <div className="flex flex-col gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => galleryRef.current?.click()}
            data-testid="add-gallery-button"
            title={t.studio.addFromGallery}
            className="touch-target w-full px-2 py-2 rounded-[14px] bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] active:scale-[0.97] text-[var(--color-on-primary)] text-[11px] font-semibold inline-flex flex-col items-center justify-center gap-1 transition-[background-color,transform] cursor-pointer"
          >
            <IconGallery size={17} />
            <span className="truncate max-w-full leading-tight">{t.studio.addFromGallery}</span>
          </button>

          <button
            type="button"
            onClick={() => cameraRef.current?.click()}
            data-testid="add-camera-button"
            title={t.studio.addFromCamera}
            className="touch-target w-full px-2 py-2 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] hover:border-[var(--color-primary)] active:scale-[0.97] text-[var(--color-text)] text-[11px] font-medium inline-flex flex-col items-center justify-center gap-1 transition-[border-color,transform] cursor-pointer"
          >
            <IconCamera size={17} />
            <span className="truncate max-w-full leading-tight">{t.studio.addFromCamera}</span>
          </button>
        </div>

        <span className="h-px w-full bg-[var(--color-border)] shrink-0" aria-hidden="true" />

        {items.length === 0 ? (
          <p className="text-[11px] text-[var(--color-text-muted)] text-center leading-relaxed px-1">
            {t.studio.pasteReadyHint}
          </p>
        ) : (
          <div
            role="list"
            className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center gap-2.5 pe-0.5"
          >
            {items.map((item) => {
              const isSelected = item.id === selectedId;
              const stateText = getStateLabel(item.state, t);
              const dotClass = getStateDotColor(item.state);
              const canAdd = item.state === 'ready' || item.state === 'cutout_done';

              return (
                <div
                  key={item.id}
                  role="listitem"
                  data-testid={`strip-item-${item.id}`}
                  data-state={item.state}
                  className={`relative w-full shrink-0 rounded-[14px] border p-1.5 flex flex-col items-center gap-1 transition-colors ${
                    isSelected && activeTab === 'cutout'
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)]'
                      : 'border-[var(--color-border)] bg-[var(--color-bg)] hover:border-[var(--color-primary)]/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      activeTab === 'sheet' && canAdd ? onAddToSheet(item.id) : onSelect(item.id)
                    }
                    aria-pressed={activeTab === 'cutout' ? isSelected : undefined}
                    aria-label={`${item.name} — ${stateText}`}
                    data-testid={`strip-thumb-${item.id}`}
                    className="relative flex flex-col items-center gap-1 w-full cursor-pointer rounded-[10px]"
                  >
                    <div className="relative w-16 h-16 rounded-[10px] overflow-hidden border border-[var(--color-border)] cutout-checkerboard shrink-0">
                      <BlobImage
                        blob={stickerThumbMap.get(item.id) ?? item.thumbnailBlob ?? item.orientedBlob}
                        alt={item.name}
                        className="w-full h-full object-contain"
                      />
                      <span
                        title={stateText}
                        aria-hidden="true"
                        className={`absolute top-1 start-1 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--color-surface)] ${dotClass}`}
                      />
                    </div>
                    <span className="text-[11px] font-medium text-[var(--color-text)] truncate w-full text-center px-0.5">
                      {item.name}
                    </span>
                  </button>

                  <div className="flex items-center justify-center gap-1 w-full">
                    {canAdd && (
                      <button
                        type="button"
                        onClick={() => onAddToSheet(item.id)}
                        aria-label={`${t.studio.addToSheet}: ${item.name}`}
                        data-testid={`strip-add-sheet-${item.id}`}
                        className="min-h-[36px] flex-1 inline-flex items-center justify-center rounded-[8px] text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[background-color,transform] cursor-pointer"
                      >
                        <IconPlus size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemove(item.id)}
                      aria-label={`${t.studio.removeImage}: ${item.name}`}
                      data-testid={`strip-remove-${item.id}`}
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-[8px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </aside>
    );
  }

  return (
    <section
      aria-label={t.studio.imageStripLabel}
      data-testid="image-strip"
      className="shrink-0 bg-[var(--color-surface)] border-b border-[var(--color-border)] px-3 py-1.5"
    >
      {fileInputs}

      <div className="flex items-center gap-2 overflow-x-auto">
        {/* Input Triggers: Gallery & Camera */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => galleryRef.current?.click()}
            data-testid="add-gallery-button"
            className="touch-target inline-flex items-center gap-1.5 px-3 py-2 rounded-[12px] bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] active:scale-[0.97] text-[var(--color-on-primary)] text-xs font-semibold transition-[background-color,transform] cursor-pointer whitespace-nowrap shrink-0"
          >
            <IconGallery size={16} />
            <span>{t.studio.addFromGallery}</span>
          </button>

          <button
            type="button"
            onClick={() => cameraRef.current?.click()}
            data-testid="add-camera-button"
            aria-label={t.studio.addFromCamera}
            className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface-2)] hover:border-[var(--color-primary)] active:scale-[0.97] text-[var(--color-text)] text-xs font-medium transition-[border-color,transform] cursor-pointer whitespace-nowrap shrink-0"
          >
            <IconCamera size={16} />
            <span className="hidden sm:inline">{t.studio.addFromCamera}</span>
          </button>
        </div>

        <span className="h-7 w-px bg-[var(--color-border)] shrink-0" aria-hidden="true" />

        {items.length === 0 ? (
          <p className="text-xs text-[var(--color-text-muted)] whitespace-nowrap">
            {t.studio.pasteReadyHint}
          </p>
        ) : (
          <div role="list" className="flex items-center gap-2">
            {items.map((item) => {
              const isSelected = item.id === selectedId;
              const stateText = getStateLabel(item.state, t);
              const dotClass = getStateDotColor(item.state);
              const canAdd = item.state === 'ready' || item.state === 'cutout_done';

              return (
                <div
                  key={item.id}
                  role="listitem"
                  data-testid={`strip-item-${item.id}`}
                  data-state={item.state}
                  className={`relative shrink-0 flex items-center gap-1 p-1 rounded-[12px] border transition-colors ${
                    isSelected && activeTab === 'cutout'
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)]'
                      : 'border-[var(--color-border)] bg-[var(--color-bg)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      activeTab === 'sheet' && canAdd ? onAddToSheet(item.id) : onSelect(item.id)
                    }
                    aria-pressed={activeTab === 'cutout' ? isSelected : undefined}
                    aria-label={`${item.name} — ${stateText}`}
                    data-testid={`strip-thumb-${item.id}`}
                    className="relative flex items-center text-start cursor-pointer rounded-[10px]"
                  >
                    <div className="relative w-14 h-14 rounded-[9px] overflow-hidden border border-[var(--color-border)] cutout-checkerboard shrink-0">
                      <BlobImage
                        blob={stickerThumbMap.get(item.id) ?? item.thumbnailBlob ?? item.orientedBlob}
                        alt={item.name}
                        className="w-full h-full object-contain"
                      />
                      <span
                        title={stateText}
                        aria-hidden="true"
                        className={`absolute top-1 start-1 w-2 h-2 rounded-full ring-2 ring-[var(--color-surface)] ${dotClass}`}
                      />
                    </div>
                  </button>

                  <div className="flex flex-col gap-0.5">
                    {canAdd && (
                      <button
                        type="button"
                        onClick={() => onAddToSheet(item.id)}
                        aria-label={`${t.studio.addToSheet}: ${item.name}`}
                        data-testid={`strip-add-sheet-${item.id}`}
                        className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-[8px] text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[background-color,transform] cursor-pointer"
                      >
                        <IconPlus size={14} />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemove(item.id)}
                      aria-label={`${t.studio.removeImage}: ${item.name}`}
                      data-testid={`strip-remove-${item.id}`}
                      className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-[8px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
