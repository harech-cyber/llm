import JSZip from 'jszip';
import {
  normalizeProjectRecord,
  type InboxRecord,
  type ProjectRecord,
  type StickerRecord,
} from '../db/models';

const BACKUP_MANIFEST_FILENAME = 'stikers-backup.json';
const BACKUP_FORMAT_VERSION = 1;

interface SerializedInboxMeta {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly width: number;
  readonly height: number;
  readonly exifOrientation: InboxRecord['exifOrientation'];
  readonly state: InboxRecord['state'];
  readonly whiteBorderMm?: number;
  readonly shapeMask?: InboxRecord['shapeMask'];
  readonly errorMessage?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly originalPath: string;
  readonly orientedPath: string | null;
  readonly orientedMimeType: string | null;
  readonly thumbnailPath: string | null;
  readonly thumbnailMimeType: string | null;
}

interface SerializedStickerMeta {
  readonly id: string;
  readonly projectId: string;
  readonly inboxId: string;
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly whiteBorderMm?: number;
  readonly shapeMask?: StickerRecord['shapeMask'];
  readonly updatedAt: number;
  readonly cutoutPath: string;
  readonly cutoutMimeType: string;
  readonly rawCutoutPath: string | null;
  readonly rawCutoutMimeType: string | null;
  readonly thumbnailPath: string;
  readonly thumbnailMimeType: string;
}

interface WorkspaceBackupManifest {
  readonly version: number;
  readonly exportedAt: number;
  readonly project: ProjectRecord;
  readonly inbox: readonly SerializedInboxMeta[];
  readonly stickers: readonly SerializedStickerMeta[];
}

export async function createWorkspaceBackupZipBlob(params: {
  readonly project: ProjectRecord;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
}): Promise<Blob> {
  const { project, inboxItems, stickers } = params;
  const zip = new JSZip();

  const inboxMeta: SerializedInboxMeta[] = [];
  for (const item of inboxItems) {
    const originalPath = `blobs/inbox/${item.id}/original.bin`;
    zip.file(originalPath, await item.originalBlob.arrayBuffer());

    let orientedPath: string | null = null;
    if (item.orientedBlob) {
      orientedPath = `blobs/inbox/${item.id}/oriented.png`;
      zip.file(orientedPath, await item.orientedBlob.arrayBuffer());
    }

    let thumbnailPath: string | null = null;
    if (item.thumbnailBlob) {
      thumbnailPath = `blobs/inbox/${item.id}/thumb.png`;
      zip.file(thumbnailPath, await item.thumbnailBlob.arrayBuffer());
    }

    inboxMeta.push({
      id: item.id,
      projectId: item.projectId,
      name: item.name,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      width: item.width,
      height: item.height,
      exifOrientation: item.exifOrientation,
      state: item.state,
      whiteBorderMm: item.whiteBorderMm,
      shapeMask: item.shapeMask,
      errorMessage: item.errorMessage,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      originalPath,
      orientedPath,
      orientedMimeType: item.orientedBlob?.type || 'image/png',
      thumbnailPath,
      thumbnailMimeType: item.thumbnailBlob?.type || 'image/png',
    });
  }

  const stickersMeta: SerializedStickerMeta[] = [];
  for (const sticker of stickers) {
    const cutoutPath = `blobs/stickers/${sticker.id}/cutout.png`;
    zip.file(cutoutPath, await sticker.cutoutBlob.arrayBuffer());

    let rawCutoutPath: string | null = null;
    if (sticker.rawCutoutBlob) {
      rawCutoutPath = `blobs/stickers/${sticker.id}/raw.png`;
      zip.file(rawCutoutPath, await sticker.rawCutoutBlob.arrayBuffer());
    }

    const thumbnailPath = `blobs/stickers/${sticker.id}/thumb.png`;
    zip.file(thumbnailPath, await sticker.thumbnailBlob.arrayBuffer());

    stickersMeta.push({
      id: sticker.id,
      projectId: sticker.projectId,
      inboxId: sticker.inboxId,
      name: sticker.name,
      widthMm: sticker.widthMm,
      heightMm: sticker.heightMm,
      whiteBorderMm: sticker.whiteBorderMm,
      shapeMask: sticker.shapeMask,
      updatedAt: sticker.updatedAt,
      cutoutPath,
      cutoutMimeType: sticker.cutoutBlob.type || 'image/png',
      rawCutoutPath,
      rawCutoutMimeType: sticker.rawCutoutBlob?.type || 'image/png',
      thumbnailPath,
      thumbnailMimeType: sticker.thumbnailBlob.type || 'image/png',
    });
  }

  const manifest: WorkspaceBackupManifest = {
    version: BACKUP_FORMAT_VERSION,
    exportedAt: Date.now(),
    project,
    inbox: inboxMeta,
    stickers: stickersMeta,
  };

  zip.file(BACKUP_MANIFEST_FILENAME, JSON.stringify(manifest, null, 2));

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
}

