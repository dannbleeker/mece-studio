import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDoc } from '../domain/factory';
import { CURRENT_SCHEMA_VERSION } from '../domain/migrations';
import {
  docName,
  loadDocById,
  loadSettings,
  loadUserTemplates,
  loadWorkspace,
  parseDoc,
  removeDocById,
  saveDocById,
  saveLibrary,
  saveSettings,
  saveUserTemplates,
} from './storage';

// In-memory localStorage so the persistence paths run in the node test env.
function makeLocalStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? (m.get(k) as string) : null),
    key: (i) => Array.from(m.keys())[i] ?? null,
    removeItem: (k) => {
      m.delete(k);
    },
    setItem: (k, v) => {
      m.set(k, String(v));
    },
  };
}

beforeEach(() => vi.stubGlobal('localStorage', makeLocalStorage()));
afterEach(() => vi.unstubAllGlobals());

describe('storage', () => {
  it('saves, loads, and removes a document by id', () => {
    const doc = createDoc('Q', 1);
    saveDocById(doc);
    expect(loadDocById(doc.id)?.rootId).toBe(doc.rootId);
    removeDocById(doc.id);
    expect(loadDocById(doc.id)).toBeNull();
  });

  it('persists and restores the workspace (library + active doc)', () => {
    const doc = createDoc('Root Q', 1);
    saveDocById(doc);
    saveLibrary({ activeId: doc.id, docs: [{ id: doc.id, name: docName(doc, 'Untitled tree') }] });
    const ws = loadWorkspace('Untitled tree');
    expect(ws?.doc?.rootId).toBe(doc.rootId);
    expect(ws?.library.docs).toHaveLength(1);
    expect(ws?.library.activeId).toBe(doc.id);
  });

  it('falls back to the first doc when the active id is stale', () => {
    const doc = createDoc('Q', 1);
    saveDocById(doc);
    saveLibrary({ activeId: 'gone', docs: [{ id: doc.id, name: 'Q' }] });
    expect(loadWorkspace('Untitled tree')?.library.activeId).toBe(doc.id);
  });

  it('returns null when nothing is stored', () => {
    expect(loadWorkspace('Untitled tree')).toBeNull();
  });

  it('loads an emptied library as an empty state, not a reseeded starter', () => {
    saveLibrary({ activeId: '', docs: [] });
    const ws = loadWorkspace('Untitled tree');
    expect(ws).not.toBeNull();
    expect(ws?.library.docs).toHaveLength(0);
    expect(ws?.doc).toBeNull();
  });

  it('migrates a legacy single-document save into the library', () => {
    const legacy = createDoc('Legacy tree', 1);
    localStorage.setItem('mece-studio:doc:v1', JSON.stringify(legacy));
    const ws = loadWorkspace('Untitled tree');
    expect(ws?.doc?.rootId).toBe(legacy.rootId);
    expect(ws?.library.docs).toHaveLength(1);
    expect(ws?.library.docs[0]?.id).toBe(legacy.id);
    expect(localStorage.getItem('mece-studio:doc:v1')).toBeNull(); // legacy key cleared
    expect(loadDocById(legacy.id)?.rootId).toBe(legacy.rootId); // re-saved under its own key
  });

  // The migration copies the legacy tree to its new key and then deletes the old
  // one. `writeJson` swallows a quota failure, so deleting unconditionally meant a
  // full localStorage erased the user's only tree: the copy never written, the
  // original removed, nothing left to recover from. A failed copy must leave the
  // legacy key exactly where it is so the next run can try again.
  it('keeps the legacy save when the migrating copy cannot be written', () => {
    const legacy = createDoc('Legacy tree', 1);
    const base = makeLocalStorage();
    vi.stubGlobal('localStorage', {
      ...base,
      getItem: (k: string) => base.getItem(k),
      removeItem: (k: string) => base.removeItem(k),
      setItem: (k: string, v: string) => {
        // Everything writes except the copy itself — the shape of a quota failure
        // that hits when the new key would push the origin over its budget.
        if (k.startsWith('mece-studio:doc:') && k !== 'mece-studio:doc:v1') {
          throw new DOMException('quota', 'QuotaExceededError');
        }
        base.setItem(k, v);
      },
    });
    localStorage.setItem('mece-studio:doc:v1', JSON.stringify(legacy));

    loadWorkspace('Untitled');

    expect(localStorage.getItem('mece-studio:doc:v1')).not.toBeNull();
  });

  it('parses a valid document and rejects junk', () => {
    const doc = createDoc('Q', 1);
    expect(parseDoc(JSON.stringify(doc))?.rootId).toBe(doc.rootId);
    expect(parseDoc('{"not":"a doc"}')).toBeNull();
    expect(parseDoc('null')).toBeNull(); // parses to null → rejected by the null guard
    expect(parseDoc('not json')).toBeNull();
  });

  it('migrates an unversioned saved doc on load', () => {
    const { schemaVersion: _omit, ...unversioned } = createDoc('Old Q', 1);
    localStorage.setItem(`mece-studio:doc:${unversioned.id}`, JSON.stringify(unversioned));
    const loaded = loadDocById(unversioned.id);
    expect(loaded?.rootId).toBe(unversioned.rootId);
    expect(loaded?.schemaVersion).toBe(1); // stamped by the migration runner
  });

  it('migrates an unversioned doc through parseDoc (file import path)', () => {
    const { schemaVersion: _omit, ...unversioned } = createDoc('Imported', 1);
    expect(parseDoc(JSON.stringify(unversioned))?.schemaVersion).toBe(1);
  });

  it('round-trips settings and falls back to defaults for bad values', () => {
    saveSettings({
      locale: 'en',
      sortSiblingsByPriority: true,
      strictOverlap: false,
      formulaTolerance: 0.02,
    });
    const s = loadSettings();
    expect(s.sortSiblingsByPriority).toBe(true);
    expect(s.formulaTolerance).toBe(0.02);

    localStorage.setItem('mece-studio:settings:v1', JSON.stringify({ formulaTolerance: 'bad' }));
    expect(loadSettings().formulaTolerance).toBe(0.005);
    expect(loadSettings().sortSiblingsByPriority).toBe(false);
  });

  it('names a document by its root label, with a blank fallback', () => {
    expect(docName(createDoc('My question', 1), 'Untitled tree')).toBe('My question');
    expect(docName(createDoc('   ', 1), 'Untitled tree')).toBe('Untitled tree');
  });

  it('keeps the library and falls back to a loadable doc when the active blob is missing', () => {
    const a = createDoc('A', 1);
    const b = createDoc('B', 1);
    saveDocById(a);
    saveDocById(b);
    saveLibrary({
      activeId: a.id,
      docs: [
        { id: a.id, name: 'A' },
        { id: b.id, name: 'B' },
      ],
    });
    removeDocById(a.id); // active blob gone (e.g. a swallowed quota-save)

    const ws = loadWorkspace('Untitled tree');
    expect(ws).not.toBeNull();
    expect(ws?.library.docs).toHaveLength(2); // library NOT wiped
    expect(ws?.doc?.id).toBe(b.id); // fell back to the loadable doc
    expect(ws?.library.activeId).toBe(b.id);
  });

  it('drops an unreadable library entry without losing the others', () => {
    const doc = createDoc('Q', 1);
    saveDocById(doc);
    localStorage.setItem(
      'mece-studio:library:v1',
      JSON.stringify({ activeId: doc.id, docs: [null, { id: 3 }, { id: doc.id, name: 'Q' }] })
    );
    expect(loadWorkspace('Untitled tree')?.library.docs).toEqual([{ id: doc.id, name: 'Q' }]);
  });

  it('loads a blob under the id it is listed by', () => {
    const doc = createDoc('Q', 1);
    localStorage.setItem('mece-studio:doc:listed', JSON.stringify(doc));
    expect(loadDocById('listed')?.id).toBe('listed');
  });

  it('rejects a document whose root node is missing', () => {
    const doc = createDoc('Q', 1);
    const broken = JSON.stringify({ ...doc, nodes: {} }); // rootId no longer a node key
    expect(parseDoc(broken)).toBeNull();
  });

  describe('user templates', () => {
    it('round-trips saved templates', () => {
      const doc = createDoc('Template root', 1);
      saveUserTemplates([{ id: 't1', name: 'Mine', doc }]);
      const loaded = loadUserTemplates();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.name).toBe('Mine');
      expect(loaded[0]?.doc.rootId).toBe(doc.rootId);
    });

    it('migrates a template document, like any other stored doc', () => {
      // A template saved before schema versioning existed. It must come back
      // stamped at the current version — templates are as old as the trees
      // beside them, so they take the same migration seam.
      const { schemaVersion: _omitted, ...unversioned } = createDoc('Old', 1);
      localStorage.setItem(
        'mece-studio:userTemplates:v1',
        JSON.stringify([{ id: 't1', name: 'Legacy', doc: unversioned }])
      );
      expect(loadUserTemplates()[0]?.doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    });

    it('drops a template whose document is unloadable, keeping the rest', () => {
      const good = createDoc('Good', 1);
      localStorage.setItem(
        'mece-studio:userTemplates:v1',
        JSON.stringify([
          { id: 'bad', name: 'Broken', doc: { rootId: 'r', nodes: {}, splits: {} } },
          { id: 'ok', name: 'Good', doc: good },
        ])
      );
      const loaded = loadUserTemplates();
      expect(loaded.map((t) => t.id)).toEqual(['ok']);
    });
  });
});
