import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDebouncedTask,
  createDefaultProject,
  normalizeProjectRecord,
  resolveNextSelectionAfterRemoval,
} from './models';

test('createDefaultProject uses A4 millimeter dimensions with 5mm margin and 3mm gap', () => {
  const project = createDefaultProject(1000);
  assert.equal(project.sheetSettings.paperFormat, 'A4');
  assert.equal(project.sheetSettings.pageWidthMm, 210);
  assert.equal(project.sheetSettings.pageHeightMm, 297);
  assert.equal(project.sheetSettings.marginMm, 5);
  assert.equal(project.sheetSettings.gapMm, 3);
  assert.equal(project.sheets.length, 1);
  assert.equal(project.sheets[0].marginMm, 5);
  assert.equal(project.sheets[0].gapMm, 3);
  assert.equal(project.stableMode, true);
  assert.equal(project.packEffort, 'balanced');
  assert.equal(project.sheets[0].cutGuides, true);
  assert.equal(project.activeTab, 'cutout');
  assert.equal(project.activeInboxId, null);
});

test('normalizeProjectRecord upgrades older project documents safely', () => {
  const upgraded = normalizeProjectRecord({
    id: 'legacy',
    activeTab: 'sheet',
    sheets: [
      {
        id: 'sheet-1',
        name: 'Sheet 1',
        paperSize: 'A4',
        orientation: 'portrait',
        marginMm: 5,
        gapMm: 3,
        placements: [
          {
            id: 'p1',
            inboxId: 'i1',
            xMm: 5,
            yMm: 5,
            widthMm: 40,
            heightMm: 40,
            rotationDeg: 0,
            locked: false,
            aspectLocked: true,
          } as unknown as import('./models').SheetStickerPlacement,
        ],
      },
    ],
  });
  assert.equal(upgraded.sheets.length, 1);
  assert.equal(upgraded.activeSheetId, upgraded.sheets[0].id);
  assert.equal(upgraded.activeTab, 'sheet');
  assert.equal(upgraded.stableMode, true);
  assert.equal(upgraded.packEffort, 'balanced');
  assert.equal(upgraded.sheets[0].cutGuides, true);
  assert.equal(upgraded.sheets[0].placements[0].lockOrientation, false);
});

test('resolveNextSelectionAfterRemoval picks neighboring item cleanly', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(resolveNextSelectionAfterRemoval(items, 'b', 'b'), 'c');
  assert.equal(resolveNextSelectionAfterRemoval(items, 'c', 'c'), 'b');
  assert.equal(resolveNextSelectionAfterRemoval(items, 'b', 'a'), 'a');
  assert.equal(resolveNextSelectionAfterRemoval([{ id: 'only' }], 'only', 'only'), null);
});

test('createDebouncedTask coalesces rapid schedules and supports immediate flush', async () => {
  let runs = 0;
  const ctrl = createDebouncedTask(() => {
    runs += 1;
  }, 40);

  ctrl.schedule();
  ctrl.schedule();
  ctrl.schedule();
  assert.equal(runs, 0);

  await ctrl.flush();
  assert.equal(runs, 1);

  await ctrl.flush();
  assert.equal(runs, 1);
});
