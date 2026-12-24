import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  type Node,
  type NodeTypes,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onControl, shortcutsBlocked } from '@/components/shortcutScope';
import { showToast } from '@/components/toast/toastStore';
import { NODE_HEIGHT, NODE_WIDTH } from '@/domain/constants';
import { flaggedSplits } from '@/domain/meceStatus';
import { orderSiblings } from '@/domain/priority';
import { searchNodes } from '@/domain/search';
import { childrenOf, descendantIds, parentOf } from '@/domain/tree';
import type { IssueTreeDoc, LocaleCode, NodeId } from '@/domain/types';
import { formatDate } from '@/i18n/format';
import type { EditorMessages } from '@/i18n/types';
import { useEditorMessages } from '@/i18n/useEditorMessages';
import { useLocale } from '@/i18n/useMessages';
import { copyImageToClipboard, downloadDataUrl, downloadText } from '@/services/download';
import {
  type ExportHeader,
  nativePptxViable,
  renderCanvasPng,
  renderCanvasSvg,
  saveTreePdf,
  saveTreePptx,
  saveTreePptxNative,
} from '@/services/exporters';
import { useStore } from '@/store';
import { CanvasCoach } from './CanvasCoach';
import { type NodeEditing, NodeEditingContext } from './nodeEditing';
import { IssueNode } from './nodes/IssueNode';
import { type IssueFlowNode, LINK_EDGE_PREFIX, toFlow } from './projection';
import { SelectionBar } from './SelectionBar';
import { boundsWithinViewport, nodesBounds } from './viewport';

const nodeTypes: NodeTypes = { issue: IssueNode };

/** Colour a minimap dot by MECE health (flagged) then priority — a health overview. */
function minimapNodeColor(node: IssueFlowNode): string {
  const m = node.data.mece;
  if (m && (m.exclusive.state === 'warn' || m.exhaustive.state === 'warn')) return '#bd842c';
  if (node.data.priority === 'high') return '#3f6fb0';
  return '#cfccc3';
}

/**
 * Title band for a PDF / PPTX export: the key question + today's date, both in
 * the reader's language — the date via `Intl`, not the machine's default locale.
 */
