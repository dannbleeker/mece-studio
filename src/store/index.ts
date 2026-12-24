import { nanoid } from 'nanoid';
import { create } from 'zustand';
import {
  addFact as addFactOp,
  removeFact as removeFactOp,
  setExplains as setExplainsOp,
  setKillTest as setKillTestOp,
  setPrediction as setPredictionOp,
  updateFact as updateFactOp,
} from '@/domain/diagnosis';
import { createDoc, createEvidence } from '@/domain/factory';
import {
  addLink as addLinkOp,
  removeLink as removeLinkOp,
  setLinkNote as setLinkNoteOp,
} from '@/domain/links';
import { type MeceOptions, recomputeMece } from '@/domain/mece';
import { graftCaptureOutline } from '@/domain/outlineCapture';
import { meceOptions, type Settings } from '@/domain/settings';
import {
  addChild as addChildOp,
  addChildren as addChildrenOp,
  addEvidence as addEvidenceOp,
  decompose as decomposeOp,
  duplicateNode as duplicateNodeOp,
  moveNode as moveNodeOp,
  moveSibling as moveSiblingOp,
  type ProvenanceField,
  removeEvidence as removeEvidenceOp,
  removeNode as removeNodeOp,
  removeNodes as removeNodesOp,
  renameNode as renameNodeOp,
  revealNodes as revealNodesOp,
  setAllCollapsed as setAllCollapsedOp,
  setAnswer as setAnswerOp,
  setDecomposition as setDecompositionOp,
  setDetail as setDetailOp,
  setDimension as setDimensionOp,
  setEvidenceProvenance as setEvidenceProvenanceOp,
  setNodeValue as setNodeValueOp,
  setOperator as setOperatorOp,
  setPriorityMany as setPriorityManyOp,
  setPriority as setPriorityOp,
  setProblemBrief as setProblemBriefOp,
  setSplitLogic as setSplitLogicOp,
  setSplitOrder as setSplitOrderOp,
  setSplitSummary as setSplitSummaryOp,
  setStatusMany as setStatusManyOp,
  setStatus as setStatusOp,
  setTreeMode as setTreeModeOp,
  toggleCollapse as toggleCollapseOp,
  updateEvidence as updateEvidenceOp,
  updateStatusChange as updateStatusChangeOp,
} from '@/domain/tree';
import type {
  DecompositionType,
  DocId,
  EvidenceItem,
  EvidenceStrength,
  ExplainVerdict,
  FactDimension,
  FormulaOperator,
  IssueTreeDoc,
  NodeId,
  NodeStatus,
  Priority,
  ProblemBrief,
  SplitLogic,
  SplitOrder,
  TreeMode,
} from '@/domain/types';
import { templateFromDoc } from '@/domain/userTemplate';
import { catalogueFor } from '@/i18n/registry';
import type { CoreMessages } from '@/i18n/types';
import {
  docName,
  type Library,
  type LibraryEntry,
  loadDocById,
  loadLibrary,
  loadOpenTabs,
  loadSettings,
  loadUserTemplates,
  loadWorkspace,
  removeDocById,
  saveDocById,
  saveOpenTabs,
  saveSettings,
  saveUserTemplates,
  type UserTemplate,
  updateLibrary,
} from '@/services/storage';

const HISTORY_LIMIT = 100;

/**
 * The store is an edge, not domain: it is where language-free operations get
 * their words. Every seeded label (a new tree's question, a scaffold's starter
 * branches, a library entry's fallback name) is read from the catalogue for the
 * persisted locale, then frozen into the document as ordinary user data.
 */
function cat(settings: Settings): CoreMessages {
  return catalogueFor(settings.locale);
}

/** Which top-level surface is showing: the Start workspace shell, or a tree on the canvas. */
type AppView = 'start' | 'workspace';

/** A canvas export format. The header requests one; the canvas (which owns the
 * React Flow viewport needed to rasterise) fulfils it, then clears the request. */
type ExportKind = 'png' | 'svg' | 'pdf' | 'pptx' | 'copy';

function freshDoc(options: MeceOptions, settings: Settings, question?: string): IssueTreeDoc {
  const m = cat(settings);
  const rootQuestion = question?.trim() || m.content.starterQuestion;
  return recomputeMece(
    createDoc(rootQuestion, Date.now(), {
      title: m.content.untitledTree,
      locale: settings.locale,
    }),
    options
  );
}