async function readZipBlob(
  zip: JSZip,
  path: string | null,
  mimeType: string | null,
): Promise<Blob | null> {
  if (!path) return null;
  const entry = zip.file(path);
  if (!entry) return null;
  const bytes = await entry.async('uint8array');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: mimeType || 'application/octet-stream' });
}

export async function restoreWorkspaceFromBackupZip(
  data: Blob | ArrayBuffer | Uint8Array,
): Promise<{
  readonly project: ProjectRecord;
  readonly inboxItems: InboxRecord[];
  readonly stickers: StickerRecord[];
}> {
  const input =
    data instanceof Blob ? await data.arrayBuffer() : data;
  const zip = await JSZip.loadAsync(input);
  const manifestFile = zip.file(BACKUP_MANIFEST_FILENAME);
  if (!manifestFile) {
    throw new Error('Invalid stikers backup archive (missing stikers-backup.json)');
  }

  const rawText = await manifestFile.async('string');
  const parsed = JSON.parse(rawText) as Partial<WorkspaceBackupManifest>;
  if (!parsed || typeof parsed !== 'object' || !parsed.project || typeof parsed.version !== 'number') {
    throw new Error('Malformed backup manifest');
  }

  const project = normalizeProjectRecord(parsed.project);
  const inboxItems: InboxRecord[] = [];
  for (const meta of Array.isArray(parsed.inbox) ? parsed.inbox : []) {
    const originalBlob = await readZipBlob(zip, meta.originalPath, meta.mimeType);
    if (!originalBlob) continue;
    const orientedBlob = await readZipBlob(zip, meta.orientedPath, meta.orientedMimeType);
    const thumbnailBlob = await readZipBlob(zip, meta.thumbnailPath, meta.thumbnailMimeType);

    inboxItems.push({
      id: meta.id,
      projectId: project.id,
      name: meta.name,
      mimeType: meta.mimeType || 'image/png',
      sizeBytes: meta.sizeBytes ?? originalBlob.size,
      originalBlob,
      orientedBlob,
      thumbnailBlob,
      width: meta.width,
      height: meta.height,
      exifOrientation: meta.exifOrientation ?? 1,
      state: meta.state ?? 'ready',
      whiteBorderMm: meta.whiteBorderMm,
      shapeMask: meta.shapeMask,
      errorMessage: meta.errorMessage,
      createdAt: meta.createdAt ?? Date.now(),
      updatedAt: meta.updatedAt ?? Date.now(),
    });
  }

  const stickers: StickerRecord[] = [];
  for (const meta of Array.isArray(parsed.stickers) ? parsed.stickers : []) {
    const cutoutBlob = await readZipBlob(zip, meta.cutoutPath, meta.cutoutMimeType);
    if (!cutoutBlob) continue;
    const rawCutoutBlob = await readZipBlob(zip, meta.rawCutoutPath, meta.rawCutoutMimeType);
    const thumbnailBlob =
      (await readZipBlob(zip, meta.thumbnailPath, meta.thumbnailMimeType)) ?? cutoutBlob;

    stickers.push({
      id: meta.id,
      projectId: project.id,
      inboxId: meta.inboxId,
      name: meta.name,
      cutoutBlob,
      rawCutoutBlob: rawCutoutBlob ?? undefined,
      thumbnailBlob,
      widthMm: meta.widthMm,
      heightMm: meta.heightMm,
      whiteBorderMm: meta.whiteBorderMm,
      shapeMask: meta.shapeMask,
      updatedAt: meta.updatedAt ?? Date.now(),
    });
  }

  return { project, inboxItems, stickers };
}
