import { openDB, type IDBPDatabase } from 'idb';
import * as v from 'valibot';
import {
  PersistedWorkspaceSnapshotSchema,
  StoredRecoverySnapshotSchema,
  type PersistedWorkspaceSnapshot,
  type StoredRecoverySnapshot,
} from '../core/recovery';
import {
  emptyUndoJournal,
  PersistedUndoJournalSchema,
  type PersistedUndoJournal,
} from '../core/undo';
import { type ClosedWindowRecord, ClosedWindowsSchema } from '../core/closed-windows';
import type { RecoverySnapshotMeta } from '../core/types';

export const MAX_RECOVERY_SNAPSHOTS = 10;
const MAX_USER_SNAPSHOTS = 25;
const MAX_SCHEDULED_SNAPSHOTS = 7;
const DB_NAME = 'nested-tabs-db';
const DB_VERSION = 2;
const STORE_STATE = 'workspace_state';
const STORE_RECOVERY = 'recovery_snapshots';
const STORE_UNDO = 'undo_journal';
const LATEST_KEY = 'latest';
const UNDO_KEY = 'journal';
const CLOSED_WINDOWS_KEY = 'closed-windows';

export interface WorkspacePersistenceDriver {
  getLatest(): Promise<unknown>;
  putLatest(snapshot: PersistedWorkspaceSnapshot): Promise<void>;
  listRecovery(): Promise<unknown[]>;
  getRecoveryById?(id: string): Promise<unknown>;
  putRecovery(entry: StoredRecoverySnapshot): Promise<void>;
  deleteRecovery(id: string): Promise<void>;
  getUndoJournal?(): Promise<unknown>;
  putUndoJournal?(journal: PersistedUndoJournal): Promise<void>;
  getClosedWindows?(): Promise<unknown>;
  putClosedWindows?(records: ClosedWindowRecord[]): Promise<void>;
}

export interface WorkspacePersistence {
  /** Called when a write fails, also for saves that no user command is waiting for. */
  onWriteFailed?: () => void;
  loadLatest(): Promise<PersistedWorkspaceSnapshot | null>;
  saveLatest(snapshot: PersistedWorkspaceSnapshot): Promise<void>;
  listRecoveryMetas(): Promise<RecoverySnapshotMeta[]>;
  getRecoverySnapshot(id: string): Promise<StoredRecoverySnapshot | null>;
  saveRecoverySnapshot(entry: StoredRecoverySnapshot): Promise<RecoverySnapshotMeta[]>;
  deleteRecoverySnapshot(id: string): Promise<RecoverySnapshotMeta[]>;
  loadUndoJournal(): Promise<PersistedUndoJournal>;
  saveUndoJournal(journal: PersistedUndoJournal): Promise<void>;
  loadClosedWindows(): Promise<ClosedWindowRecord[]>;
  saveClosedWindows(records: ClosedWindowRecord[]): Promise<void>;
}

function parseLatest(raw: unknown): PersistedWorkspaceSnapshot | null {
  const res = v.safeParse(PersistedWorkspaceSnapshotSchema, raw);
  return res.success ? res.output : null;
}

function parseRecovery(raw: unknown): StoredRecoverySnapshot | null {
  const res = v.safeParse(StoredRecoverySnapshotSchema, raw);
  return res.success ? res.output : null;
}

/** Snapshots beyond the limit of their kind, oldest first out. The baseline is never removed. */
function selectExpiredSnapshots(newestFirst: StoredRecoverySnapshot[]): StoredRecoverySnapshot[] {
  const ofKind = (...reasons: Array<RecoverySnapshotMeta['reason']>) =>
    newestFirst.filter((entry) => reasons.includes(entry.meta.reason));
  return [
    ...ofKind('ambiguous_restart').slice(MAX_RECOVERY_SNAPSHOTS),
    ...ofKind('scheduled').slice(MAX_SCHEDULED_SNAPSHOTS),
    ...ofKind('manual', 'imported').slice(MAX_USER_SNAPSHOTS),
  ];
}

function parseUndoJournal(raw: unknown): PersistedUndoJournal {
  const res = v.safeParse(PersistedUndoJournalSchema, raw);
  return res.success ? res.output : emptyUndoJournal();
}

