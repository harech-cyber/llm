import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContourMaskInput } from './contourPacker';
import { analyzeFreeSpaceChips } from './freeSpaceAnalyzer';

test('analyzeFreeSpaceChips detects remaining pockets and reports max cm fit', () => {
  // One large sticker in top-left (100 x 140mm) leaves clear pockets on right (~92mm wide) and bottom (~139mm tall)
  const chips = analyzeFreeSpaceChips({
    placements: [
      {
        id: 'p1',
        inboxId: 'cat',
        xMm: 5,
        yMm: 5,
        widthMm: 100,
        heightMm: 140,
        rotationDeg: 0,
      },
    ],
    candidates: [
      {
        inboxId: 'star',
        name: 'gold-star.png',
        pixelWidth: 500,
        pixelHeight: 500,
        whiteBorderMm: 2,
      },
      {
        inboxId: 'cat',
        name: 'happy-cat.png',
        pixelWidth: 600,
        pixelHeight: 600,
        whiteBorderMm: 2,
      },
    ],
    masksByInboxId: new Map<string, ContourMaskInput>(),
    paperSize: 'A4',
    orientation: 'portrait',
    marginMm: 5,
    gapMm: 3,
    maxSuggestions: 3,
  });

  assert.ok(chips.length >= 1, 'Expected at least 1 free-space chip');
  // Prioritizes unplaced candidate ('star') first
  assert.equal(chips[0].inboxId, 'star');
  assert.ok(chips[0].maxEdgeCm >= 8, `Expected large pocket >= 8 cm, got ${chips[0].maxEdgeCm}`);
  assert.ok(chips[0].xMm >= 5 && chips[0].yMm >= 5);
});

test('analyzeFreeSpaceChips returns empty when sheet has no room >= 1.5 cm', () => {
  const chips = analyzeFreeSpaceChips({
    placements: [
      {
        id: 'full',
        inboxId: 'bg',
        xMm: 5,
        yMm: 5,
        widthMm: 200,
        heightMm: 287,
        rotationDeg: 0,
      },
    ],
    candidates: [
      {
        inboxId: 'bg',
        name: 'bg.png',
        pixelWidth: 400,
        pixelHeight: 400,
        whiteBorderMm: 0,
      },
    ],
    masksByInboxId: new Map<string, ContourMaskInput>(),
    paperSize: 'A4',
    orientation: 'portrait',
    marginMm: 5,
    gapMm: 3,
  });

  assert.equal(chips.length, 0);
});

test('analyzeFreeSpaceChips suggests free area below usedAreas obstacles on empty sheet', () => {
  const chips = analyzeFreeSpaceChips({
    placements: [],
    usedAreas: [{ xMm: 5, yMm: 5, widthMm: 200, heightMm: 160 }],
    candidates: [
      {
        inboxId: 'star',
        name: 'star.png',
        pixelWidth: 400,
        pixelHeight: 400,
        whiteBorderMm: 2,
      },
    ],
    masksByInboxId: new Map<string, ContourMaskInput>(),
    paperSize: 'A4',
    orientation: 'portrait',
    marginMm: 5,
    gapMm: 3,
  });

  assert.equal(chips.length, 1);
  assert.ok(chips[0].yMm >= 167, `Expected chip pocket below usedAreas y=168, got ${chips[0].yMm}`);
});

