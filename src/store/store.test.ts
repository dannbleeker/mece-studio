import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDoc } from '../domain/factory';
import {
  addChild,
  childrenOf,
  setDecomposition,
  setNodeValue,
  setOperator,
  splitOf,
} from '../domain/tree';
import {
  docName,
  loadDocById,
  loadUserTemplates,
  saveDocById,
  saveLibrary,
  saveUserTemplates,
} from '../services/storage';
import { useStore } from './index';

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

// The store is a singleton seeded at import; reset to that clean state per test,
// with a fresh in-memory localStorage so the persistence paths (switchDoc /
// deleteDoc) can load saved documents.
const FRESH = useStore.getState();
const s = () => useStore.getState();
beforeEach(() => {
  vi.stubGlobal('localStorage', makeLocalStorage());
  useStore.setState(FRESH, true);
  saveDocById(s().doc);
  saveLibrary({ activeId: s().activeId, docs: s().library });
});
afterEach(() => vi.unstubAllGlobals());

// A formula split that misses reconciliation by 1% (60 + 39 vs 100).
function formulaDoc() {
  let doc = createDoc('Profit', 0);
  doc = setNodeValue(doc, doc.rootId, { amount: 100 });
  const a = addChild(doc, doc.rootId, 'A');
  doc = a.doc;
  const b = addChild(doc, doc.rootId, 'B');
  doc = b.doc;
  doc = setNodeValue(doc, a.childId, { amount: 60 });
  doc = setNodeValue(doc, b.childId, { amount: 39 });
  doc = setDecomposition(doc, doc.rootId, 'formula');
  return setOperator(doc, doc.rootId, 'sum');
}

