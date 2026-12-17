import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  DEFAULT_PROJECT_ID,
  createDefaultProject,
  normalizeProjectRecord,
  type InboxRecord,
  type ProjectRecord,
  type SettingRecord,
  type StickerRecord,
} from './models';

export const DB_NAME = 'stikers_db';
export const DB_VERSION = 1;

interface StikersDBSchema extends DBSchema {
  stickers: {
    key: string;
    value: StickerRecord;
    indexes: {
      'by-project': string;
      'by-inbox': string;
    };
  };
  inbox: {
    key: string;
    value: InboxRecord;
    indexes: {
      'by-project': string;
      'by-created': number;
    };
  };
  projects: {
    key: string;
    value: ProjectRecord;
    indexes: {
      'by-updated': number;
    };
  };
  settings: {
    key: string;
    value: SettingRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<StikersDBSchema>> | null = null;

export function getDatabase(): Promise<IDBPDatabase<StikersDBSchema>> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment'));
  }
  if (!dbPromise) {
    dbPromise = openDB<StikersDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('stickers')) {
          const stickers = db.createObjectStore('stickers', { keyPath: 'id' });
          stickers.createIndex('by-project', 'projectId');
          stickers.createIndex('by-inbox', 'inboxId');
        }
        if (!db.objectStoreNames.contains('inbox')) {
          const inbox = db.createObjectStore('inbox', { keyPath: 'id' });
          inbox.createIndex('by-project', 'projectId');
          inbox.createIndex('by-created', 'createdAt');
        }
        if (!db.objectStoreNames.contains('projects')) {
          const projects = db.createObjectStore('projects', { keyPath: 'id' });
          projects.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      },
      blocked() {
        console.warn('IndexedDB upgrade blocked by another open tab');
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function getOrCreateProject(projectId: string = DEFAULT_PROJECT_ID): Promise<ProjectRecord> {
  const db = await getDatabase();
  const existing = await db.get('projects', projectId);
  if (existing) {
    return normalizeProjectRecord(existing);
  }
  const fresh = createDefaultProject();
  await db.put('projects', fresh);
  await db.put('settings', {
    key: 'lastProjectId',
    value: fresh.id,
    updatedAt: Date.now(),
  });
  return fresh;
}

export async function saveProject(project: ProjectRecord): Promise<void> {
  const db = await getDatabase();
  await db.put('projects', project);
}

export async function listInboxByProject(projectId: string = DEFAULT_PROJECT_ID): Promise<InboxRecord[]> {
  const db = await getDatabase();
  const items = await db.getAllFromIndex('inbox', 'by-project', projectId);
  return items.sort((a, b) => a.createdAt - b.createdAt);
}

export async function putInboxItem(item: InboxRecord): Promise<void> {
  const db = await getDatabase();
  await db.put('inbox', item);
}

export async function deleteInboxItem(id: string): Promise<void> {
  const db = await getDatabase();
  await db.delete('inbox', id);
  const matchingStickers = await db.getAllFromIndex('stickers', 'by-inbox', id);
  for (const sticker of matchingStickers) {
    await db.delete('stickers', sticker.id);
  }
}

export async function listStickersByProject(projectId: string = DEFAULT_PROJECT_ID): Promise<StickerRecord[]> {
  const db = await getDatabase();
  return db.getAllFromIndex('stickers', 'by-project', projectId);
}

export async function getStickerByInboxId(inboxId: string): Promise<StickerRecord | undefined> {
  const db = await getDatabase();
  const list = await db.getAllFromIndex('stickers', 'by-inbox', inboxId);
  return list[0];
}

export async function putSticker(sticker: StickerRecord): Promise<void> {
  const db = await getDatabase();
  await db.put('stickers', sticker);
}

export async function deleteStickersByInboxId(inboxId: string): Promise<void> {
  const db = await getDatabase();
  const list = await db.getAllFromIndex('stickers', 'by-inbox', inboxId);
  for (const sticker of list) {
    await db.delete('stickers', sticker.id);
  }
}

export async function getSetting(key: string): Promise<SettingRecord | undefined> {
  const db = await getDatabase();
  return db.get('settings', key);
}

export async function putSetting(key: string, value: SettingRecord['value']): Promise<void> {
  const db = await getDatabase();
  await db.put('settings', { key, value, updatedAt: Date.now() });
}

export async function replaceProjectSnapshot(params: {
  readonly project: ProjectRecord;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
}): Promise<ProjectRecord> {
  const db = await getDatabase();
  const normalizedProject = normalizeProjectRecord(params.project);
  const tx = db.transaction(['projects', 'inbox', 'stickers'], 'readwrite');

  // Clear existing data belonging to target projectId (or replace active workspace)
  const existingInbox = await tx.objectStore('inbox').index('by-project').getAllKeys(normalizedProject.id);
  for (const key of existingInbox) {
    await tx.objectStore('inbox').delete(key);
  }
  const existingStickers = await tx.objectStore('stickers').index('by-project').getAllKeys(normalizedProject.id);
  for (const key of existingStickers) {
    await tx.objectStore('stickers').delete(key);
  }

  await tx.objectStore('projects').put(normalizedProject);
  for (const item of params.inboxItems) {
    await tx.objectStore('inbox').put({ ...item, projectId: normalizedProject.id });
  }
  for (const sticker of params.stickers) {
    await tx.objectStore('stickers').put({ ...sticker, projectId: normalizedProject.id });
  }

  await tx.done;
  return normalizedProject;
}

