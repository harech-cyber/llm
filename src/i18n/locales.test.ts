import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  getDirectionForLocale,
  isSupportedLocale,
  resolveInitialLocale,
} from './locales';

test('defaults to Arabic RTL when stored locale is missing or invalid', () => {
  assert.equal(resolveInitialLocale(null), 'ar');
  assert.equal(resolveInitialLocale(undefined), 'ar');
  assert.equal(resolveInitialLocale('es'), 'ar');
  assert.equal(getDirectionForLocale('ar'), 'rtl');
});

test('resolves all supported locales and correct text direction', () => {
  assert.equal(resolveInitialLocale('en'), 'en');
  assert.equal(resolveInitialLocale('fr'), 'fr');
  assert.equal(resolveInitialLocale('pt-BR'), 'ar');

  assert.equal(getDirectionForLocale('en'), 'ltr');
  assert.equal(getDirectionForLocale('fr'), 'ltr');
  assert.equal(isSupportedLocale('fr'), true);
  assert.equal(isSupportedLocale('pt-BR'), false);
  assert.equal(isSupportedLocale('de'), false);
});

test('all 3 locales provide non-empty strings across welcome and studio keys', () => {
  for (const code of SUPPORTED_LOCALES) {
    const dict = TRANSLATIONS[code];
    assert.ok(dict.welcome.headline.length > 0);
    assert.ok(dict.welcome.cards.removeBackgroundTitle.length > 0);
    assert.ok(dict.welcome.cards.makeSheetTitle.length > 0);
    assert.ok(dict.welcome.cards.expressModeTitle.length > 0);
    assert.ok(dict.welcome.cards.continueTitle.length > 0);
    assert.ok(dict.studio.tabCutout.length > 0);
    assert.ok(dict.studio.tabSheet.length > 0);
    assert.ok(dict.studio.sheetDimensions.includes('210'));
    assert.ok(dict.studio.packEffortInstant.length > 0);
    assert.ok(dict.studio.packEffortBalanced.length > 0);
    assert.ok(dict.studio.packEffortMaximum.length > 0);
    assert.ok(dict.studio.whiteBorderMmLabel.length > 0);
    assert.ok(dict.studio.cutGuidesLabel.length > 0);
    assert.ok(dict.studio.addStickerHereChip.includes('{name}'));
    assert.ok(dict.studio.addStickerHereChip.includes('{cm}'));
    assert.ok(dict.studio.growToFillAction.length > 0);
    assert.ok(dict.studio.scaleAllToFillAction.length > 0);
    assert.ok(dict.studio.openCutoutLabAction.length > 0);
    assert.ok(dict.studio.cutoutLabTitle.length > 0);
    assert.ok(dict.studio.shapeMaskHeart.length > 0);
    assert.ok(dict.studio.usedAreasTitle.length > 0);
    assert.ok(dict.studio.saveRemainingPaperAction.length > 0);
    assert.ok(dict.studio.textLabelsTitle.length > 0);
    assert.ok(dict.studio.templatesTitle.length > 0);
    assert.ok(dict.studio.libraryTitle.length > 0);
    assert.ok(dict.studio.backupZipAction.length > 0);
    assert.ok(dict.studio.restoreZipAction.length > 0);
    assert.ok(dict.system.cutoutLabAppliedNotice.length > 0);
    assert.ok(dict.system.backupRestoredNotice.length > 0);
  }
});