describe('store', () => {
  it('adds a child and undoes / redoes it', () => {
    const n = () => Object.keys(s().doc.nodes).length;
    const before = n();
    s().addChild(s().doc.rootId, 'Child');
    expect(n()).toBe(before + 1);
    expect(s().canUndo()).toBe(true);

    s().undo();
    expect(n()).toBe(before);
    expect(s().canRedo()).toBe(true);

    s().redo();
    expect(n()).toBe(before + 1);
  });

  it('re-evaluates the active doc when the formula tolerance changes', () => {
    s().openDoc(formulaDoc());
    const rootId = s().doc.rootId;
    const ce = () => splitOf(s().doc, rootId)?.mece.exhaustive.state;
    expect(ce()).toBe('warn'); // 1% off > default 0.5%
    s().setSettings({ formulaTolerance: 0.02 });
    expect(ce()).toBe('pass'); // now within 2%
    expect(s().settings.formulaTolerance).toBe(0.02);
  });

  it('toggles a settings flag', () => {
    expect(s().settings.sortSiblingsByPriority).toBe(false);
    s().setSettings({ sortSiblingsByPriority: true });
    expect(s().settings.sortSiblingsByPriority).toBe(true);
  });

  it('duplicates a subtree as a sibling and selects the copy', () => {
    s().addChild(s().doc.rootId, 'Original');
    const orig = childrenOf(s().doc, s().doc.rootId)[0];
    if (!orig) throw new Error('no child');
    s().duplicateNode(orig.id);
    expect(childrenOf(s().doc, s().doc.rootId)).toHaveLength(2);
    expect(s().selectedId).not.toBeNull();
    expect(s().selectedId).not.toBe(orig.id);
  });

  it('toggleSelect builds and narrows the multi-selection', () => {
    s().addChild(s().doc.rootId, 'A');
    s().addChild(s().doc.rootId, 'B');
    const kids = childrenOf(s().doc, s().doc.rootId);
    const a = kids[0];
    const b = kids[1];
    if (!a || !b) throw new Error('missing children');
    s().select(a.id);
    expect(s().selectedIds).toEqual([a.id]);
    s().toggleSelect(b.id);
    expect(s().selectedIds).toEqual([a.id, b.id]);
    expect(s().selectedId).toBe(b.id);
    s().toggleSelect(a.id);
    expect(s().selectedIds).toEqual([b.id]);
  });

  it('setSelectedIds replaces the selection and tracks the primary', () => {
    s().addChild(s().doc.rootId, 'A');
    s().addChild(s().doc.rootId, 'B');
    const kids = childrenOf(s().doc, s().doc.rootId);
    const a = kids[0];
    const b = kids[1];
    if (!a || !b) throw new Error('missing children');
    s().setSelectedIds([a.id, b.id]);
    expect(s().selectedIds).toEqual([a.id, b.id]);
    expect(s().selectedId).toBe(b.id); // primary = last in the set
    s().setSelectedIds([]);
    expect(s().selectedIds).toEqual([]);
    expect(s().selectedId).toBeNull();
  });

  it('removeNodes deletes the whole selection in one undo step', () => {
    s().addChild(s().doc.rootId, 'A');
    s().addChild(s().doc.rootId, 'B');
    const ids = childrenOf(s().doc, s().doc.rootId).map((k) => k.id);
    const before = s().past.length;
    s().removeNodes(ids);
    expect(childrenOf(s().doc, s().doc.rootId)).toHaveLength(0);
    expect(s().past.length).toBe(before + 1);
  });

  it('removes a node and clears the selection when it was selected', () => {
    s().addChild(s().doc.rootId, 'Doomed');
    const child = childrenOf(s().doc, s().doc.rootId)[0];
    if (!child) throw new Error('no child');
    s().select(child.id);
    s().removeNode(child.id);
    expect(childrenOf(s().doc, s().doc.rootId)).toHaveLength(0);
    expect(s().selectedId).toBeNull();
  });

  it('opens a new tree into the library and drops a non-active one', () => {
    const start = s().library.length;
    s().newDoc();
    expect(s().library).toHaveLength(start + 1);
    const activeId = s().activeId;
    const other = s().library.find((e) => e.id !== activeId);
    if (!other) throw new Error('expected a second doc');
    s().deleteDoc(other.id);
    expect(s().library).toHaveLength(start);
    expect(s().activeId).toBe(activeId); // the active doc is untouched
  });

  it('setRootQuestion renames the root and syncs the library entry name', () => {
    s().setRootQuestion('Where is margin leaking?');
    expect(s().doc.nodes[s().doc.rootId]?.label).toBe('Where is margin leaking?');
    const entry = s().library.find((e) => e.id === s().activeId);
    expect(entry?.name).toBe('Where is margin leaking?');
  });

  it('setAmount sets a value, preserves the unit, then clears it', () => {
    const root = s().doc.rootId;
    s().setAmount(root, 100);
    expect(s().doc.nodes[root]?.value).toEqual({ amount: 100 });
    s().setUnit(root, 'DKK');
    expect(s().doc.nodes[root]?.value).toEqual({ amount: 100, unit: 'DKK' });
    s().setAmount(root, 250); // a new amount keeps the existing unit
    expect(s().doc.nodes[root]?.value).toEqual({ amount: 250, unit: 'DKK' });
    s().setAmount(root, undefined); // undefined clears the value entirely
    expect(s().doc.nodes[root]?.value).toBeUndefined();
  });

  it('setUnit("") clears just the unit, keeping the amount', () => {
    const root = s().doc.rootId;
    s().setAmount(root, 100);
    s().setUnit(root, 'DKK');
    expect(s().doc.nodes[root]?.value).toEqual({ amount: 100, unit: 'DKK' });
    s().setUnit(root, ''); // empty unit drops the unit but keeps the amount
    expect(s().doc.nodes[root]?.value).toEqual({ amount: 100 });
  });

  it('setUnit is a no-op (no history entry) when the node has no amount', () => {
    s().addChild(s().doc.rootId, 'No value');
    const child = childrenOf(s().doc, s().doc.rootId)[0];
    if (!child) throw new Error('no child');
    const before = s().doc;
    s().setUnit(child.id, 'kg');
    expect(s().doc).toBe(before); // same reference — the apply() no-op guard held
    expect(s().doc.nodes[child.id]?.value).toBeUndefined();
  });

  it('setStatus and setPriority annotate a node, each undoable independently', () => {
    s().addChild(s().doc.rootId, 'Claim');
    const claim = childrenOf(s().doc, s().doc.rootId)[0];
    if (!claim) throw new Error('no child');
    s().setStatus(claim.id, 'supported');
    expect(s().doc.nodes[claim.id]?.status).toBe('supported');
    s().setPriority(claim.id, { impact: 'high', ease: 'high' });
    expect(s().doc.nodes[claim.id]?.priority).toEqual({ impact: 'high', ease: 'high' });
    s().undo(); // undo only the priority; status stays
    expect(s().doc.nodes[claim.id]?.priority).toBeUndefined();
    expect(s().doc.nodes[claim.id]?.status).toBe('supported');
  });

  it('adds, updates, and removes evidence on a node', () => {
    const root = s().doc.rootId;
    s().addEvidence(root, 'Survey n=200', true, 'strong');
    const added = s().doc.nodes[root]?.evidence ?? [];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ summary: 'Survey n=200', supports: true, strength: 'strong' });
    const id = added[0]?.id;
    if (!id) throw new Error('no evidence id');
    s().updateEvidence(root, id, { summary: 'Survey n=400', supports: false });
    expect(s().doc.nodes[root]?.evidence[0]).toMatchObject({
      summary: 'Survey n=400',
      supports: false,
    });
    s().removeEvidence(root, id);
    expect(s().doc.nodes[root]?.evidence ?? []).toHaveLength(0);
  });

  it('toggles collapse on one node and collapses / expands the whole tree', () => {
    s().addChild(s().doc.rootId, 'Parent');
    const parent = childrenOf(s().doc, s().doc.rootId)[0];
    if (!parent) throw new Error('no parent');
    s().addChild(parent.id, 'Kid'); // parent now has a child → it is collapsible
    expect(s().doc.nodes[parent.id]?.collapsed).toBeFalsy();
    s().toggleCollapse(parent.id);
    expect(s().doc.nodes[parent.id]?.collapsed).toBeTruthy();
    s().expandAll();
    expect(s().doc.nodes[parent.id]?.collapsed).toBeFalsy();
    s().collapseAll();
    expect(s().doc.nodes[parent.id]?.collapsed).toBeTruthy();
  });

  it('reorders a sibling up and back down', () => {
    s().addChild(s().doc.rootId, 'First');
    s().addChild(s().doc.rootId, 'Second');
    const labels = () => childrenOf(s().doc, s().doc.rootId).map((c) => c.label);
    expect(labels()).toEqual(['First', 'Second']);
    const second = childrenOf(s().doc, s().doc.rootId)[1];
    if (!second) throw new Error('no second');
    s().moveSibling(second.id, 'up');
    expect(labels()).toEqual(['Second', 'First']);
    s().moveSibling(second.id, 'down');
    expect(labels()).toEqual(['First', 'Second']);
  });

  it('decompose seeds starter children and sets the split type', () => {
    const root = s().doc.rootId;
    expect(childrenOf(s().doc, root)).toHaveLength(0);
    s().decompose(root, 'binary');
    expect(childrenOf(s().doc, root).length).toBeGreaterThan(0);
    expect(splitOf(s().doc, root)?.decomposition).toBe('binary');
  });

  it('sets the decomposition type and formula operator through the store', () => {
    const root = s().doc.rootId;
    s().addChild(root, 'A');
    s().addChild(root, 'B'); // a second child gives the root a real split
    s().setDecomposition(root, 'formula');
    expect(splitOf(s().doc, root)?.decomposition).toBe('formula');
    s().setOperator(root, 'product');
    expect(splitOf(s().doc, root)?.operator).toBe('product');
  });

  it('switchDoc loads another saved document and makes it active', () => {
    s().newDoc(); // creates + activates B (persisted)
    const b = s().activeId;
    const a = s().library.find((e) => e.id !== b)?.id ?? '';
    s().switchDoc(a);
    expect(s().activeId).toBe(a);
    expect(s().doc.id).toBe(a);
  });

  it('deleting the active document reopens another from the library', () => {
    s().newDoc(); // B active; library [A, B]
    const b = s().activeId;
    s().deleteDoc(b);
    expect(s().activeId).not.toBe(b);
    expect(s().library.some((e) => e.id === b)).toBe(false);
  });

  it('deleting the only document empties the library and returns to Start', () => {
    expect(s().library).toHaveLength(1);
    s().setView('workspace');
    s().deleteDoc(s().activeId);
    expect(s().library).toHaveLength(0);
    expect(s().activeId).toBe('');
    expect(s().view).toBe('start'); // no reseeded starter — land on the empty gallery
    // A blank workspace doc remains so the canvas stays type-safe, but it isn't listed.
    expect(s().library.some((e) => e.id === s().doc.id)).toBe(false);
  });

  it('undo / redo are no-ops with empty history', () => {
    const doc = s().doc;
    expect(s().canUndo()).toBe(false);
    expect(s().canRedo()).toBe(false);
    s().undo();
    s().redo();
    expect(s().doc).toBe(doc);
  });

  it('renameDoc renames a non-active tree + its library entry, without switching to it', () => {
    s().newDoc(); // B active; library [A, B]
    const a = s().library.find((e) => e.id !== s().activeId)?.id ?? '';
    const activeBefore = s().activeId;
    s().renameDoc(a, 'Renamed offline');
    expect(docName(loadDocById(a) ?? s().doc, 'Untitled tree')).toBe('Renamed offline');
    expect(s().library.find((e) => e.id === a)?.name).toBe('Renamed offline');
    expect(s().activeId).toBe(activeBefore); // the open tree is untouched
  });

  it('renameDoc on the active tree updates the live doc; empty name is a no-op', () => {
    s().renameDoc(s().activeId, 'Live rename');
    expect(s().doc.nodes[s().doc.rootId]?.label).toBe('Live rename');
    const before = s().doc;
    s().renameDoc(s().activeId, '   ');
    expect(s().doc).toBe(before);
  });

  it('duplicateDoc copies a tree into the library as "(copy)" without opening it', () => {
    const before = s().library.length;
    const activeBefore = s().activeId;
    s().duplicateDoc(s().activeId);
    expect(s().library).toHaveLength(before + 1);
    expect(s().activeId).toBe(activeBefore); // no switch
    expect(s().library.some((e) => e.name.endsWith('(copy)'))).toBe(true);
  });

  it('setReviewOpen toggles the dock; opening another tree closes it', () => {
    s().setReviewOpen(true);
    expect(s().reviewOpen).toBe(true);
    s().newDoc(); // activate() resets the dock
    expect(s().reviewOpen).toBe(false);
  });

  it('locate selects a node and bumps the locate nonce', () => {
    s().addChild(s().doc.rootId, 'Branch');
    const id = childrenOf(s().doc, s().doc.rootId)[0]?.id;
    if (!id) throw new Error('no child');
    const before = s().locateNonce;
    s().locate(id);
    expect(s().selectedId).toBe(id);
    expect(s().locateNonce).toBe(before + 1);
  });

  it('addChildren adds several children in one undoable step', () => {
    const root = s().doc.rootId;
    s().addChildren(root, ['Pricing', '  ', 'Demand', 'Distribution']);
    expect(childrenOf(s().doc, root).map((n) => n.label)).toEqual([
      'Pricing',
      'Demand',
      'Distribution',
    ]); // blank line skipped
    s().undo();
    expect(childrenOf(s().doc, root)).toHaveLength(0); // a single undo removes them all
  });

  describe('tabs', () => {
    it('opens a tab per tree and switches between them', () => {
      const first = s().activeId;
      expect(s().openTabs).toContain(first);
      s().newDoc();
      const second = s().activeId;
      expect(s().openTabs).toEqual([first, second]);

      s().switchDoc(first);
      expect(s().activeId).toBe(first);
      expect(s().openTabs).toEqual([first, second]); // switching doesn't add a tab
    });

    it('closes a background tab without changing the active one', () => {
      const first = s().activeId;
      s().newDoc();
      const second = s().activeId;
      s().closeTab(first);
      expect(s().openTabs).toEqual([second]);
      expect(s().activeId).toBe(second);
    });

    it('closing the active tab opens a neighbour', () => {
      const first = s().activeId;
      s().newDoc();
      const second = s().activeId;
      s().closeTab(second);
      expect(s().openTabs).toEqual([first]);
      expect(s().activeId).toBe(first);
    });

    it('closing the last tab returns to Start (the tree stays in the library)', () => {
      const only = s().activeId;
      s().closeTab(only);
      expect(s().openTabs).toEqual([]);
      expect(s().view).toBe('start');
      expect(s().library.some((e) => e.id === only)).toBe(true); // not deleted
    });

    it('deleting a tree also removes its tab', () => {
      const first = s().activeId;
      s().newDoc();
      const second = s().activeId;
      expect(s().openTabs).toEqual([first, second]);
      s().deleteDoc(second);
      expect(s().openTabs).toEqual([first]);
      expect(s().activeId).toBe(first);
    });
  });
});

