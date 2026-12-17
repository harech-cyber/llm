import { useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { useStudioStore } from '../store/studioStore';
import { STARTER_TEMPLATES, type StarterTemplateId } from '../utils/starterTemplates';
import { useToast } from './ToastContext';
import {
  Button,
  IconLabels,
  IconPack,
  IconProjects,
  IconScissors,
  IconSheet,
  ModalShell,
} from './ui';

interface TemplatesModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onApplied?: () => void;
}

function TemplateIcon({ id }: { readonly id: StarterTemplateId }) {
  switch (id) {
    case 'product-logos':
      return <IconProjects size={20} />;
    case 'jar-seals':
      return <IconSheet size={20} />;
    case 'school-names':
      return <IconLabels size={20} />;
    case 'diecut-collector':
      return <IconScissors size={20} />;
    case 'half-used-leftover':
      return <IconPack size={20} />;
  }
}

export function TemplatesModal({ open, onClose, onApplied }: TemplatesModalProps) {
  const { t, locale: lang } = useI18n();
  const { showToast } = useToast();
  const applyStarterTemplate = useStudioStore((s) => s.applyStarterTemplate);
  const [applyingId, setApplyingId] = useState<StarterTemplateId | null>(null);

  const getTemplateCopy = (id: StarterTemplateId) => {
    switch (id) {
      case 'product-logos':
        return { title: t.studio.templatesProductTitle, desc: t.studio.templatesProductDesc };
      case 'jar-seals':
        return { title: t.studio.templatesJarTitle, desc: t.studio.templatesJarDesc };
      case 'school-names':
        return { title: t.studio.templatesSchoolTitle, desc: t.studio.templatesSchoolDesc };
      case 'diecut-collector':
        return { title: t.studio.templatesCollectorTitle, desc: t.studio.templatesCollectorDesc };
      case 'half-used-leftover':
        return { title: t.studio.templatesLeftoverTitle, desc: t.studio.templatesLeftoverDesc };
    }
  };

  const handleApply = async (templateId: StarterTemplateId) => {
    if (applyingId) return;
    setApplyingId(templateId);
    try {
      await applyStarterTemplate({ templateId, lang });
      showToast(t.system.templateAppliedNotice, 'success');
      onApplied?.();
      onClose();
    } catch {
      showToast(t.system.importErrorNotice, 'error');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={t.studio.templatesTitle}
      subtitle={t.studio.templatesSubtitle}
      icon={<IconProjects size={20} />}
      closeLabel={t.studio.closeDialog}
      maxWidthClass="sm:max-w-2xl"
      busy={applyingId !== null}
      testId="templates-modal"
      closeTestId="templates-modal-close"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        {STARTER_TEMPLATES.map((tpl) => {
          const copy = getTemplateCopy(tpl.id);
          const busy = applyingId === tpl.id;
          return (
            <div
              key={tpl.id}
              data-testid={`template-card-${tpl.id}`}
              className="rounded-[20px] border border-[var(--color-border)] bg-[var(--color-bg)] lg:hover:border-[var(--color-primary)]/45 transition-colors p-4 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <span
                  className="w-11 h-11 rounded-[14px] bg-[var(--color-accent-soft)] text-[var(--color-primary)] flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  <TemplateIcon id={tpl.id} />
                </span>
                <div className="min-w-0">
                  <h3 className="font-heading text-sm font-bold text-[var(--color-text)] leading-snug">
                    {copy.title}
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-1 leading-relaxed">
                    {copy.desc}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] font-semibold tabular-nums text-[var(--color-text-muted)]">
                  A4 · {tpl.badgeCount}
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  disabled={applyingId !== null}
                  onClick={() => void handleApply(tpl.id)}
                  data-testid={`template-apply-${tpl.id}`}
                >
                  {t.studio.templatesApplyAction}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </ModalShell>
  );
}
