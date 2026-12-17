import { useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { useStudioStore } from '../store/studioStore';
import { useTheme, type ThemeMode } from '../theme/ThemeContext';
import { LanguageSwitcher } from './LanguageSwitcher';
import { useToast } from './ToastContext';
import {
  Button,
  IconAutoTheme,
  IconDownload,
  IconMoon,
  IconSettings,
  IconSun,
  IconUpload,
  ModalShell,
  SegmentedControl,
} from './ui';

interface SettingsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const { t, locale } = useI18n();
  const ui = getUiCopy(locale);
  const { mode, setMode } = useTheme();
  const { showToast } = useToast();
  const exportBackupZip = useStudioStore((s) => s.exportBackupZip);
  const importBackupZip = useStudioStore((s) => s.importBackupZip);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={ui.settingsTitle}
      subtitle={ui.settingsSubtitle}
      icon={<IconSettings size={20} />}
      closeLabel={t.studio.closeDialog}
      testId="settings-modal"
      closeTestId="settings-modal-close"
      titleId="settings-modal-title"
    >
      <div className="flex flex-col gap-5">
        {/* Appearance / Theme Mode Segmented Control */}
        <section className="flex flex-col gap-2">
          <span className="text-xs sm:text-[13px] font-semibold text-[var(--color-text)]">
            {ui.themeLabel}
          </span>
          <SegmentedControl<ThemeMode>
            ariaLabel={ui.themeLabel}
            fullWidth
            testId="settings-theme-segmented"
            value={mode}
            onChange={setMode}
            options={[
              {
                id: 'auto',
                label: ui.themeAuto,
                icon: <IconAutoTheme size={16} />,
                testId: 'settings-theme-auto',
              },
              {
                id: 'light',
                label: ui.themeLight,
                icon: <IconSun size={16} />,
                testId: 'settings-theme-light',
              },
              {
                id: 'dark',
                label: ui.themeDark,
                icon: <IconMoon size={16} />,
                testId: 'settings-theme-dark',
              },
            ]}
          />
        </section>

        {/* Language Picker */}
        <section className="flex flex-col gap-2">
          <span className="text-xs sm:text-[13px] font-semibold text-[var(--color-text)]">
            {t.nav.languageLabel}
          </span>
          <LanguageSwitcher fullWidth />
        </section>

        {/* Local Backup & Restore ZIP */}
        <section className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-bg)] p-4 flex flex-col gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-text)]">{ui.backupTitle}</h3>
            <p className="text-xs sm:text-[13px] text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
              {ui.backupDesc}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                void exportBackupZip().then(() => {
                  showToast(t.system.backupExportedNotice, 'success');
                });
              }}
              data-testid="settings-export-zip-button"
            >
              <IconDownload size={16} />
              <span>{t.studio.backupZipAction}</span>
            </Button>

            <Button
              variant="secondary"
              size="md"
              onClick={() => restoreInputRef.current?.click()}
              data-testid="settings-restore-zip-button"
            >
              <IconUpload size={16} />
              <span>{t.studio.restoreZipAction}</span>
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
                  onClose();
                })
                .catch(() => {
                  showToast(t.system.backupRestoreErrorNotice, 'error');
                });
            }}
          />
        </section>
      </div>
    </ModalShell>
  );
}