describe('store — problem brief & split logic/summary', () => {
  it('sets split logic + so-what and merges the problem brief, undoably', () => {
    const root = s().doc.rootId;
    s().addChild(root, 'A');
    s().addChild(root, 'B');

    s().setSplitLogic(root, 'deductive');
    expect(splitOf(s().doc, root)?.logic).toBe('deductive');

    s().setSplitSummary(root, 'Profit squeezed both sides');
    expect(splitOf(s().doc, root)?.summary).toBe('Profit squeezed both sides');

    s().setProblemBrief({ situation: 'Stable co', complication: 'Margin fell' });
    expect(s().doc.problemBrief).toEqual({ situation: 'Stable co', complication: 'Margin fell' });

    s().undo(); // undo the brief edit
    expect(s().doc.problemBrief).toBeUndefined();
    s().redo();
    expect(s().doc.problemBrief).toEqual({ situation: 'Stable co', complication: 'Margin fell' });
  });
});

describe('store — tree mode & split order', () => {
  it('sets tree mode and split order through the store, undoably', () => {
    const root = s().doc.rootId;
    s().addChild(root, 'A');
    s().addChild(root, 'B');

    s().setTreeMode('how');
    expect(s().doc.mode).toBe('how');

    s().setSplitOrder(root, 'time');
    expect(splitOf(s().doc, root)?.order).toBe('time');

    s().undo(); // undo the order edit
    expect(splitOf(s().doc, root)?.order).toBeUndefined();
    expect(s().doc.mode).toBe('how'); // the mode edit still stands
  });
});

