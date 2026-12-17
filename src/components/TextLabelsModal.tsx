import { useMemo, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { useStudioStore } from '../store/studioStore';
import {
  LABEL_FONT_OPTIONS,
  generateNumberSequence,
  isArabicText,
  parseLabelLines,
  renderTextLabelAsset,
  type LabelFontId,
  type LabelStylePreset,
} from '../utils/textLabelGenerator';
import { useToast } from './ToastContext';
import {
  Button,
  IconLabels,
  ModalShell,
  SegmentedControl,
  Slider,
  Switch,
} from './ui';

interface TextLabelsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

const TEXT_COLOR_SWATCHES = ['#0F172A', '#FFFFFF', '#0D9488', '#DC2626', '#1D4ED8', '#7C2D12'];
const BG_COLOR_SWATCHES = ['#CCFBF1', '#FEF3C7', '#DBEAFE', '#FCE7F3', '#0F172A', '#0D9488'];

export function TextLabelsModal({ open, onClose }: TextLabelsModalProps) {
  const { t, locale: lang } = useI18n();
  const { showToast } = useToast();
  const addGeneratedLabels = useStudioStore((s) => s.addGeneratedLabels);

  const [mode, setMode] = useState<'names' | 'numbers'>('names');
  const [namesInput, setNamesInput] = useState<string>(() =>
    lang === 'ar' ? 'سارة\nعمر\nليلى' : 'Sarah\nOmar\nLayla',
  );
  const [prefix, setPrefix] = useState<string>('#');
  const [suffix, setSuffix] = useState<string>('');
  const [startNum, setStartNum] = useState<number>(1);
  const [endNum, setEndNum] = useState<number>(10);
  const [stepNum, setStepNum] = useState<number>(1);
  const [padWidth, setPadWidth] = useState<number>(3);

  const [fontId, setFontId] = useState<LabelFontId>(lang === 'ar' ? 'cairo' : 'jakarta');
  const [stylePreset, setStylePreset] = useState<LabelStylePreset>('pill');
  const [textColor, setTextColor] = useState<string>('#0F172A');
  const [bgColor, setBgColor] = useState<string>('#CCFBF1');
  const [heightMm, setHeightMm] = useState<number>(22);
  const [addToSheet, setAddToSheet] = useState<boolean>(true);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);

  const labelsList = useMemo(() => {
    if (mode === 'names') {
      return parseLabelLines(namesInput);
    }
    return generateNumberSequence({
      prefix,
      suffix,
      start: startNum,
      end: endNum,
      step: stepNum,
      padWidth,
    });
  }, [mode, namesInput, prefix, suffix, startNum, endNum, stepNum, padWidth]);

  const fontMeta = LABEL_FONT_OPTIONS.find((f) => f.id === fontId) ?? LABEL_FONT_OPTIONS[0];
  const sampleText = labelsList[0] ?? (lang === 'ar' ? 'ملصق' : 'Label');

  const handleGenerate = async () => {
    if (labelsList.length === 0 || isGenerating) return;
    setIsGenerating(true);
    try {
      const assets = [];
      for (const text of labelsList) {
        const asset = await renderTextLabelAsset(text, {
          fontId,
          stylePreset,
          textColor,
          bgColor,
          heightMm,
        });
        assets.push(asset);
      }
      await addGeneratedLabels({
        assets,
        addToSheet,
        sheetPrefix: t.studio.sheetPrefix,
      });
      showToast(t.system.labelsGeneratedNotice, 'success');
      onClose();
    } catch {
      showToast(t.system.importErrorNotice, 'error');
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={t.studio.textLabelsTitle}
      subtitle={`${labelsList.length} / 100`}
      icon={<IconLabels size={20} />}
      closeLabel={t.studio.closeDialog}
      maxWidthClass="sm:max-w-xl"
      busy={isGenerating}
      testId="text-labels-modal"
      closeTestId="text-labels-close"
      footer={
        <div className="flex items-center justify-end gap-2.5">
          <Button variant="secondary" onClick={onClose} disabled={isGenerating}>
            {t.studio.closeDialog}
          </Button>
          <Button
            variant="primary"
            loading={isGenerating}
            disabled={labelsList.length === 0 || isGenerating}
            onClick={() => void handleGenerate()}
            data-testid="labels-generate-button"
          >
            {t.studio.textLabelsGenerateAction} ({labelsList.length})
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Live Specimen Preview */}
        <div className="rounded-[14px] border border-[var(--color-border)] cutout-checkerboard py-5 px-4 flex items-center justify-center">
          <span
            dir={isArabicText(sampleText) ? 'rtl' : 'ltr'}
            style={{
              fontFamily: fontMeta.cssFamily,
              fontWeight: fontMeta.weight,
              color: textColor,
              backgroundColor:
                stylePreset === 'pill' || stylePreset === 'rounded-card'
                  ? bgColor
                  : stylePreset === 'outline'
                    ? 'var(--color-paper)'
                    : 'transparent',
              borderRadius:
                stylePreset === 'pill' ? '9999px' : stylePreset === 'text-only' ? '0' : '12px',
              border:
                stylePreset === 'outline'
                  ? `2.5px solid ${textColor}`
                  : stylePreset === 'text-only'
                    ? 'none'
                    : '1px solid var(--color-border)',
            }}
            data-testid="text-labels-live-preview"
            className="px-5 py-2 text-lg leading-tight shadow-[var(--shadow-subtle)] max-w-full truncate"
          >
            {sampleText}
          </span>
        </div>

        {/* Mode Switch */}
        <SegmentedControl<'names' | 'numbers'>
          ariaLabel={t.studio.textLabelsTitle}
          value={mode}
          onChange={setMode}
          options={[
            {
              id: 'names',
              label: t.studio.textLabelsModeNames,
              testId: 'labels-mode-names',
            },
            {
              id: 'numbers',
              label: t.studio.textLabelsModeNumbers,
              testId: 'labels-mode-numbers',
            },
          ]}
        />

        {mode === 'names' ? (
          <textarea
            rows={4}
            value={namesInput}
            onChange={(e) => setNamesInput(e.target.value)}
            placeholder={t.studio.textLabelsInputPlaceholder}
            data-testid="labels-names-textarea"
            className="w-full p-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)]"
          />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsPrefixLabel}</span>
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                data-testid="labels-prefix-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsSuffixLabel}</span>
              <input
                type="text"
                value={suffix}
                onChange={(e) => setSuffix(e.target.value)}
                data-testid="labels-suffix-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsPadLabel}</span>
              <input
                type="number"
                min={0}
                max={6}
                value={padWidth}
                onChange={(e) => setPadWidth(Number.parseInt(e.target.value || '0', 10))}
                data-testid="labels-pad-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)] tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsStartLabel}</span>
              <input
                type="number"
                value={startNum}
                onChange={(e) => setStartNum(Number.parseInt(e.target.value || '1', 10))}
                data-testid="labels-start-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)] tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsEndLabel}</span>
              <input
                type="number"
                value={endNum}
                onChange={(e) => setEndNum(Number.parseInt(e.target.value || '10', 10))}
                data-testid="labels-end-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)] tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
              <span>{t.studio.textLabelsStepLabel}</span>
              <input
                type="number"
                min={1}
                value={stepNum}
                onChange={(e) => setStepNum(Number.parseInt(e.target.value || '1', 10))}
                data-testid="labels-step-input"
                className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm text-[var(--color-text)] tabular-nums"
              />
            </label>
          </div>
        )}

        {/* Font & Style */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
            <span>{t.studio.textLabelsFontLabel}</span>
            <select
              value={fontId}
              onChange={(e) => setFontId(e.target.value as LabelFontId)}
              data-testid="labels-font-select"
              className="min-h-[44px] px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-xs font-semibold text-[var(--color-text)]"
            >
              {LABEL_FONT_OPTIONS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
            <span>{t.studio.textLabelsStyleLabel}</span>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'pill', label: t.studio.textLabelsStylePill },
                  { id: 'rounded-card', label: t.studio.textLabelsStyleCard },
                  { id: 'outline', label: t.studio.textLabelsStyleOutline },
                  { id: 'text-only', label: t.studio.textLabelsStyleText },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStylePreset(st.id)}
                  aria-pressed={stylePreset === st.id}
                  data-testid={`labels-style-${st.id}`}
                  className={`min-h-[44px] px-1.5 rounded-[10px] border text-[11px] font-semibold active:scale-[0.97] transition-[color,background-color,border-color,transform] cursor-pointer truncate ${
                    stylePreset === st.id
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:border-[var(--color-primary)]/40'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Ink & Label Fill Swatches */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-[var(--color-text-muted)]">
              {t.studio.textLabelsTextColorLabel}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {TEXT_COLOR_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setTextColor(c)}
                  style={{ backgroundColor: c }}
                  aria-label={c}
                  aria-pressed={textColor === c}
                  className={`min-w-[44px] min-h-[44px] rounded-[10px] active:scale-95 transition-transform cursor-pointer ${
                    textColor === c
                      ? 'border-[3px] border-[var(--color-primary)] shadow-[var(--shadow-subtle)]'
                      : 'border border-[var(--color-border)] hover:border-[var(--color-primary)]/60'
                  }`}
                />
              ))}
              <input
                type="color"
                value={textColor}
                onChange={(e) => setTextColor(e.target.value)}
                className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] p-1 cursor-pointer"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-[var(--color-text-muted)]">
              {t.studio.textLabelsBgColorLabel}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {BG_COLOR_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setBgColor(c)}
                  style={{ backgroundColor: c }}
                  aria-label={c}
                  aria-pressed={bgColor === c}
                  className={`min-w-[44px] min-h-[44px] rounded-[10px] active:scale-95 transition-transform cursor-pointer ${
                    bgColor === c
                      ? 'border-[3px] border-[var(--color-primary)] shadow-[var(--shadow-subtle)]'
                      : 'border border-[var(--color-border)] hover:border-[var(--color-primary)]/60'
                  }`}
                />
              ))}
              <input
                type="color"
                value={bgColor}
                onChange={(e) => setBgColor(e.target.value)}
                className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] p-1 cursor-pointer"
              />
            </div>
          </div>
        </div>

        <Slider
          label={t.studio.textLabelsHeightMmLabel}
          value={heightMm}
          min={10}
          max={48}
          step={2}
          valueSuffix={t.studio.mmUnit}
          onChangeValue={setHeightMm}
        />

        <Switch
          checked={addToSheet}
          onChange={() => setAddToSheet((v) => !v)}
          label={t.studio.textLabelsAddToSheetCheck}
        />
      </div>
    </ModalShell>
  );
}
