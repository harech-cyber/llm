import { useRef, useState } from 'react';
import { BrandLogo } from '../components/BrandLogo';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { TemplatesModal } from '../components/TemplatesModal';
import { ThemeToggle } from '../components/ThemeToggle';
import { useToast } from '../components/ToastContext';
import {
  Button,
  IconBolt,
  IconChevronForward,
  IconHistory,
  IconProjects,
  IconScissors,
  IconSheet,
  IconUpload,
} from '../components/ui';
import { useI18n } from '../i18n/I18nContext';
import type { StudioIntent } from '../i18n/types';
import { getUiCopy } from '../i18n/uiCopy';
import { useStudioStore } from '../store/studioStore';

interface WelcomeScreenProps {
  readonly onOpenStudio: (intent: StudioIntent) => void;
}

interface WelcomeCardItem {
  readonly intent: StudioIntent;
  readonly title: string;
  readonly description: string;
  readonly meta?: string;
  readonly accent: 'primary' | 'neutral';
  readonly icon: 'scissors' | 'sheet' | 'bolt' | 'resume';
}

function CardIcon({
  kind,
  accent,
}: {
  readonly kind: WelcomeCardItem['icon'];
  readonly accent: 'primary' | 'neutral';
}) {
  const tone =
    accent === 'primary'
      ? 'bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
      : 'bg-[var(--color-surface-2)] text-[var(--color-text)]';

  return (
    <span
      className={`inline-flex items-center justify-center w-12 h-12 rounded-[14px] shrink-0 border border-[var(--color-border)]/60 ${tone}`}
      aria-hidden="true"
    >
      {kind === 'scissors' && <IconScissors size={22} />}
      {kind === 'sheet' && <IconSheet size={22} />}
      {kind === 'bolt' && <IconBolt size={22} />}
      {kind === 'resume' && <IconHistory size={22} />}
    </span>
  );
}