describe('store — history reconciles selection', () => {
  it('undo of a creation does not leave a dangling selection', () => {
    const root = s().doc.rootId;
    s().addChild(root, 'A');
    const child = childrenOf(s().doc, root)[0];
    if (!child) throw new Error('no child');
    s().select(child.id);
    expect(s().selectedId).toBe(child.id);

    s().undo(); // the child no longer exists in the restored doc
    expect(s().selectedId).not.toBe(child.id);
    const afterUndo = s().selectedId;
    expect(afterUndo === null || s().doc.nodes[afterUndo] !== undefined).toBe(true);

    s().redo(); // child restored; the selection stays valid
    const afterRedo = s().selectedId;
    expect(afterRedo === null || s().doc.nodes[afterRedo] !== undefined).toBe(true);
  });

  // Deleting the active tree when the NEXT tree's blob cannot be read back (evicted,
  // a write that hit quota, or a browser handing us no localStorage at all). The old
  // fallback activated a fabricated blank doc while persisting the unchanged library,
  // leaving `activeId` pointing at a document no entry listed: on reload the app fell
  // back to the first entry and everything typed into that blank tree was stranded in
  // a blob nothing referenced. Start is the honest destination — nothing invented,
  // nothing stranded, the remaining trees one click away.
  it('falls back to Start, not an unlisted document, when the next tree cannot be loaded', () => {
    s().newDoc();
    const before = s().library.length;
    expect(before).toBeGreaterThan(1);
    const active = s().activeId;
    // Wipe the blob of every tree we would fall back to, leaving their library
    // entries in place — exactly what a partial eviction leaves behind.
    for (const e of s().library)
      if (e.id !== active) localStorage.removeItem(`mece-studio:doc:${e.id}`);

    s().deleteDoc(active);

    expect(s().library).toHaveLength(before - 1);
    expect(s().view).toBe('start');
    // The real defect: an active id naming a document the library does not list.
    expect(s().activeId).toBe('');
    expect(s().library.some((e) => e.id === s().doc.id)).toBe(false);
  });
});

