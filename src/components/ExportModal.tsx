import { useEffect, useMemo, useState } from 'react';
import type { InboxRecord, SheetPageRecord, StickerRecord } from '../db/models';
import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { detectIsPhoneClient } from '../utils/cutoutMask';
import {
  canSupportWebShare,
  generateCalibrationExport,
  generateMultiPagePdfExport,
  generateSinglePagePngExport,
  generateZipAllPagesExport,
  triggerBlobDownload,
  tryWebShareFile,
  type ExportResult,
} from '../utils/exportPipeline';
import {
  EXPORT_DPI_OPTIONS,
  estimateExportSize,
  type ExportDpi,
} from '../utils/printExport';
import { useToast } from './ToastContext';
import {
  Button,
  IconDownload,
  ModalShell,
  ProgressBar,
  SegmentedControl,
  Switch,
} from './ui';

interface ExportModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly sheets: readonly SheetPageRecord[];
  readonly activeSheetId: string;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
}

type MainExportFormat = 'pdf' | 'png-page' | 'zip-all';

export function ExportModal({
  open,
  onClose,
  sheets,
  activeSheetId,
  inboxItems,
  stickers,
}: ExportModalProps) {
  const { locale, t } = useI18n();
  const ui = getUiCopy(locale);
  const { showToast } = useToast();

  const [dpi, setDpi] = useState<ExportDpi>(300);
  const [format, setFormat] = useState<MainExportFormat>('pdf');
  const [transparentBackground, setTransparentBackground] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isPhone = useMemo(() => detectIsPhoneClient(), []);
  const webShareAvailable = useMemo(() => canSupportWebShare(), []);

  const activeSheetIndex = useMemo(() => {
    const idx = sheets.findIndex((s) => s.id === activeSheetId);
    return idx >= 0 ? idx : 0;
  }, [sheets, activeSheetId]);

  const activeSheet = sheets[activeSheetIndex] ?? sheets[0];

  const totalPlacements = useMemo(
    () => sheets.reduce((sum, s) => sum + s.placements.length, 0),
    [sheets],
  );
  const activePlacements = activeSheet?.placements.length ?? 0;

  const estimates = useMemo(
    () => ({
      pdf: estimateExportSize({ format: 'pdf', sheets, activeSheet, dpi, isPhone }),
      'png-page': estimateExportSize({ format: 'png-page', sheets, activeSheet, dpi, isPhone }),
      'zip-all': estimateExportSize({ format: 'zip-all', sheets, activeSheet, dpi, isPhone }),
      'calibration-pdf': estimateExportSize({
        format: 'calibration-pdf',
        sheets,
        activeSheet,
        dpi,
        isPhone,
      }),
      'calibration-png': estimateExportSize({
        format: 'calibration-png',
        sheets,
        activeSheet,
        dpi,
        isPhone,
      }),
    }),
    [sheets, activeSheet, dpi, isPhone],
  );

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
    }
  }, [open]);

  const canRunMainExport =
    format === 'png-page' ? activePlacements > 0 : totalPlacements > 0;

  const buildMainExport = async (): Promise<ExportResult> => {
    if (format === 'pdf') {
      return generateMultiPagePdfExport({
        sheets,
        inboxItems,
        stickers,
        dpi,
        onProgress: setProgressPct,
      });
    }
    if (format === 'png-page' && activeSheet) {
      return generateSinglePagePngExport({
        sheet: activeSheet,
        pageNumber: activeSheetIndex + 1,
        inboxItems,
        stickers,
        dpi,
        transparentBackground,
        onProgress: setProgressPct,
      });
    }
    return generateZipAllPagesExport({
      sheets,
      inboxItems,
      stickers,
      dpi,
      transparentBackground,
      onProgress: setProgressPct,
    });
  };

  const handleDownloadMain = async () => {
    if (!canRunMainExport || isExporting) return;
    setErrorMsg(null);
    setIsExporting(true);
    setProgressPct(5);
    try {
      const result = await buildMainExport();
      triggerBlobDownload(result.blob, result.filename);
      showToast(t.system.exportSuccessNotice, 'success');
    } catch (err) {
      console.error('Export failed:', err);
      setErrorMsg(t.system.exportErrorNotice);
      showToast(t.system.exportErrorNotice, 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleShareMain = async () => {
    if (!canRunMainExport || isExporting) return;
    setErrorMsg(null);
    setIsExporting(true);
    setProgressPct(5);
    try {
      const result = await buildMainExport();
      const shareOutcome = await tryWebShareFile(
        result.blob,
        result.filename,
        t.studio.exportModalTitle,
      );
      if (shareOutcome === 'shared') {
        showToast(t.system.exportSharedNotice, 'success');
      } else if (shareOutcome === 'unsupported') {
        triggerBlobDownload(result.blob, result.filename);
        showToast(t.system.exportSuccessNotice, 'success');
      }
    } catch (err) {
      console.error('Share export failed:', err);
      setErrorMsg(t.system.exportErrorNotice);
      showToast(t.system.exportErrorNotice, 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCalibrationExport = async (calFormat: 'calibration-pdf' | 'calibration-png') => {
    if (isExporting) return;
    setErrorMsg(null);
    setIsExporting(true);
    setProgressPct(25);
    try {
      const result = await generateCalibrationExport({
        sheet: activeSheet,
        format: calFormat,
        dpi,
      });
      setProgressPct(100);
      triggerBlobDownload(result.blob, result.filename);
      showToast(t.system.exportSuccessNotice, 'success');
    } catch (err) {
      console.error('Calibration export failed:', err);
      setErrorMsg(t.system.exportErrorNotice);
      showToast(t.system.exportErrorNotice, 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const selectedEstimate = estimates[format];

  const dpiOptions = useMemo(
    () =>
      EXPORT_DPI_OPTIONS.map((option) => ({
        id: String(option),
        label: `${option} DPI`,
        testId: `export-dpi-${option}`,
      })),
    [],
  );

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={t.studio.exportModalTitle}
      subtitle={t.studio.exportModalSubtitle}
      icon={<IconDownload size={20} />}
      closeLabel={t.studio.closeDialog}
      maxWidthClass="sm:max-w-lg"
      busy={isExporting}
      testId="export-modal"
      closeTestId="export-modal-close"
      titleId="export-modal-title"
      footer={
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between text-xs text-[var(--color-text-muted)]">
            <span>{t.studio.exportEstimatedSizeLabel}</span>
            <span
              dir="ltr"
              data-testid="export-selected-estimate"
              className="font-bold tabular-nums text-[var(--color-text)]"
            >
              {selectedEstimate.formatted} · {dpi} DPI
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              fullWidth
              loading={isExporting}
              disabled={!canRunMainExport || isExporting}
              onClick={() => void handleDownloadMain()}
              icon={<IconDownload size={17} />}
              data-testid="export-download-button"
            >
              {isExporting ? t.studio.exportInProgress : t.studio.exportDownloadAction}
            </Button>

            {webShareAvailable && (
              <Button
                variant="secondary"
                disabled={!canRunMainExport || isExporting}
                onClick={() => void handleShareMain()}
                data-testid="export-share-button"
                className="bg-[var(--color-slate)] hover:bg-[var(--color-slate-hover)] text-[var(--color-on-slate)] border-transparent shrink-0"
              >
                {t.studio.exportShareAction}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        {/* DPI Selector */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--color-text)]">
              {t.studio.exportDpiLabel}
            </span>
            <span className="text-[11px] text-[var(--color-text-muted)]">
              {t.studio.exportDpiDefaultHint}
            </span>
          </div>
          <SegmentedControl<string>
            ariaLabel={t.studio.exportDpiLabel}
            value={String(dpi)}
            onChange={(val) => {
              if (!isExporting) setDpi(Number.parseInt(val, 10) as ExportDpi);
            }}
            options={dpiOptions}
          />
        </div>

        {/* Export Format Options */}
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-[var(--color-text)]">
            {t.studio.exportFormatLabel}
          </span>

          <div
            role="radiogroup"
            aria-label={t.studio.exportFormatLabel}
            className="flex flex-col gap-2"
          >
            {(
              [
                {
                  id: 'pdf' as const,
                  title: t.studio.exportFormatPdfTitle,
                  desc: t.studio.exportFormatPdfDesc,
                  est: estimates.pdf,
                },
                {
                  id: 'png-page' as const,
                  title: t.studio.exportFormatPngTitle,
                  desc: t.studio.exportFormatPngDesc,
                  est: estimates['png-page'],
                },
                {
                  id: 'zip-all' as const,
                  title: t.studio.exportFormatZipTitle,
                  desc: t.studio.exportFormatZipDesc,
                  est: estimates['zip-all'],
                },
              ] as const
            ).map((item) => {
              const selected = format === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isExporting}
                  onClick={() => {
                    setFormat(item.id);
                    if (item.id === 'pdf' && transparentBackground) {
                      setTransparentBackground(false);
                    }
                  }}
                  data-testid={`export-format-${item.id}`}
                  className={`w-full min-h-[56px] p-3.5 rounded-[14px] border text-start flex items-start justify-between gap-3 active:scale-[0.98] transition-[color,background-color,border-color,transform] cursor-pointer disabled:opacity-50 disabled:pointer-events-none ${
                    selected
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)]'
                      : 'border-[var(--color-border)] bg-[var(--color-bg)] hover:border-[var(--color-primary)]/60'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--color-text)]">
                      {item.title}
                    </div>
                    <div className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-snug">
                      {item.desc}
                    </div>
                  </div>
                  <span
                    dir="ltr"
                    data-testid={`export-estimate-${item.id}`}
                    className="shrink-0 text-xs font-bold tabular-nums text-[var(--color-primary)] bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[10px] px-2 py-1"
                  >
                    {item.est.formatted}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Transparent Sheet Option */}
        <div className="flex flex-col gap-1.5">
          <Switch
            checked={transparentBackground}
            disabled={isExporting}
            onChange={(next) => {
              setTransparentBackground(next);
              if (next && format === 'pdf') {
                setFormat(sheets.length > 1 ? 'zip-all' : 'png-page');
              }
            }}
            label={ui.transparentBgLabel}
            description={ui.transparentBgHint}
            testId="export-transparent-bg-toggle"
          />
          <p className="text-[11px] text-[var(--color-text-muted)] px-1 leading-snug">
            {ui.transparentBgHint}
          </p>
        </div>

        {!canRunMainExport && (
          <div
            role="status"
            data-testid="export-empty-warning"
            className="rounded-[14px] border border-[var(--color-warn-border)] bg-[var(--color-warn-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-text)]"
          >
            {t.studio.exportEmptySheetWarning}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            data-testid="export-error-banner"
            className="rounded-[14px] border border-[var(--color-danger)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--color-danger)]"
          >
            {errorMsg}
          </div>
        )}

        {isExporting && (
          <div
            data-testid="export-progress-panel"
            className="rounded-[14px] border border-[var(--color-primary)]/35 bg-[var(--color-bg)] p-3"
          >
            <ProgressBar
              value={progressPct}
              label={t.studio.exportInProgress}
              testId="export-progress-bar"
            />
          </div>
        )}

        {/* Printer Calibration Page */}
        <section
          aria-label={t.studio.calibrationSectionTitle}
          className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-bg)] p-4 flex flex-col gap-3"
        >
          <div>
            <h3 className="text-xs sm:text-sm font-semibold text-[var(--color-text)]">
              {t.studio.calibrationSectionTitle}
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-snug">
              {t.studio.calibrationSectionDesc}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleCalibrationExport('calibration-pdf')}
              data-testid="export-calibration-pdf"
              className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none text-xs font-semibold text-[var(--color-text)] transition-[border-color,transform] cursor-pointer flex items-center justify-between gap-2"
            >
              <span className="truncate">{t.studio.calibrationPdfAction}</span>
              <span
                dir="ltr"
                className="text-[11px] tabular-nums text-[var(--color-text-muted)] shrink-0"
              >
                {estimates['calibration-pdf'].formatted}
              </span>
            </button>
            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleCalibrationExport('calibration-png')}
              data-testid="export-calibration-png"
              className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none text-xs font-semibold text-[var(--color-text)] transition-[border-color,transform] cursor-pointer flex items-center justify-between gap-2"
            >
              <span className="truncate">{t.studio.calibrationPngAction}</span>
              <span
                dir="ltr"
                className="text-[11px] tabular-nums text-[var(--color-text-muted)] shrink-0"
              >
                {estimates['calibration-png'].formatted}
              </span>
            </button>
          </div>
        </section>
      </div>
    </ModalShell>
  );
}
