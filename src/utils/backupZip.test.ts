import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PROJECT_ID,
  createDefaultProject,
  type InboxRecord,
  type StickerRecord,
} from '../db/models';
import {
  createWorkspaceBackupZipBlob,
  restoreWorkspaceFromBackupZip,
} from './backupZip';

test('backupZip round-trips project, partial sheet usedAreas, leftoverPresets, inbox, and sticker blobs', async () => {
  const base = createDefaultProject(1000);
  const project = {
    ...base,
    leftoverPresets: [
      {
        id: 'left-1',
        name: 'Top half used',
        paperSize: 'A4' as const,
        orientation: 'portrait' as const,
        marginMm: 5,
        usedAreas: [{ id: 'u1', xMm: 5, yMm: 5, widthMm: 200, heightMm: 120 }],
        createdAt: 1000,
      },
    ],
    sheets: [
      {
        ...base.sheets[0],
        usedAreas: [{ id: 'u2', xMm: 10, yMm: 15, widthMm: 80, heightMm: 60 }],
        placements: [
          {
            id: 'p1',
            inboxId: 'in-1',
            xMm: 10,
            yMm: 90,
            widthMm: 45,
            heightMm: 45,
            rotationDeg: 0,
            locked: false,
            aspectLocked: true,
            lockOrientation: false,
            whiteBorderMm: 2,
          },
        ],
      },
    ],
  };

  const sampleBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
  const inboxItems: InboxRecord[] = [
    {
      id: 'in-1',
      projectId: DEFAULT_PROJECT_ID,
      name: 'cat.png',
      mimeType: 'image/png',
      sizeBytes: sampleBytes.byteLength,
      originalBlob: new Blob([sampleBytes], { type: 'image/png' }),
      orientedBlob: new Blob([sampleBytes], { type: 'image/png' }),
      thumbnailBlob: new Blob([sampleBytes], { type: 'image/png' }),
      width: 512,
      height: 512,
      exifOrientation: 1,
      state: 'cutout_done',
      whiteBorderMm: 2,
      shapeMask: 'heart',
      createdAt: 1000,
      updatedAt: 1001,
    },
  ];

  const stickers: StickerRecord[] = [
    {
      id: 'stk-in-1',
      projectId: DEFAULT_PROJECT_ID,
      inboxId: 'in-1',
      name: 'cat.png',
      cutoutBlob: new Blob([sampleBytes], { type: 'image/png' }),
      rawCutoutBlob: new Blob([sampleBytes], { type: 'image/png' }),
      thumbnailBlob: new Blob([sampleBytes], { type: 'image/png' }),
      widthMm: 45,
      heightMm: 45,
      whiteBorderMm: 2,
      shapeMask: 'heart',
      updatedAt: 1001,
    },
  ];

  const zipBlob = await createWorkspaceBackupZipBlob({ project, inboxItems, stickers });
  assert.ok(zipBlob.size > 100);

  const restored = await restoreWorkspaceFromBackupZip(zipBlob);
  assert.equal(restored.project.leftoverPresets?.length, 1);
  assert.equal(restored.project.sheets[0].usedAreas?.length, 1);
  assert.equal(restored.project.sheets[0].placements.length, 1);
  assert.equal(restored.inboxItems.length, 1);
  assert.equal(restored.inboxItems[0].shapeMask, 'heart');
  assert.equal(restored.stickers.length, 1);
  assert.ok(restored.stickers[0].rawCutoutBlob);
  const restoredBytes = new Uint8Array(await restored.stickers[0].cutoutBlob.arrayBuffer());
  assert.deepEqual(restoredBytes, sampleBytes);
});

test('restoreWorkspaceFromBackupZip rejects invalid archives cleanly', async () => {
  const invalidBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'application/zip' });
  await assert.rejects(() => restoreWorkspaceFromBackupZip(invalidBlob));
});