/** The persisted library index, read straight from storage. */
function persisted(): { activeId: string; docs: { id: string; name: string }[] } {
  return JSON.parse(localStorage.getItem('mece-studio:library:v1') ?? 'null');
}

describe('library index persistence — single window', () => {
  // Pins today's behaviour before the write path changes: whatever the store
  // shows as the library is exactly what a reload would read back.
  const expectInSync = () => {
    expect(persisted().docs).toEqual(s().library);
    expect(persisted().activeId).toBe(s().activeId);
  };

  it('stays in sync through new, rename, duplicate, switch and delete', () => {
    expectInSync();
    s().newDoc('Second tree');
    expectInSync();
    s().setRootQuestion('Second tree, renamed');
    expectInSync();
    const first = s().library[0]?.id ?? '';
    s().renameDoc(first, 'First tree');
    expectInSync();
    s().duplicateDoc(first);
    expectInSync();
    s().switchDoc(first);
    expectInSync();
    const second = s().library[1]?.id ?? '';
    s().deleteDoc(second);
    expectInSync();
    s().deleteDoc(s().activeId);
    expectInSync();
  });

  it('empties in sync when the last tree is deleted', () => {
    s().deleteDoc(s().activeId);
    expect(persisted()).toEqual({ activeId: '', docs: [] });
    expect(s().library).toEqual([]);
  });
});