export function createWorkspacePersistence(
  driver: WorkspacePersistenceDriver,
): WorkspacePersistence {
  async function loadAllValidRecovery(): Promise<StoredRecoverySnapshot[]> {
    try {
      const raws = await driver.listRecovery();
      const valid: StoredRecoverySnapshot[] = [];
      for (const raw of raws) {
        const parsed = parseRecovery(raw);
        if (parsed) valid.push(parsed);
      }
      valid.sort((a, b) => b.meta.createdAt - a.meta.createdAt);
      return valid;
    } catch {
      return [];
    }
  }

  return {
    async loadLatest() {
      try {
        return parseLatest(await driver.getLatest());
      } catch {
        return null;
      }
    },

    async saveLatest(snapshot) {
      try {
        await driver.putLatest(snapshot);
      } catch (err) {
        console.warn('[nested-tabs] Failed to save durable snapshot:', err);
        this.onWriteFailed?.();
      }
    },

    async listRecoveryMetas() {
      const all = await loadAllValidRecovery();
      return all.map((entry) => entry.meta);
    },

    async getRecoverySnapshot(id) {
      if (driver.getRecoveryById) {
        try {
          return parseRecovery(await driver.getRecoveryById(id));
        } catch {
          return null;
        }
      }
      const all = await loadAllValidRecovery();
      return all.find((entry) => entry.meta.id === id) ?? null;
    },

    async saveRecoverySnapshot(entry) {
      try {
        await driver.putRecovery(entry);
        const all = await loadAllValidRecovery();
        const toDelete = selectExpiredSnapshots(all);
        if (toDelete.length > 0) {
          const deleteIds = new Set(toDelete.map((x) => x.meta.id));
          for (const old of toDelete) {
            await driver.deleteRecovery(old.meta.id);
          }
          return all.filter((x) => !deleteIds.has(x.meta.id)).map((x) => x.meta);
        }
        return all.map((x) => x.meta);
      } catch (err) {
        console.warn('[nested-tabs] Failed to save recovery snapshot:', err);
        this.onWriteFailed?.();
        return this.listRecoveryMetas();
      }
    },

    async deleteRecoverySnapshot(id) {
      try {
        await driver.deleteRecovery(id);
      } catch (err) {
        console.warn('[nested-tabs] Failed to delete recovery snapshot:', err);
        this.onWriteFailed?.();
      }
      return this.listRecoveryMetas();
    },

    async loadUndoJournal() {
      if (!driver.getUndoJournal) return emptyUndoJournal();
      try {
        return parseUndoJournal(await driver.getUndoJournal());
      } catch {
        return emptyUndoJournal();
      }
    },

    async saveUndoJournal(journal) {
      if (!driver.putUndoJournal) return;
      try {
        await driver.putUndoJournal(journal);
      } catch (err) {
        console.warn('[nested-tabs] Failed to save undo journal:', err);
        this.onWriteFailed?.();
      }
    },

    async loadClosedWindows() {
      try {
        const res = v.safeParse(ClosedWindowsSchema, await driver.getClosedWindows?.());
        return res.success ? res.output : [];
      } catch {
        return [];
      }
    },

    async saveClosedWindows(records) {
      try {
        await driver.putClosedWindows?.(records);
      } catch (err) {
        console.warn('[nested-tabs] Failed to save closed windows:', err);
        this.onWriteFailed?.();
      }
    },
  };
}

export function createIdbWorkspacePersistence(
  openDbImpl: typeof openDB = openDB,
): WorkspacePersistence {
  let dbPromise: Promise<IDBPDatabase> | null = null;

  function getDb(): Promise<IDBPDatabase> {
    if (!dbPromise) {
      const pending = openDbImpl(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(STORE_STATE)) {
            db.createObjectStore(STORE_STATE);
          }
          if (!db.objectStoreNames.contains(STORE_RECOVERY)) {
            db.createObjectStore(STORE_RECOVERY, { keyPath: 'meta.id' });
          }
          if (!db.objectStoreNames.contains(STORE_UNDO)) {
            db.createObjectStore(STORE_UNDO);
          }
        },
        terminated() {
          if (dbPromise === pending) {
            dbPromise = null;
          }
        },
      }).catch((err) => {
        if (dbPromise === pending) {
          dbPromise = null;
        }
        throw err;
      });
      dbPromise = pending;
    }
    return dbPromise;
  }

  if (typeof indexedDB === 'undefined') {
    return createWorkspacePersistence({
      getLatest: async () => null,
      putLatest: async () => {},
      listRecovery: async () => [],
      getRecoveryById: async () => undefined,
      putRecovery: async () => {},
      deleteRecovery: async () => {},
      getUndoJournal: async () => undefined,
      putUndoJournal: async () => {},
    });
  }

  return createWorkspacePersistence({
    async getLatest() {
      const db = await getDb();
      return db.get(STORE_STATE, LATEST_KEY);
    },
    async putLatest(snapshot) {
      const db = await getDb();
      await db.put(STORE_STATE, snapshot, LATEST_KEY);
    },
    async listRecovery() {
      const db = await getDb();
      return db.getAll(STORE_RECOVERY);
    },
    async getRecoveryById(id) {
      const db = await getDb();
      return db.get(STORE_RECOVERY, id);
    },
    async putRecovery(entry) {
      const db = await getDb();
      await db.put(STORE_RECOVERY, entry);
    },
    async deleteRecovery(id) {
      const db = await getDb();
      await db.delete(STORE_RECOVERY, id);
    },
    async getUndoJournal() {
      const db = await getDb();
      return db.get(STORE_UNDO, UNDO_KEY);
    },
    async putUndoJournal(journal) {
      const db = await getDb();
      await db.put(STORE_UNDO, journal, UNDO_KEY);
    },
    async getClosedWindows() {
      const db = await getDb();
      return db.get(STORE_STATE, CLOSED_WINDOWS_KEY);
    },
    async putClosedWindows(records) {
      const db = await getDb();
      await db.put(STORE_STATE, records, CLOSED_WINDOWS_KEY);
    },
  });
}