function exportHeader(doc: IssueTreeDoc, m: EditorMessages, locale: LocaleCode): ExportHeader {
  const title = doc.nodes[doc.rootId]?.label || m.canvas.fallbackTitle;
  const date = formatDate(locale, Date.now(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  return { title, subtitle: date };
}
const FIT_VIEW_OPTIONS = { padding: 0.3, maxZoom: 1.2 };
// Ring applied to the node a drag would re-parent onto (valid targets only).
const DROP_TARGET_CLASS = 'rounded-lg ring-2 ring-[#3f7d54] ring-offset-2 ring-offset-[#faf9f5]';
// Shift+drag box-select and click/Shift-click are owned by React Flow; the result
// is mirrored into the store via onSelectionChange. This guards the round-trip
// (store → projection `selected` → setNodes → onSelectionChange) from looping.
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

/** The node whose box holds keyboard focus, if any. */
const focusedNodeId = (target: EventTarget | null): string | null =>
  target instanceof Element
    ? (target.closest('.react-flow__node')?.getAttribute('data-id') ?? null)
    : null;

/**
 * Take keyboard focus along when the arrows move the selection. Left behind on
 * the old node, the next Enter would select that one again. Only when a node
 * already has focus, so walking the tree never steals it from elsewhere.
 */
function focusNode(id: NodeId): void {
  if (focusedNodeId(document.activeElement) === null) return;
  const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  el?.focus();
}

function Flow() {
  const m = useEditorMessages();
  const locale = useLocale();
  const doc = useStore((s) => s.doc);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const select = useStore((s) => s.select);
  const setSelectedIds = useStore((s) => s.setSelectedIds);
  const moveNode = useStore((s) => s.moveNode);
  const renameNode = useStore((s) => s.renameNode);
  const addChild = useStore((s) => s.addChild);
  const collapseAll = useStore((s) => s.collapseAll);
  const expandAll = useStore((s) => s.expandAll);
  const reveal = useStore((s) => s.reveal);
  const sortByPriority = useStore((s) => s.settings.sortSiblingsByPriority);
  const reviewOpen = useStore((s) => s.reviewOpen);
  const locateNonce = useStore((s) => s.locateNonce);
  const exportRequest = useStore((s) => s.exportRequest);
  const requestExport = useStore((s) => s.requestExport);
  const { fitView, getNodes, getEdges, getIntersectingNodes, getViewport } = useReactFlow();

  // Inline label editing: double-click a node to edit its label in place.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const editing = useMemo<NodeEditing>(
    () => ({
      editingId,
      start: setEditingId,
      commit: (id, label) => {
        renameNode(id as NodeId, label);
        setEditingId(null);
      },
      cancel: () => setEditingId(null),
    }),
    [editingId, renameNode]
  );

  // Keyboard on the selected node — an outliner loop, ignored while typing:
  //  Enter / F2 edit · Tab add child · Shift+Enter add sibling · arrows navigate
  //  (↑/↓ between siblings, ← to parent, → to first child). All edit-and-select
  //  the way you'd expect, so a tree can be built and walked without the mouse.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (editingId || !selectedId) return;
      const doc = useStore.getState().doc;
      // Walk what is on screen: siblings in the order they are laid out, and
      // nothing inside a folded branch.
      const visible = orderSiblings(doc, sortByPriority);
      const childrenShown = (id: NodeId) =>
        doc.nodes[id]?.collapsed ? [] : childrenOf(visible, id);
      const moveTo = (id: NodeId) => {
        e.preventDefault();
        select(id);
        focusNode(id);
      };
      const addAndEdit = (parentId: NodeId) => {
        addChild(parentId);
        const kids = childrenOf(useStore.getState().doc, parentId);
        const newId = kids[kids.length - 1]?.id;
        if (newId) {
          select(newId);
          setEditingId(newId);
        }
      };
      if (e.key === 'Enter' || e.key === 'Tab') {
        // Shift+Tab is the way back out of the canvas; leave it to the browser.
        if (onControl(e) || (e.key === 'Tab' && e.shiftKey)) return;
        // Focus moved on to another node: Enter there selects it (React Flow).
        const focused = focusedNodeId(e.target);
        if (focused && focused !== selectedId) return;
      }
      const parent = parentOf(doc, selectedId);
      if (e.key === 'Enter' && e.shiftKey) {
        // Add a sibling: a child of this node's parent (root has no parent).
        e.preventDefault();
        if (parent) addAndEdit(parent);
      } else if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        setEditingId(selectedId);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        addAndEdit(selectedId);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const sibs = parent ? childrenShown(parent) : [];
        const idx = sibs.findIndex((n) => n.id === selectedId);
        const next = e.key === 'ArrowDown' ? sibs[idx + 1] : sibs[idx - 1];
        if (idx !== -1 && next) moveTo(next.id);
      } else if (e.key === 'ArrowLeft') {
        if (parent) moveTo(parent);
      } else if (e.key === 'ArrowRight') {
        const first = childrenShown(selectedId)[0];
        if (first) moveTo(first.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, editingId, addChild, select, sortByPriority]);

  const { nodes: layoutNodes, edges } = useMemo(
    () => toFlow(doc, selectedIds, query, sortByPriority, locale),
    [doc, selectedIds, query, sortByPriority, locale]
  );
  const [nodes, setNodes, onNodesChange] = useNodesState(layoutNodes);

  // Auto-layout stays the source of truth: re-sync React Flow's nodes whenever the
  // projection changes (add / edit / undo / re-parent). A drag only moves a node
  // transiently until it resolves to a re-parent on drop.
  useEffect(() => {
    setNodes(layoutNodes);
  }, [layoutNodes, setNodes]);

  // Re-fit when the node set changes — but only when it needs to. A freshly-opened
  // document always fits; otherwise we fit only if something (e.g. a just-added
  // sub-issue) would land outside the current viewport, so editing a big tree
  // doesn't keep yanking the view back to a full fit. rAF lets dagre's new
  // positions and React Flow's node state settle first. Bounds come from the
  // layout positions + the known node size (not measured sizes), so they're
  // correct for a node that hasn't rendered yet.
  const nodeCount = layoutNodes.length;
  const docId = doc.id;
  const fittedDocId = useRef<string | null>(null);
  useEffect(() => {
    if (nodeCount === 0) return;
    const isNewDoc = fittedDocId.current !== docId;
    fittedDocId.current = docId;
    const handle = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('.react-flow');
      const allInView =
        !isNewDoc &&
        el !== null &&
        boundsWithinViewport(
          nodesBounds(
            getNodes().map((n) => n.position),
            NODE_WIDTH,
            NODE_HEIGHT
          ),
          getViewport(),
          { width: el.clientWidth, height: el.clientHeight }
        );
      if (!allInView) void fitView({ ...FIT_VIEW_OPTIONS, duration: 200 });
    });
    return () => cancelAnimationFrame(handle);
  }, [nodeCount, docId, fitView, getNodes, getViewport]);

  // The review dock asks to centre a node via a bumped nonce — fire only on the
  // bump (not on every selection), reading the now-selected id fresh.
  useEffect(() => {
    if (locateNonce === 0) return;
    const id = useStore.getState().selectedId;
    if (!id) return;
    // A frame later, so a node this just unfolded has been laid out.
    const handle = requestAnimationFrame(() => {
      void fitView({ nodes: [{ id }], duration: 400, padding: 0.5, maxZoom: 1.3 });
    });
    return () => cancelAnimationFrame(handle);
  }, [locateNonce, fitView]);

  // The node a drag would re-parent onto: the first intersecting node that's a
  // valid target — not the dragged node, its own subtree (a cycle), or the
  // parent it already has (a no-op). Mirrors moveNode's guards so the highlight
  // and the drop agree.
  const dropTargetRef = useRef<string | null>(null);
  const findDropTarget = useCallback(
    (dragged: Node): Node | undefined => {
      const d = useStore.getState().doc;
      const draggedId = dragged.id as NodeId;
      const blocked = new Set<string>([draggedId, ...descendantIds(d, draggedId)]);
      const currentParent = parentOf(d, draggedId);
      return getIntersectingNodes(dragged).find(
        (n) => !blocked.has(n.id) && n.id !== currentParent
      );
    },
    [getIntersectingNodes]
  );

  // While dragging, ring the node we'd drop onto so the re-parent is legible.
  const onNodeDrag = useCallback(
    (_evt: unknown, dragged: Node) => {
      const targetId = findDropTarget(dragged)?.id ?? null;
      if (dropTargetRef.current === targetId) return;
      dropTargetRef.current = targetId;
      setNodes((ns) =>
        ns.map((n) => {
          const cls = n.id === targetId ? DROP_TARGET_CLASS : '';
          return n.className === cls ? n : { ...n, className: cls };
        })
      );
    },
    [findDropTarget, setNodes]
  );

  // On release, reconcile to the auto-layout: a valid drop re-parents and
  // re-lays-out; anything else snaps back. Re-deriving from the doc also clears
  // the drop-target ring.
  const onNodeDragStop = useCallback(
    (_evt: unknown, dragged: Node) => {
      const target = findDropTarget(dragged);
      dropTargetRef.current = null;
      if (target) moveNode(dragged.id as NodeId, target.id as NodeId);
      const st = useStore.getState();
      // Keep the live search query — passing '' here silently wiped the match
      // highlight/count on any drag (incl. a snap-back that changes nothing).
      setNodes(
        toFlow(st.doc, st.selectedIds, query, st.settings.sortSiblingsByPriority, locale).nodes
      );
    },
    [findDropTarget, moveNode, setNodes, query, locale]
  );

  // Matches anywhere in the tree, folded branches included: "No matches" for a
  // label that is merely out of sight would be wrong.
  const matchedIds = useMemo(() => searchNodes(doc, query, locale), [doc, query, locale]);
  const matchCount = matchedIds.length;

  // Stable on purpose: React Flow calls a *new* handler straight away with the
  // selection it currently holds. Written inline, that was every render, and the
  // stale report undid whatever the keyboard or `locate` had just selected.
  const onSelectionChange = useCallback(
    ({ nodes: sel }: { nodes: Node[] }) => {
      const ids = sel.map((n) => n.id as NodeId);
      // Never clear via this sync — deselect is owned by onPaneClick — so React
      // Flow's transient empty reports (e.g. on mount) can't wipe a store
      // selection set from the keyboard, the review dock, or `locate`.
      if (ids.length === 0) return;
      if (!sameSet(ids, useStore.getState().selectedIds)) setSelectedIds(ids);
    },
    [setSelectedIds]
  );

  // Zoom to the matches, unfolding any that are hidden first.
  const fitToMatches = () => {
    if (matchCount === 0) return;
    reveal(matchedIds);
    requestAnimationFrame(() => {
      void fitView({
        nodes: matchedIds.map((id) => ({ id })),
        duration: 400,
        padding: 0.4,
        maxZoom: 1.2,
      });
    });
  };

  // When the review dock is open, dim clean split-nodes and amber-dash the edges
  // out of flagged splits so the issues stand out. Derived (not baked into node
  // state) so it can't fight the auto-layout re-sync.
  const flaggedIds = useMemo(() => new Set(flaggedSplits(doc).map((f) => f.nodeId)), [doc]);
  const displayNodes = useMemo(() => {
    if (!reviewOpen) return nodes;
    return nodes.map((n) =>
      n.data.hasChildren && !flaggedIds.has(n.id as NodeId)
        ? { ...n, style: { ...n.style, opacity: 0.4 } }
        : n
    );
  }, [nodes, reviewOpen, flaggedIds]);
  const displayEdges = useMemo(() => {
    if (!reviewOpen) return edges;
    return edges.map((e) =>
      flaggedIds.has(e.source as NodeId) && !e.id.startsWith(LINK_EDGE_PREFIX)
        ? { ...e, style: { stroke: '#bd842c', strokeWidth: 2, strokeDasharray: '5 4' } }
        : e
    );
  }, [edges, reviewOpen, flaggedIds]);

  // Fulfil an export the header asked for: render the canvas once, hand the
  // raster image to the matching exporter, then clear the request. The render
  // needs the React Flow viewport, so the header can't export directly — it
  // routes through the store and the canvas answers here. The heavy exporter
  // libraries are loaded on demand (see services/exporters).
  useEffect(() => {
    if (!exportRequest) return;
    const failed = (): void => {
      showToast('error', m.canvas.exportFailed);
    };
    const run = async () => {
      // SVG goes straight to a (sanitised) text file — no raster step.
      if (exportRequest === 'svg') {
        const rendered = await renderCanvasSvg(getNodes());
        if (!rendered) return failed();
        downloadText('mece-tree.svg', rendered.svg, 'image/svg+xml');
        return;
      }
      // PPTX renders native (editable) shapes for normal trees — no raster step —
      // and falls back to the embedded-image deck once the tree is too big to read
      // on one slide.
      if (exportRequest === 'pptx') {
        const header = exportHeader(useStore.getState().doc, m, locale);
        const rfNodes = getNodes() as IssueFlowNode[];
        if (nativePptxViable(rfNodes.length)) {
          await saveTreePptxNative(rfNodes, getEdges(), 'mece-tree.pptx', m, header);
        } else {
          const image = await renderCanvasPng(rfNodes);
          if (!image) return failed();
          await saveTreePptx(image, 'mece-tree.pptx', header);
        }
        return;
      }
      const image = await renderCanvasPng(getNodes());
      if (!image) return failed();
      if (exportRequest === 'png') downloadDataUrl('mece-tree.png', image.dataUrl);
      else if (exportRequest === 'copy') {
        // Copy the image to the clipboard; fall back to a download where unsupported.
        const copied = await copyImageToClipboard(image.dataUrl);
        if (!copied) downloadDataUrl('mece-tree.png', image.dataUrl);
      } else if (exportRequest === 'pdf') {
        await saveTreePdf(image, 'mece-tree.pdf', exportHeader(useStore.getState().doc, m, locale));
      }
    };
    // Exporters are lazy chunks: offline, an un-precached one rejects on import and
    // this whole effect used to swallow it — the menu item did nothing, no error,
    // no file, nothing in the UI to distinguish "failed" from "still working".
    void run().catch(failed);
    requestExport(null);
  }, [exportRequest, getNodes, getEdges, requestExport, m, locale]);

  return (
    <NodeEditingContext.Provider value={editing}>
      {/* role="tree" lives here, not on <ReactFlow> — RF hardcodes role="application"
          on its own .react-flow div. Screen readers still associate the treeitems. */}
      <div
        role="tree"
        aria-label={m.canvas.regionLabel({
          title: doc.nodes[doc.rootId]?.label || m.canvas.fallbackTitle,
        })}
        className="h-full w-full"
      >
        {/* ariaLabelConfig: React Flow ships its own English a11y strings for the
            controls, minimap and keyboard hints — hand it ours instead. */}
        <ReactFlow
          ariaLabelConfig={m.canvas.flowAria}
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          // React Flow also nudges the selected node on an arrow key. Here arrows walk
          // the tree and layout owns every position, so only a real drag may move one.
          onNodesChange={(changes) =>
            onNodesChange(changes.filter((c) => c.type !== 'position' || c.dragging === true))
          }
          // React Flow owns pointer selection — click, ⌘/Ctrl/Shift-click (additive),
          // and Shift+drag (box). We mirror it into the store here; plain drag pans.
          onSelectionChange={onSelectionChange}
          selectionKeyCode={['Shift']}
          multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={() => select(null)}
          nodesConnectable={false}
          deleteKeyCode={null}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#e2dfd6" />
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            nodeColor={(n) => minimapNodeColor(n as IssueFlowNode)}
            nodeStrokeWidth={2}
            maskColor="rgba(250,249,245,0.6)"
            className="!bottom-2 !right-2 !border !border-[#e7e4dc] !bg-white/85 hidden sm:block"
          />
          <Panel position="top-center">
            <CanvasCoach show={Object.keys(doc.splits).length === 0} />
          </Panel>
          <Panel position="bottom-center">
            <SelectionBar />
          </Panel>
          <Panel position="top-left">
            <div className="flex flex-col gap-1">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') fitToMatches();
                  e.stopPropagation();
                }}
                placeholder={m.canvas.findPlaceholder}
                aria-label={m.canvas.findLabel}
                className="nodrag w-44 rounded-md border border-neutral-200 bg-white/90 px-2.5 py-1 text-[12px] text-neutral-700 shadow-sm focus:border-[#3f6fb0] focus:outline-none"
              />
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => collapseAll()}
                  className="nodrag rounded-md border border-neutral-200 bg-white/90 px-2 py-0.5 text-[11px] text-neutral-600 shadow-sm hover:bg-white"
                >
                  {m.canvas.collapseAll}
                </button>
                <button
                  type="button"
                  onClick={() => expandAll()}
                  className="nodrag rounded-md border border-neutral-200 bg-white/90 px-2 py-0.5 text-[11px] text-neutral-600 shadow-sm hover:bg-white"
                >
                  {m.canvas.expandAll}
                </button>
              </div>
              {query.trim() !== '' && (
                <span className="px-0.5 text-[10px] text-neutral-400">
                  {matchCount === 0
                    ? m.canvas.noMatches
                    : m.canvas.matchCount({ count: matchCount })}
                </span>
              )}
            </div>
          </Panel>
        </ReactFlow>
      </div>
    </NodeEditingContext.Provider>
  );
}

export function Canvas() {
  return (
    <ReactFlowProvider>
      <Flow />
    </ReactFlowProvider>
  );
}