function WelcomeSheetIllustration() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 overflow-hidden"
    >
      <div className="max-w-5xl mx-auto relative h-full">
        {/* Faint A4 sheet illustration anchored softly at top-end */}
        <div
          className="welcome-bg-sheet hidden sm:block absolute -top-6 end-2 lg:end-0 w-[260px] h-[350px] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface)]/55 shadow-[var(--shadow-subtle)] p-5 opacity-60"
        >
          {/* Sheet registration header */}
          <div className="flex items-center justify-between mb-4">
            <span className="w-12 h-2 rounded-full bg-[var(--color-border)]" />
            <span className="w-6 h-2 rounded-full bg-[var(--color-primary)]/30" />
          </div>

          {/* Faint die-cut sticker outlines inside the sheet */}
          <div className="grid grid-cols-2 gap-3">
            <div className="welcome-bg-sticker h-24 rounded-[16px] border border-dashed border-[var(--color-cut-guide)] bg-[var(--color-accent-soft)]/50 flex items-center justify-center">
              <span className="w-11 h-11 rounded-full border-2 border-[var(--color-primary)]/35 bg-[var(--color-surface)]" />
            </div>
            <div
              className="welcome-bg-sticker h-24 rounded-[16px] border border-dashed border-[var(--color-cut-guide)] bg-[var(--color-surface-2)]/70 flex items-center justify-center"
              style={{ animationDelay: '1.2s' }}
            >
              <span className="w-10 h-12 rounded-[10px] border-2 border-[var(--color-border)] bg-[var(--color-surface)]" />
            </div>
            <div
              className="welcome-bg-sticker col-span-2 h-20 rounded-[16px] border border-dashed border-[var(--color-cut-guide)] bg-[var(--color-accent-soft)]/35 flex items-center justify-around px-4"
              style={{ animationDelay: '2.1s' }}
            >
              <span className="w-9 h-9 rounded-[10px] border-2 border-[var(--color-primary)]/30 bg-[var(--color-surface)]" />
              <span className="w-16 h-6 rounded-full border-2 border-[var(--color-border)] bg-[var(--color-surface)]" />
            </div>
            <div className="h-14 rounded-[14px] border border-dashed border-[var(--color-border)]" />
            <div className="h-14 rounded-[14px] border border-dashed border-[var(--color-border)]" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function WelcomeScreen({ onOpenStudio }: WelcomeScreenProps) {
  const { locale, t } = useI18n();
  const ui = getUiCopy(locale);
  const { showToast } = useToast();
  const savedCount = useStudioStore((s) => s.inboxItems.length);
  const importBackupZip = useStudioStore((s) => s.importBackupZip);
  const applyStarterTemplate = useStudioStore((s) => s.applyStarterTemplate);
  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const cards: readonly WelcomeCardItem[] = [
    {
      intent: 'cutout',
      title: t.welcome.cards.removeBackgroundTitle,
      description: t.welcome.cards.removeBackgroundDesc,
      accent: 'primary',
      icon: 'scissors',
    },
    {
      intent: 'sheet',
      title: t.welcome.cards.makeSheetTitle,
      description: t.welcome.cards.makeSheetDesc,
      accent: 'neutral',
      icon: 'sheet',
    },
    {
      intent: 'express',
      title: t.welcome.cards.expressModeTitle,
      description: t.welcome.cards.expressModeDesc,
      accent: 'primary',
      icon: 'bolt',
    },
    {
      intent: 'continue',
      title: t.welcome.cards.continueTitle,
      description: t.welcome.cards.continueDesc,
      meta: savedCount > 0 ? `${savedCount} · ${t.studio.photoCountSuffix}` : undefined,
      accent: 'neutral',
      icon: 'resume',
    },
  ];

  const handleTrySampleStickers = async () => {
    if (isLoadingSample) return;
    setIsLoadingSample(true);
    try {
      await applyStarterTemplate({ templateId: 'diecut-collector', lang: locale });
      showToast(t.system.templateAppliedNotice, 'success');
      onOpenStudio('sheet');
    } catch {
      showToast(t.system.importErrorNotice, 'error');
    } finally {
      setIsLoadingSample(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--color-bg)] text-[var(--color-text)] relative overflow-x-hidden">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 frosted-panel border-b border-[var(--color-border)] pt-safe">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <a
            href="#/welcome"
            className="touch-target inline-flex items-center rounded-[14px]"
          >
            <BrandLogo size="md" />
          </a>

          <div className="flex items-center gap-2.5 shrink-0">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative flex-1 flex flex-col justify-center max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-12 pb-safe">
        <WelcomeSheetIllustration />

        <section className="relative z-10 max-w-2xl mb-6 sm:mb-9">
          <h1 className="font-heading text-[26px] sm:text-4xl font-bold tracking-tight text-[var(--color-text)] leading-[1.22] [text-wrap:balance] mb-2.5 sm:mb-3">
            {t.welcome.headline}
          </h1>
          <p className="text-[15px] sm:text-lg text-[var(--color-text-muted)] leading-relaxed [text-wrap:pretty] mb-2">
            {t.welcome.subtitle}
          </p>
          <p className="text-[13px] text-[var(--color-text-muted)]">
            {t.welcome.localPrivacyNote}
          </p>
        </section>

        <section
          aria-label={t.studio.workspaceTitle}
          className="relative z-10 grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4"
        >
          {cards.map((card) => (
            <button
              key={card.intent}
              type="button"
              onClick={() => onOpenStudio(card.intent)}
              data-testid={`welcome-card-${card.intent}`}
              className="theme-surface group text-start min-h-[88px] sm:min-h-[112px] p-4 sm:p-5 rounded-[20px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-primary)] active:scale-[0.99] shadow-[var(--shadow-subtle)] lg:hover:shadow-[var(--shadow-elevated)] lg:hover:-translate-y-0.5 transition-all duration-200 cursor-pointer flex items-center justify-between gap-3.5 sm:gap-4"
            >
              <div className="flex items-start gap-3.5 sm:gap-4 min-w-0">
                <CardIcon kind={card.icon} accent={card.accent} />
                <div className="min-w-0">
                  <h2 className="font-heading text-[16px] sm:text-[18px] font-semibold text-[var(--color-text)] leading-snug mb-0.5 sm:mb-1">
                    {card.title}
                  </h2>
                  <p className="text-[13px] sm:text-sm text-[var(--color-text-muted)] leading-relaxed">
                    {card.description}
                  </p>
                  {card.meta && (
                    <p className="text-xs font-semibold text-[var(--color-primary)] tabular-nums mt-1.5">
                      {card.meta}
                    </p>
                  )}
                </div>
              </div>

              <span
                aria-hidden="true"
                className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] text-[var(--color-text-muted)] group-hover:text-[var(--color-primary)] group-hover:bg-[var(--color-accent-soft)] transition-colors duration-200 shrink-0"
              >
                <IconChevronForward size={18} />
              </span>
            </button>
          ))}
        </section>

        {/* Quick Shortcuts: Try Sample Stickers, Templates & Restore ZIP */}
        <section className="relative z-10 mt-6 sm:mt-8 pt-5 border-t border-[var(--color-border)]/70 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => void handleTrySampleStickers()}
            disabled={isLoadingSample}
            data-testid="welcome-sample-stickers-button"
            className="min-h-[44px] w-full sm:w-auto px-4 py-2.5 rounded-[14px] text-sm font-semibold bg-[var(--color-accent-soft)] text-[var(--color-primary)] border border-[var(--color-primary)]/25 hover:bg-[var(--color-primary)] hover:text-[var(--color-on-primary)] active:scale-[0.98] inline-flex items-center justify-center gap-2 transition-[color,background-color,border-color,transform] duration-200 cursor-pointer disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap"
          >
            <IconBolt size={16} />
            <span>{ui.trySampleStickers}</span>
            <IconChevronForward size={15} />
          </button>

          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 sm:gap-3">
            <Button
              variant="secondary"
              size="md"
              fullWidth
              icon={<IconProjects size={17} className="text-[var(--color-primary)]" />}
              onClick={() => setIsTemplatesOpen(true)}
              data-testid="welcome-templates-button"
              className="sm:w-auto"
            >
              {t.studio.templatesAction}
            </Button>

            <Button
              variant="secondary"
              size="md"
              fullWidth
              icon={<IconUpload size={17} />}
              onClick={() => restoreInputRef.current?.click()}
              data-testid="welcome-restore-zip-button"
              className="sm:w-auto"
            >
              {t.studio.restoreZipAction}
            </Button>
          </div>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.currentTarget.value = '';
              if (!file) return;
              void importBackupZip(file)
                .then(() => {
                  showToast(t.system.backupRestoredNotice, 'success');
                  onOpenStudio('continue');
                })
                .catch(() => {
                  showToast(t.system.backupRestoreErrorNotice, 'error');
                });
            }}
          />
        </section>
      </main>

      <TemplatesModal
        open={isTemplatesOpen}
        onClose={() => setIsTemplatesOpen(false)}
        onApplied={() => onOpenStudio('sheet')}
      />
    </div>
  );
}