describe('library index persistence — two windows', () => {
  // A second window shares localStorage but not this store. These helpers do
  // to storage exactly what that window's own actions would.
  function otherWindowAdds(label: string): string {
    const doc = createDoc(label, 0);
    saveDocById(doc);
    const lib = persisted();
    saveLibrary({ ...lib, docs: [...lib.docs, { id: doc.id, name: label }] });
    return doc.id;
  }
  function otherWindowDeletes(id: string) {
    localStorage.removeItem(`mece-studio:doc:${id}`);
    const lib = persisted();
    saveLibrary({ ...lib, docs: lib.docs.filter((e) => e.id !== id) });
  }
  const persistedIds = () => persisted().docs.map((e) => e.id);

  it('keeps a tree the other window created when this one adds its own', () => {
    const theirs = otherWindowAdds('Made in window B');
    s().newDoc('Made in window A');
    expect(persistedIds()).toContain(theirs);
    expect(persistedIds()).toContain(s().activeId);
  });

  it('does not bring back a tree the other window deleted', () => {
    s().newDoc('Second'); // library [first, second], second active
    const first = s().library[0]?.id ?? '';
    otherWindowDeletes(first);
    s().setRootQuestion('Second, renamed'); // rewrites the index from this window
    expect(persistedIds()).not.toContain(first);
  });

  it("deleting this window's last tree keeps the other window's trees", () => {
    const theirs = otherWindowAdds('Made in window B');
    s().deleteDoc(s().activeId);
    expect(persistedIds()).toEqual([theirs]);
    expect(s().library.map((e) => e.id)).toEqual([theirs]);
  });

  it('syncLibrary picks up trees added and removed elsewhere, and drops dead tabs', () => {
    s().newDoc('Second');
    const first = s().library[0]?.id ?? '';
    const theirs = otherWindowAdds('Made in window B');
    otherWindowDeletes(first);
    s().syncLibrary();
    const ids = s().library.map((e) => e.id);
    expect(ids).toContain(theirs);
    expect(ids).not.toContain(first);
    expect(s().openTabs).not.toContain(first);
  });

  it('keeps the tree open here listed when the other window deletes it', () => {
    // The open tree wins: someone is still typing into it, and losing that is
    // worse than a delete that has to be repeated.
    const open = s().activeId;
    otherWindowDeletes(open);
    s().syncLibrary();
    expect(s().library.map((e) => e.id)).toContain(open);
    expect(persistedIds()).toContain(open);
    expect(loadDocById(open)).not.toBeNull();
  });
});