function entryFor(doc: IssueTreeDoc, settings: Settings): LibraryEntry {
  return { id: doc.id, name: docName(doc, cat(settings).content.untitledTree) };
}

/**
 * The tabs to restore: the persisted set, narrowed to trees that still exist,
 * always including the active one (so the open tree is always a tab). Empty
 * when there is no active doc (an emptied library).
 */
function restoreTabs(library: LibraryEntry[], activeId: string): string[] {
  if (!activeId) return [];
  const ids = new Set(library.map((e) => e.id));
  const tabs = loadOpenTabs().filter((id) => ids.has(id));
  if (!tabs.includes(activeId)) tabs.unshift(activeId);
  return tabs;
}

/** Seed the workspace from storage, migrating a legacy single-doc save, or start fresh. */
function initialState(): {
  doc: IssueTreeDoc;
  library: LibraryEntry[];
  activeId: string;
  openTabs: string[];
  settings: Settings;
} {
  const settings = loadSettings();
  const options = meceOptions(settings);
  const ws = loadWorkspace(cat(settings).content.untitledTree);
  if (ws) {
    // An emptied library loads with no active doc — hold a throwaway blank as the
    // workspace doc (the canvas always needs one) but leave the library empty.
    const openTabs = restoreTabs(ws.library.docs, ws.library.activeId);
    saveOpenTabs(openTabs);
    return {
      doc: ws.doc ? recomputeMece(ws.doc, options) : freshDoc(options, settings),
      library: ws.library.docs,
      activeId: ws.library.activeId,
      openTabs,
      settings,
    };
  }
  const doc = freshDoc(options, settings);
  saveDocById(doc);
  const { docs: library } = updateLibrary(
    { activeId: doc.id, upsert: [entryFor(doc, settings)] },
    { activeId: doc.id, docs: [] }
  );
  saveOpenTabs([doc.id]);
  return { doc, library, activeId: doc.id, openTabs: [doc.id], settings };
}

/** Store a tree, and remember whether the browser took it. */
const persist = (doc: IssueTreeDoc) => ({ saveFailed: !saveDocById(doc) });

/** Keep the active doc's library name in sync with its root question; persist on change. */
function syncLibraryName(
  library: LibraryEntry[],
  doc: IssueTreeDoc,
  settings: Settings
): LibraryEntry[] {
  const name = docName(doc, cat(settings).content.untitledTree);
  const existing = library.find((e) => e.id === doc.id);
  if (!existing || existing.name === name) return library;
  return updateLibrary(
    { activeId: doc.id, upsert: [{ ...existing, name }] },
    { activeId: doc.id, docs: library }
  ).docs;
}

/** This window's library as the fallback base for `updateLibrary`. */
function current(s: { library: LibraryEntry[]; activeId: string }): Library {
  return { activeId: s.activeId, docs: s.library };
}

/** Narrow a tab list to the trees the library still lists. */
function liveTabs(tabs: string[], docs: LibraryEntry[]): string[] {
  const ids = new Set(docs.map((e) => e.id));
  return tabs.filter((t) => ids.has(t));
}

/** Add `id` to the open-tabs list if it isn't already there. */
function withTab(tabs: string[], id: string): string[] {
  return tabs.includes(id) ? tabs : [...tabs, id];
}

/**
 * Make `doc` the active document: persist it, list it in the library (dropping
 * `remove`), ensure it's an open tab, reset history + selection, and enter the
 * canvas workspace (every entry point — new / open / switch / delete-and-reopen
 * — opens the tree for editing). The index write is a merge, so trees another
 * window added or deleted meanwhile are kept as they are.
 */
function activate(
  doc: IssueTreeDoc,
  settings: Settings,
  prevTabs: string[],
  fallback: Library,
  remove: string[] = []
) {
  const saved = persist(doc);
  const { docs } = updateLibrary(
    { activeId: doc.id, upsert: [entryFor(doc, settings)], remove },
    fallback
  );
  const openTabs = withTab(liveTabs(prevTabs, docs), doc.id);
  saveOpenTabs(openTabs);
  return {
    ...saved,
    doc,
    library: docs,
    activeId: doc.id,
    openTabs,
    past: [],
    future: [],
    selectedId: null,
    selectedIds: [],
    view: 'workspace' as const,
    reviewOpen: false,
  };
}

