import { describe, expect, it } from 'vitest';
import {
  createIdbWorkspacePersistence,
  createWorkspacePersistence,
  type WorkspacePersistenceDriver,
} from '../../src/background/persistence';
import {
  captureUndoCheckpoint,
  MAX_UNDO_ENTRIES,
  popRedoEntry,
  popUndoEntry,
  pushUndoEntry,
  summarizeUndoJournal,
  UNDO_TTL_MS,
  type PersistedUndoJournal,
} from '../../src/core/undo';
import type { WindowTreeSnapshot } from '../../src/core/types';

function sampleWindows(title: string): WindowTreeSnapshot[] {
  return [
    {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            { nodeId: 'f-1', kind: 'folder', title, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    },
  ];
}

describe('undo journal pure primitives', () => {
  it('clears redoStack on push, caps at 100 entries, prunes entries older than 7 days, and pops undo/redo cleanly', () => {
    const now = 1_700_000_000_000;
    const before = captureUndoCheckpoint(sampleWindows('Before'), new Set(['f-1']));
    const after = captureUndoCheckpoint(sampleWindows('After'), new Set());

    let journal: PersistedUndoJournal = { version: 1, undoStack: [], redoStack: [] };

    // Push an expired entry + 102 fresh entries -> expired pruned, capped at 100
    journal = pushUndoEntry(
      journal,
      { id: 'old', label: 'Old', createdAt: now - UNDO_TTL_MS - 1, before, after },
      now,
    );
    for (let i = 1; i <= MAX_UNDO_ENTRIES + 2; i++) {
      journal = pushUndoEntry(
        journal,
        { id: `u-${i}`, label: `Op ${i}`, createdAt: now + i, before, after },
        now + i,
      );
    }

    expect(journal.undoStack).toHaveLength(MAX_UNDO_ENTRIES);
    expect(journal.undoStack.some((e) => e.id === 'old')).toBe(false);
    expect(journal.undoStack.at(-1)?.id).toBe(`u-${MAX_UNDO_ENTRIES + 2}`);

    const popped = popUndoEntry(journal, now + 200);
    expect(popped.entry?.id).toBe(`u-${MAX_UNDO_ENTRIES + 2}`);
    expect(popped.journal.redoStack).toHaveLength(1);
    expect(summarizeUndoJournal(popped.journal, now + 200)).toEqual({
      canUndo: true,
      canRedo: true,
      undoLabel: `Op ${MAX_UNDO_ENTRIES + 1}`,
      redoLabel: `Op ${MAX_UNDO_ENTRIES + 2}`,
    });

    // Pushing a new entry clears redoStack
    const afterNew = pushUndoEntry(
      popped.journal,
      { id: 'new-op', label: 'New Op', createdAt: now + 300, before, after },
      now + 300,
    );
    expect(afterNew.redoStack).toHaveLength(0);

    const popped2 = popUndoEntry(afterNew, now + 300);
    const redone = popRedoEntry(popped2.journal, now + 300);
    expect(redone.entry?.id).toBe('new-op');
    expect(redone.journal.redoStack).toHaveLength(0);
  });
});

describe('undo journal persistence & DB v2 upgrade', () => {
  it('survives corrupt undo journal records and upgrades IndexedDB schema to version 2 with undo_journal store', async () => {
    let rawUndo: unknown = { corrupt: true };
    const driver: WorkspacePersistenceDriver = {
      getLatest: async () => null,
      putLatest: async () => {},
      listRecovery: async () => [],
      putRecovery: async () => {},
      deleteRecovery: async () => {},
      getUndoJournal: async () => rawUndo,
      putUndoJournal: async (j) => {
        rawUndo = j;
      },
    } as WorkspacePersistenceDriver;

    const persistence = createWorkspacePersistence(driver) as ReturnType<
      typeof createWorkspacePersistence
    > & {
      loadUndoJournal(): Promise<PersistedUndoJournal>;
      saveUndoJournal(j: PersistedUndoJournal): Promise<void>;
    };

    expect(await persistence.loadUndoJournal()).toEqual({
      version: 1,
      undoStack: [],
      redoStack: [],
    });

    const validJournal: PersistedUndoJournal = {
      version: 1,
      undoStack: [
        {
          id: 'e1',
          label: 'Create folder',
          createdAt: 1000,
          before: captureUndoCheckpoint(sampleWindows('A'), new Set()),
          after: captureUndoCheckpoint(sampleWindows('B'), new Set()),
        },
      ],
      redoStack: [],
    };
    await persistence.saveUndoJournal(validJournal);
    expect(await persistence.loadUndoJournal()).toEqual(validJournal);

    // Verify DB_VERSION = 2 upgrade creates undo_journal while keeping existing stores
    const savedIndexedDb = globalThis.indexedDB;
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {};
    const createdStores = new Set<string>(['workspace_state', 'recovery_snapshots']);
    let requestedVersion = 0;
    const fakeOpenDb = async (
      _name: string,
      version: number,
      opts?: { upgrade?: (db: { objectStoreNames: { contains: (n: string) => boolean }; createObjectStore: (n: string, o?: unknown) => void }) => void },
    ) => {
      requestedVersion = version;
      opts?.upgrade?.({
        objectStoreNames: { contains: (n) => createdStores.has(n) },
        createObjectStore: (n) => {
          createdStores.add(n);
        },
      });
      return {
        get: async () => validJournal,
        put: async () => {},
        getAll: async () => [],
        delete: async () => {},
      };
    };
    try {
      const idbP = (
        createIdbWorkspacePersistence as unknown as (
          fn: typeof fakeOpenDb,
        ) => ReturnType<typeof createIdbWorkspacePersistence> & {
          loadUndoJournal(): Promise<PersistedUndoJournal>;
        }
      )(fakeOpenDb);
      const loaded = await idbP.loadUndoJournal();
      expect(requestedVersion).toBe(2);
      expect(createdStores.has('undo_journal')).toBe(true);
      expect(loaded).toEqual(validJournal);
    } finally {
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = savedIndexedDb;
    }
  });
});