describe('what the store writes, and what it leaves alone', () => {
  it('keeps the date a file carries, and starts the clock for a tree without one', () => {
    s().openDoc({ ...createDoc('From a file', 0), createdAt: 1234 });
    expect(s().doc.createdAt).toBe(1234);
    s().openDoc(createDoc('From an example', 0));
    expect(s().doc.createdAt).toBeGreaterThan(1234);
  });

  it('does not store the placeholder tree when a setting changes with nothing open', () => {
    s().deleteDoc(s().activeId);
    const before = localStorage.length;
    const placeholder = s().doc.id;
    s().setSettings({ formulaTolerance: 0.02 });
    expect(loadDocById(placeholder)).toBeNull();
    // Only the settings themselves were written.
    expect(localStorage.length).toBeLessThanOrEqual(before + 1);
  });

  it('says when the browser refuses a write, until one goes through again', () => {
    const real = localStorage.setItem;
    localStorage.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    s().addChild(s().doc.rootId, 'Not stored');
    expect(s().saveFailed).toBe(true);
    const listed = s().library.length;
    s().duplicateDoc(s().activeId);
    expect(s().library).toHaveLength(listed); // no entry for a copy that doesn't exist
    localStorage.setItem = real;
    s().addChild(s().doc.rootId, 'Stored');
    expect(s().saveFailed).toBe(false);
  });

  it('puts a rename of the open tree on the undo stack', () => {
    const original = docName(s().doc, '');
    s().addChild(s().doc.rootId, 'A');
    s().renameDoc(s().activeId, 'Renamed from Start');
    s().undo();
    expect(docName(s().doc, '')).toBe(original);
    expect(childrenOf(s().doc, s().doc.rootId)).toHaveLength(1); // only the rename went
  });

  it('closing a tab skips a neighbour that cannot be read back', () => {
    s().newDoc('Second');
    s().newDoc('Third');
    const [first, second, third] = s().openTabs as [string, string, string];
    s().switchDoc(second);
    localStorage.removeItem(`mece-studio:doc:${third}`);
    s().closeTab(second);
    expect(s().activeId).toBe(first);
    expect(s().view).toBe('workspace');
  });

  it('gives a tree its tab back when it is reopened after its tab was closed', () => {
    const only = s().activeId;
    s().closeTab(only);
    expect(s().openTabs).toEqual([]);
    s().switchDoc(only);
    s().newDoc('Another');
    expect(s().openTabs).toContain(only);
  });

  it('keeps a template that another window saved', () => {
    const theirs = { id: 't1', name: 'Theirs', doc: createDoc('Theirs', 0) };
    saveUserTemplates([theirs]);
    s().saveAsTemplate('Mine');
    expect(loadUserTemplates().map((t) => t.name)).toEqual(['Theirs', 'Mine']);
    s().deleteTemplate('t1');
    expect(loadUserTemplates().map((t) => t.name)).toEqual(['Mine']);
  });

  it('locating a node inside a folded branch opens the branch', () => {
    const root = s().doc.rootId;
    s().addChild(root, 'Branch');
    const branch = childrenOf(s().doc, root)[0]?.id as string;
    s().addChild(branch as never, 'Leaf');
    const leaf = childrenOf(s().doc, branch as never)[0]?.id as never;
    s().toggleCollapse(branch as never);
    s().locate(leaf);
    expect(s().doc.nodes[branch as never]?.collapsed).toBeUndefined();
    expect(s().selectedId).toBe(leaf);
  });
});