interface AppState {
  doc: IssueTreeDoc;
  /** All saved trees (for the document picker). */
  library: LibraryEntry[];
  activeId: string;
  /** Ids of the trees open in tabs (a subset of the library); `activeId` is the current one. */
  openTabs: string[];
  past: IssueTreeDoc[];
  future: IssueTreeDoc[];
  selectedId: NodeId | null;
  /** The full multi-selection (⌘/Ctrl/Shift-click); `selectedId` is the primary. */
  selectedIds: NodeId[];
  settings: Settings;
  /** Which top-level surface is showing: the Start shell or a tree on the canvas. */
  view: AppView;
  /** Editor right dock shows the tree-level MECE review panel (XOR the inspector). */
  reviewOpen: boolean;
  /** Bumped by `locate` to ask the canvas to centre the (now-selected) node. */
  locateNonce: number;
  /** A pending canvas export the header has asked for; the canvas clears it once done. */
  exportRequest: ExportKind | null;
  /**
   * The browser refused the last write (storage full or blocked), so what is on
   * screen exists nowhere else. Clears itself when a later write goes through.
   */
  saveFailed: boolean;

  select: (id: NodeId | null) => void;
  /** Add or remove a node from the multi-selection (⌘/Ctrl/Shift-click). */
  toggleSelect: (id: NodeId) => void;
  /** Replace the whole selection — the canvas syncs React Flow box/click selection here. */
  setSelectedIds: (ids: NodeId[]) => void;
  setView: (view: AppView) => void;
  setReviewOpen: (open: boolean) => void;
  /** Select a node and ask the canvas to centre it, unfolding the branch it sits in. */
  locate: (id: NodeId) => void;
  /** Unfold whatever hides these nodes. */
  reveal: (ids: readonly NodeId[]) => void;
  /** Ask the canvas to export the tree (header → canvas); pass null to clear. */
  requestExport: (kind: ExportKind | null) => void;
  setSettings: (patch: Partial<Settings>) => void;
  /** Create a fresh tree (optionally seeding the root question) and open it. */
  newDoc: (question?: string) => void;
  switchDoc: (id: string) => void;
  /** Close a tab (without deleting the tree); switches to a neighbour or Start. */
  closeTab: (id: string) => void;
  deleteDoc: (id: string) => void;
  /** Rename a tree (its root question) by id, without leaving the current view. */
  renameDoc: (id: string, label: string) => void;
  /** Copy a whole tree into the library as a new document, without opening it. */
  duplicateDoc: (id: string) => void;
  /**
   * Re-read the library index after another window changed it: list what it
   * added, drop what it deleted (and any tab on it). The tree open HERE stays
   * listed even if the other window deleted it — someone is still typing in it.
   */
  syncLibrary: () => void;
  /** The user's saved custom templates. */
  userTemplates: UserTemplate[];
  /** Save the current tree as a reusable custom template (instance data stripped). */
  saveAsTemplate: (name: string) => void;
  deleteTemplate: (id: string) => void;
  openDoc: (doc: IssueTreeDoc) => void;
  setRootQuestion: (label: string) => void;
  /** Set or clear the governing answer / hypothesis the tree argues for. */
  setAnswer: (answer: string) => void;
  /** Merge a patch into the doc-level problem brief (Situation / Complication / scope / …). */
  setProblemBrief: (patch: Partial<ProblemBrief>) => void;
  /** Set or clear the tree's why/how mode (diagnostic vs prescriptive). */
  setTreeMode: (mode: TreeMode | undefined) => void;
  addChild: (parentId: NodeId, label?: string) => void;
  /** Add several children under `parentId` in one undoable step (quick capture). */
  addChildren: (parentId: NodeId, labels: string[]) => void;
  /** Graft an indented outline as a nested subtree under `parentId`, one undo step. */
  captureChildren: (parentId: NodeId, text: string) => void;
  renameNode: (id: NodeId, label: string) => void;
  setDetail: (id: NodeId, detail: string) => void;
  setAmount: (id: NodeId, amount: number | undefined) => void;
  setUnit: (id: NodeId, unit: string) => void;
  setPriority: (id: NodeId, priority: Priority | undefined) => void;
  setStatus: (id: NodeId, status: NodeStatus) => void;
  toggleCollapse: (id: NodeId) => void;
  collapseAll: () => void;
  expandAll: () => void;
  addEvidence: (
    nodeId: NodeId,
    summary: string,
    supports: boolean,
    strength?: EvidenceStrength
  ) => void;
  removeEvidence: (nodeId: NodeId, evidenceId: string) => void;
  updateEvidence: (nodeId: NodeId, evidenceId: string, patch: Partial<EvidenceItem>) => void;
  /** Set or clear an evidence item's date / author / source / link. */
  setEvidenceProvenance: (
    nodeId: NodeId,
    evidenceId: string,
    field: ProvenanceField,
    value: string
  ) => void;
  /** Add an "is / is not" fact on the given dimension (empty text, to fill in). */
  addFact: (dimension: FactDimension, is?: string) => void;
  updateFact: (
    id: string,
    patch: { dimension?: FactDimension; is?: string; isNot?: string }
  ) => void;
  removeFact: (id: string) => void;
  /** How a hypothesis fares against one fact; `null` clears it. */
  setExplains: (nodeId: NodeId, factId: string, verdict: ExplainVerdict | null) => void;
  setKillTest: (nodeId: NodeId, value: string) => void;
  setPrediction: (nodeId: NodeId, value: string) => void;
  /** Mark two nodes as a possible combined cause (an overlay, not a tree edge). */
  addLink: (a: NodeId, b: NodeId) => void;
  removeLink: (id: string) => void;
  setLinkNote: (id: string, note: string) => void;
  /** Annotate one status change with why it happened and what tipped it. */
  updateStatusChange: (
    nodeId: NodeId,
    index: number,
    patch: { reason?: string; evidenceId?: string | null }
  ) => void;
  setDecomposition: (parentId: NodeId, decomposition: DecompositionType) => void;
  setOperator: (parentId: NodeId, operator: FormulaOperator) => void;
  setDimension: (parentId: NodeId, dimension: string) => void;
  /** Set a split's logic mode — inductive grouping vs deductive argument chain. */
  setSplitLogic: (parentId: NodeId, logic: SplitLogic) => void;
  /** Set a split's "so-what" one-line insight (the takeaway its children support). */
  setSplitSummary: (parentId: NodeId, summary: string) => void;
  /** Set or clear a split's ordering principle (importance / time / structure). */
  setSplitOrder: (parentId: NodeId, order: SplitOrder | undefined) => void;
  decompose: (parentId: NodeId, decomposition: DecompositionType) => void;
  moveNode: (id: NodeId, newParentId: NodeId) => void;
  moveSibling: (id: NodeId, direction: 'up' | 'down') => void;
  duplicateNode: (id: NodeId) => void;
  removeNode: (id: NodeId) => void;
  /** Bulk actions over a multi-selection — each one undoable step. */
  removeNodes: (ids: readonly NodeId[]) => void;
  setStatusMany: (ids: readonly NodeId[], status: NodeStatus) => void;
  setPriorityMany: (ids: readonly NodeId[], priority: Priority | undefined) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

export const useStore = create<AppState>((set, get) => {
  /**
   * Run a pure doc transform on the active doc, then snapshot history, recompute
   * MECE, and persist — the single path every mutation goes through. A no-op
   * transform (same doc reference) is ignored.
   */
  function apply(
    transform: (doc: IssueTreeDoc) => IssueTreeDoc,
    extras?: (newDoc: IssueTreeDoc, prev: AppState) => Partial<AppState>
  ): void {
    set((s) => {
      const transformed = transform(s.doc);
      if (transformed === s.doc) return s;
      const doc = recomputeMece({ ...transformed, updatedAt: Date.now() }, meceOptions(s.settings));
      return {
        ...persist(doc),
        doc,
        library: syncLibraryName(s.library, doc, s.settings),
        past: [...s.past, s.doc].slice(-HISTORY_LIMIT),
        future: [],
        ...extras?.(doc, s),
      };
    });
  }

  const init = initialState();

  return {
    doc: init.doc,
    library: init.library,
    activeId: init.activeId,
    openTabs: init.openTabs,
    settings: init.settings,
    userTemplates: loadUserTemplates(),
    past: [],
    future: [],
    selectedId: null,
    selectedIds: [],
    // Land on the Start shell; opening or creating a tree switches to 'workspace'.
    view: 'start',
    reviewOpen: false,
    locateNonce: 0,
    exportRequest: null,
    saveFailed: false,

    select: (id) => set({ selectedId: id, selectedIds: id ? [id] : [] }),
    setSelectedIds: (ids) =>
      set({ selectedIds: [...ids], selectedId: ids[ids.length - 1] ?? null }),
    toggleSelect: (id) =>
      set((s) => {
        const has = s.selectedIds.includes(id);
        const selectedIds = has ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id];
        return {
          selectedIds,
          selectedId: has ? (selectedIds[selectedIds.length - 1] ?? null) : id,
        };
      }),
    setView: (view) => set({ view }),
    setReviewOpen: (open) => set({ reviewOpen: open }),
    locate: (id) => {
      apply((doc) => revealNodesOp(doc, [id]));
      set((s) => ({ selectedId: id, selectedIds: [id], locateNonce: s.locateNonce + 1 }));
    },
    reveal: (ids) => apply((doc) => revealNodesOp(doc, ids)),
    requestExport: (kind) => set({ exportRequest: kind }),
    setSettings: (patch) =>
      set((s) => {
        const settings = { ...s.settings, ...patch };
        saveSettings(settings);
        // Re-evaluate the active doc's MECE under the new options (tolerance / overlap).
        const doc = recomputeMece(s.doc, meceOptions(settings));
        // With no tree open, `doc` is a placeholder that nothing lists: don't store it.
        return { settings, doc, ...(s.activeId ? persist(doc) : {}) };
      }),

    newDoc: (question) =>
      set((s) => {
        const doc = freshDoc(meceOptions(s.settings), s.settings, question);
        return activate(doc, s.settings, s.openTabs, current(s));
      }),

    switchDoc: (id) =>
      set((s) => {
        if (id === s.activeId) {
          // Reopening the tree whose tab was closed last: it needs its tab back.
          const openTabs = withTab(s.openTabs, id);
          if (openTabs === s.openTabs) return s;
          saveOpenTabs(openTabs);
          return { openTabs };
        }
        const target = loadDocById(id);
        if (!target) return s;
        return activate(
          recomputeMece(target, meceOptions(s.settings)),
          s.settings,
          s.openTabs,
          current(s)
        );
      }),

    closeTab: (id) =>
      set((s) => {
        if (!s.openTabs.includes(id)) return s;
        const tabs = s.openTabs.filter((t) => t !== id);
        saveOpenTabs(tabs);
        // Closing a background tab just drops it.
        if (id !== s.activeId) return { openTabs: tabs };
        // Closing the active tab: open a neighbour, or fall back to Start when
        // none remain (the tree still lives in the library, just no open tab).
        if (tabs.length === 0) return { openTabs: tabs, view: 'start' as const };
        const closedAt = Math.min(s.openTabs.indexOf(id), tabs.length - 1);
        const byDistance = [...tabs.slice(closedAt), ...tabs.slice(0, closedAt).reverse()];
        let target: IssueTreeDoc | null = null;
        for (const nextId of byDistance) {
          target ??= loadDocById(nextId);
        }
        // No neighbour can be read back: Start, not the canvas of a closed tab.
        if (!target) return { openTabs: tabs, view: 'start' as const };
        return activate(
          recomputeMece(target, meceOptions(s.settings)),
          s.settings,
          tabs,
          current(s)
        );
      }),

    deleteDoc: (id) =>
      set((s) => {
        if (!s.library.some((e) => e.id === id)) return s;
        removeDocById(id);
        const opts = meceOptions(s.settings);
        // A deleted tree can't stay an open tab.
        const tabs = s.openTabs.filter((t) => t !== id);

        // Deleting a non-active doc: just drop it from the library (and any tab).
        if (id !== s.activeId) {
          const { docs } = updateLibrary({ remove: [id] }, current(s));
          const openTabs = liveTabs(tabs, docs);
          saveOpenTabs(openTabs);
          return { library: docs, openTabs };
        }
        // What remains is judged against the index as stored, not this window's
        // copy: another window may have added a tree, and then this was not the
        // last one.
        const docs = (loadLibrary() ?? current(s)).docs.filter((e) => e.id !== id);
        // Deleting the active doc while others remain: open the next tab, else
        // the first remaining library tree.
        if (docs.length > 0) {
          const nextId = liveTabs(tabs, docs)[0] ?? docs[0]?.id ?? '';
          const next = loadDocById(nextId);
          if (next) return activate(recomputeMece(next, opts), s.settings, tabs, current(s), [id]);
          // The next tree could not be read back — evicted, a write that hit quota,
          // or a browser handing us no localStorage at all. The old fallback opened
          // a fabricated blank doc while passing the UNCHANGED library to `activate`,
          // which then persisted an `activeId` naming a document no entry listed:
          // the next reload silently fell back to the first entry and everything
          // typed into that blank tree was stranded in a blob nothing pointed at.
          // Go to Start instead — the same shape the last-tree branch below uses.
          // It strands nothing, invents no tree, and leaves the remaining trees one
          // click away. (Listing the blank doc would be the other repair, but on a
          // profile with no storage at all every delete would then breed a phantom.)
          const kept = updateLibrary({ activeId: '', remove: [id] }, current(s)).docs;
          const openTabs = liveTabs(tabs, kept);
          saveOpenTabs(openTabs);
          return {
            doc: freshDoc(opts, s.settings),
            library: kept,
            activeId: '',
            openTabs,
            past: [],
            future: [],
            selectedId: null,
            selectedIds: [],
            view: 'start' as const,
            reviewOpen: false,
          };
        }
        // Deleting the LAST tree: the library is now empty. Persist it empty and
        // return to Start (the empty gallery) — don't reseed a starter, which
        // would look like the delete never happened. A throwaway blank doc keeps
        // the canvas type-safe; it isn't listed until the user starts a new tree.
        const emptied = updateLibrary({ activeId: '', remove: [id] }, current(s)).docs;
        saveOpenTabs([]);
        return {
          doc: freshDoc(opts, s.settings),
          library: emptied,
          activeId: '',
          openTabs: [],
          past: [],
          future: [],
          selectedId: null,
          selectedIds: [],
          view: 'start',
          reviewOpen: false,
        };
      }),

    renameDoc: (id, label) =>
      set((s) => {
        const name = label.trim();
        if (!name) return s;
        const base = id === s.activeId ? s.doc : loadDocById(id);
        if (!base) return s;
        const renamed = renameNodeOp(base, base.rootId, name);
        if (renamed === base) return s; // unchanged → no-op
        const doc = { ...renamed, updatedAt: Date.now() };
        const saved = persist(doc);
        const { docs: library } = updateLibrary(
          { upsert: [{ id, name: docName(doc, cat(s.settings).content.untitledTree) }] },
          current(s)
        );
        // Reflect the rename in the live doc too if it's the one currently open.
        // It joins the history like any edit, or the next undo would silently revert it.
        if (id !== s.activeId) return { library, ...saved };
        return {
          ...saved,
          doc,
          library,
          past: [...s.past, s.doc].slice(-HISTORY_LIMIT),
          future: [],
        };
      }),

    duplicateDoc: (id) =>
      set((s) => {
        const base = id === s.activeId ? s.doc : loadDocById(id);
        if (!base) return s;
        const now = Date.now();
        const cloned = recomputeMece(
          { ...base, id: nanoid() as DocId, createdAt: now, updatedAt: now },
          meceOptions(s.settings)
        );
        const copy = renameNodeOp(
          cloned,
          cloned.rootId,
          cat(s.settings).content.copyOfTree({
            name: docName(cloned, cat(s.settings).content.untitledTree),
          })
        );
        const saved = persist(copy);
        // Listing a copy that was never stored would leave an entry that can't open.
        if (saved.saveFailed) return saved;
        const { docs: library } = updateLibrary(
          { upsert: [entryFor(copy, s.settings)] },
          current(s)
        );
        return { library, ...saved };
      }),

    syncLibrary: () =>
      set((s) => {
        const stored = loadLibrary();
        if (!stored) return s;
        let docs = stored.docs;
        if (s.activeId && !docs.some((e) => e.id === s.activeId)) {
          // The other window's delete also removed the blob: write it back.
          saveDocById(s.doc);
          docs = updateLibrary({ upsert: [entryFor(s.doc, s.settings)] }, stored).docs;
        }
        // Tabs are narrowed in memory only. The tab list is per window in
        // spirit but shares one key; writing it here would just bounce back.
        return { library: docs, openTabs: liveTabs(s.openTabs, docs) };
      }),

    saveAsTemplate: (name) =>
      set((s) => {
        const template: UserTemplate = {
          id: nanoid(),
          name: name.trim() || docName(s.doc, cat(s.settings).content.untitledTree),
          doc: templateFromDoc(s.doc),
        };
        // Built on the list as stored, not this window's copy: another window may
        // have saved a template since, and writing over it would lose that one.
        const userTemplates = [...loadUserTemplates(s.userTemplates), template];
        saveUserTemplates(userTemplates);
        return { userTemplates };
      }),
    deleteTemplate: (id) =>
      set((s) => {
        const userTemplates = loadUserTemplates(s.userTemplates).filter((t) => t.id !== id);
        saveUserTemplates(userTemplates);
        return { userTemplates };
      }),

    openDoc: (incoming) =>
      set((s) => {
        // Import as a NEW document (fresh id) so it can't clobber an existing one.
        // An example or a template carries no date of its own; a file keeps its own.
        const now = Date.now();
        const doc = recomputeMece(
          {
            ...incoming,
            id: nanoid() as DocId,
            createdAt: incoming.createdAt || now,
            updatedAt: now,
          },
          meceOptions(s.settings)
        );
        return activate(doc, s.settings, s.openTabs, current(s));
      }),

    setRootQuestion: (label) => apply((doc) => renameNodeOp(doc, doc.rootId, label)),
    setAnswer: (answer) => apply((doc) => setAnswerOp(doc, answer)),
    setProblemBrief: (patch) => apply((doc) => setProblemBriefOp(doc, patch)),
    setTreeMode: (mode) => apply((doc) => setTreeModeOp(doc, mode)),
    addChild: (parentId, label) =>
      apply(
        (doc) => addChildOp(doc, parentId, label ?? cat(get().settings).content.newIssueLabel).doc
      ),
    addChildren: (parentId, labels) => apply((doc) => addChildrenOp(doc, parentId, labels)),
    captureChildren: (parentId, text) => apply((doc) => graftCaptureOutline(doc, parentId, text)),
    renameNode: (id, label) => apply((doc) => renameNodeOp(doc, id, label)),
    setDetail: (id, detail) => apply((doc) => setDetailOp(doc, id, detail)),
    setAmount: (id, amount) =>
      apply((doc) => {
        if (amount === undefined) return setNodeValueOp(doc, id, undefined);
        const unit = doc.nodes[id]?.value?.unit;
        return setNodeValueOp(doc, id, unit ? { amount, unit } : { amount });
      }),
    setUnit: (id, unit) =>
      apply((doc) => {
        const current = doc.nodes[id]?.value;
        if (!current) return doc; // a unit needs an amount to attach to
        return setNodeValueOp(
          doc,
          id,
          unit ? { amount: current.amount, unit } : { amount: current.amount }
        );
      }),
    setPriority: (id, priority) => apply((doc) => setPriorityOp(doc, id, priority)),
    setStatus: (id, status) => apply((doc) => setStatusOp(doc, id, status)),
    toggleCollapse: (id) => apply((doc) => toggleCollapseOp(doc, id)),
    collapseAll: () => apply((doc) => setAllCollapsedOp(doc, true)),
    expandAll: () => apply((doc) => setAllCollapsedOp(doc, false)),
    addEvidence: (nodeId, summary, supports, strength) =>
      apply((doc) => addEvidenceOp(doc, nodeId, createEvidence(summary, supports, strength))),
    removeEvidence: (nodeId, evidenceId) =>
      apply((doc) => removeEvidenceOp(doc, nodeId, evidenceId)),
    updateEvidence: (nodeId, evidenceId, patch) =>
      apply((doc) => updateEvidenceOp(doc, nodeId, evidenceId, patch)),
    setEvidenceProvenance: (nodeId, evidenceId, field, value) =>
      apply((doc) => setEvidenceProvenanceOp(doc, nodeId, evidenceId, field, value)),
    updateStatusChange: (nodeId, index, patch) =>
      apply((doc) => updateStatusChangeOp(doc, nodeId, index, patch)),
    addFact: (dimension, is = '') =>
      apply((doc) => addFactOp(doc, { id: nanoid(), dimension, is })),
    updateFact: (id, patch) => apply((doc) => updateFactOp(doc, id, patch)),
    removeFact: (id) => apply((doc) => removeFactOp(doc, id)),
    setExplains: (nodeId, factId, verdict) =>
      apply((doc) => setExplainsOp(doc, nodeId, factId, verdict)),
    setKillTest: (nodeId, value) => apply((doc) => setKillTestOp(doc, nodeId, value)),
    setPrediction: (nodeId, value) => apply((doc) => setPredictionOp(doc, nodeId, value)),
    addLink: (a, b) => apply((doc) => addLinkOp(doc, { id: nanoid(), a, b })),
    removeLink: (id) => apply((doc) => removeLinkOp(doc, id)),
    setLinkNote: (id, note) => apply((doc) => setLinkNoteOp(doc, id, note)),
    setDecomposition: (parentId, decomposition) =>
      apply((doc) => setDecompositionOp(doc, parentId, decomposition)),
    setOperator: (parentId, operator) => apply((doc) => setOperatorOp(doc, parentId, operator)),
    setDimension: (parentId, dimension) => apply((doc) => setDimensionOp(doc, parentId, dimension)),
    setSplitLogic: (parentId, logic) => apply((doc) => setSplitLogicOp(doc, parentId, logic)),
    setSplitSummary: (parentId, summary) =>
      apply((doc) => setSplitSummaryOp(doc, parentId, summary)),
    setSplitOrder: (parentId, order) => apply((doc) => setSplitOrderOp(doc, parentId, order)),
    decompose: (parentId, decomposition) =>
      apply((doc) =>
        decomposeOp(
          doc,
          parentId,
          decomposition,
          cat(get().settings).content.scaffold[decomposition]
        )
      ),
    moveNode: (id, newParentId) => apply((doc) => moveNodeOp(doc, id, newParentId)),
    moveSibling: (id, direction) => apply((doc) => moveSiblingOp(doc, id, direction)),
    // Both go through `apply` (the single mutation path); they differ only in the
    // selection side-effect — duplicate selects the copy, remove clears a deleted
    // selection — expressed via apply's `extras`.
    duplicateNode: (id) => {
      let newId: NodeId | null = null;
      apply(
        (doc) => {
          const result = duplicateNodeOp(doc, id);
          newId = result.newId;
          return result.doc;
        },
        () => (newId ? { selectedId: newId, selectedIds: [newId] } : {})
      );
    },

    removeNode: (id) =>
      apply(
        (doc) => removeNodeOp(doc, id),
        (newDoc, prev) => {
          const selectedIds = prev.selectedIds.filter((x) => newDoc.nodes[x]);
          const primaryGone = prev.selectedId != null && !newDoc.nodes[prev.selectedId];
          return {
            selectedIds,
            selectedId: primaryGone
              ? (selectedIds[selectedIds.length - 1] ?? null)
              : prev.selectedId,
          };
        }
      ),

    // Bulk actions over a multi-selection — one undo step each. Delete drops the
    // whole selection; set-status / set-priority leave it in place.
    removeNodes: (ids) =>
      apply(
        (doc) => removeNodesOp(doc, ids),
        (newDoc, prev) => {
          const selectedIds = prev.selectedIds.filter((x) => newDoc.nodes[x]);
          return { selectedIds, selectedId: selectedIds[selectedIds.length - 1] ?? null };
        }
      ),
    setStatusMany: (ids, status) => apply((doc) => setStatusManyOp(doc, ids, status)),
    setPriorityMany: (ids, priority) => apply((doc) => setPriorityManyOp(doc, ids, priority)),

    undo: () =>
      set((s) => {
        const snapshot = s.past[s.past.length - 1];
        if (!snapshot) return s;
        // Re-evaluate under the CURRENT options. A history entry carries the MECE
        // status computed when it was taken, so after a tolerance / strict-overlap
        // change the restored doc would otherwise show badges the settings no
        // longer justify — until the next edit silently corrected them.
        const prev = recomputeMece(snapshot, meceOptions(s.settings));
        // Reconcile the selection against the restored doc — undoing a creation
        // must not leave selectedId/selectedIds pointing at a now-gone node.
        const selectedIds = s.selectedIds.filter((x) => prev.nodes[x]);
        const primaryOk = s.selectedId != null && prev.nodes[s.selectedId] !== undefined;
        return {
          ...persist(prev),
          doc: prev,
          library: syncLibraryName(s.library, prev, s.settings),
          past: s.past.slice(0, -1),
          future: [s.doc, ...s.future],
          selectedIds,
          selectedId: primaryOk ? s.selectedId : (selectedIds[selectedIds.length - 1] ?? null),
        };
      }),
    redo: () =>
      set((s) => {
        const snapshot = s.future[0];
        if (!snapshot) return s;
        // Same reasoning as undo: the snapshot predates the current settings.
        const next = recomputeMece(snapshot, meceOptions(s.settings));
        const selectedIds = s.selectedIds.filter((x) => next.nodes[x]);
        const primaryOk = s.selectedId != null && next.nodes[s.selectedId] !== undefined;
        return {
          ...persist(next),
          doc: next,
          library: syncLibraryName(s.library, next, s.settings),
          past: [...s.past, s.doc],
          future: s.future.slice(1),
          selectedIds,
          selectedId: primaryOk ? s.selectedId : (selectedIds[selectedIds.length - 1] ?? null),
        };
      }),
    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,
  };
});
