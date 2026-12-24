import { useEffect, useState } from 'react';
import { AnswerBanner } from '@/components/AnswerBanner';
import { AboutDialog } from '@/components/about/AboutDialog';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Canvas } from '@/components/canvas/Canvas';
import { QuickCaptureDialog } from '@/components/capture/QuickCaptureDialog';
import { HeaderMenu, type MenuEntry } from '@/components/header/HeaderMenu';
import { ImportDialog } from '@/components/import/ImportDialog';
import { Inspector } from '@/components/inspector/Inspector';
import { PromptDialog } from '@/components/PromptDialog';
import { PresentationView } from '@/components/present/PresentationView';
import { PrintPreview } from '@/components/print/PrintPreview';
import { HealthChip } from '@/components/review/HealthChip';
import { ReviewPanel } from '@/components/review/ReviewPanel';
import { SynthesisPanel } from '@/components/SynthesisPanel';
import { SettingsDialog } from '@/components/settings/SettingsDialog';
import { shortcutsBlocked } from '@/components/shortcutScope';
import { ShortcutsDialog } from '@/components/shortcuts/ShortcutsDialog';
import { TabStrip } from '@/components/tabs/TabStrip';
import { useCopy } from '@/components/useCopy';
import { useMediaQuery } from '@/components/useMediaQuery';
import { toMarkdown } from '@/domain/export';
import { answerPageHtml } from '@/domain/synthesisFormat';
import { splitOf } from '@/domain/tree';
import { EditorMessagesProvider, useEditorMessages } from '@/i18n/useEditorMessages';
import { downloadText } from '@/services/download';
import { treeToCsv, treeToJson } from '@/services/exporters';
import { clearFileHandle, getFileHandle, setFileHandle } from '@/services/fileHandles';
import {
  InvalidTreeFileError,
  openTreeFile,
  saveTreeFile,
  saveTreeFileAs,
} from '@/services/fileSystemAccess';
import { useStore } from '@/store';

const GHOST_BTN =
  'rounded-md px-2.5 py-1.5 text-[13px] text-neutral-600 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:text-neutral-300';

/** A thin vertical rule that separates header clusters. */
function Divider() {
  return <span className="mx-1 h-5 w-px bg-neutral-200" />;
}

/** A square icon button for the header (undo/redo, settings, shortcuts). */
function IconBtn({
  label,
  title,
  onClick,
  disabled,
  children,
}: {
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title}
      className="grid h-8 w-8 place-items-center rounded-md text-[15px] text-neutral-600 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:text-neutral-300"
    >
      {children}
    </button>
  );
}

/** The tree-editing surface: header actions + canvas + inspector. */
/**
 * The editor shell. Exported wrapped in `EditorMessagesProvider` so the editor
 * catalogue is imported as part of loading this (lazy) chunk rather than on the
 * cold-start path — see `i18n/locales/en-core.ts`.
 */
export function Workspace() {
  return (
    <EditorMessagesProvider>
      <WorkspaceShell />
    </EditorMessagesProvider>
  );
}

function WorkspaceShell() {
  const m = useEditorMessages();
  const copy = useCopy();
  const doc = useStore((s) => s.doc);
  const newDoc = useStore((s) => s.newDoc);
  const openDoc = useStore((s) => s.openDoc);
  const activeId = useStore((s) => s.activeId);
  const deleteDoc = useStore((s) => s.deleteDoc);
  const setView = useStore((s) => s.setView);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const removeNodes = useStore((s) => s.removeNodes);
  const setPriority = useStore((s) => s.setPriority);
  const saveAsTemplate = useStore((s) => s.saveAsTemplate);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const select = useStore((s) => s.select);
  const setReviewOpen = useStore((s) => s.setReviewOpen);
  // Below ~640px the header collapses and the inspector becomes a bottom sheet.
  const compact = useMediaQuery('(max-width: 639px)');
  const canUndo = useStore((s) => s.canUndo());
  const canRedo = useStore((s) => s.canRedo());
  const reviewOpen = useStore((s) => s.reviewOpen);
  const requestExport = useStore((s) => s.requestExport);
  const [showSynthesis, setShowSynthesis] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const [showPresentation, setShowPresentation] = useState(false);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);

  const onCopyMarkdown = () => copy(toMarkdown(doc, m));

  // Open a .json tree from disk; bind its file handle to the freshly-imported
  // id so a later Save writes back to the same file. (openDoc re-ids on import.)
  const onOpenFile = async () => {
    try {
      const opened = await openTreeFile(m.app.treeFileTypeLabel);
      if (!opened) return; // user cancelled the picker
      openDoc(opened.doc);
      if (opened.handle) await setFileHandle(useStore.getState().doc.id, opened.handle);
    } catch (err) {
      window.alert(
        err instanceof InvalidTreeFileError ? m.app.invalidTreeFile : m.app.openFileFailed
      );
    }
  };

  // Save: write back to the bound file if we have one, else prompt for a location.
  // A cancelled picker already resolves null inside the service, so anything that
  // throws out here is a genuine write failure — a full disk, a revoked permission,
  // a handle whose file moved. Unhandled, it was an unhandled rejection and nothing
  // else: the menu closed, no error appeared, and the user believed they had saved.
  // `onOpenFile` above has always reported its failures; saving is the direction
  // where staying silent actually costs data.
  const onSaveJson = async () => {
    const id = doc.id;
    try {
      const existing = await getFileHandle(id);
      const handle = await saveTreeFile(doc, existing, m.app.treeFileTypeLabel);
      if (handle && handle !== existing) await setFileHandle(id, handle);
    } catch {
      window.alert(m.app.saveFileFailed);
    }
  };

  // Save As: always prompt for a new location, then bind to it.
  const onSaveAs = async () => {
    try {
      const handle = await saveTreeFileAs(doc, m.app.treeFileTypeLabel);
      if (handle) await setFileHandle(doc.id, handle);
    } catch {
      window.alert(m.app.saveFileFailed);
    }
  };

  const doDelete = () => {
    void clearFileHandle(activeId);
    deleteDoc(activeId);
  };

  // Keyboard shortcuts: undo / redo, and Delete to remove the selected node.
  // Ignored while typing in a field so it never hijacks the inspector inputs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The one key that also answers inside a dialog: `?` closes the list it opened.
      if (shortcutsBlocked(e) && !(e.key === '?' && showShortcuts)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault();
        redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0) {
        e.preventDefault();
        removeNodes(selectedIds);
      } else if (key === 'p' && !mod && !e.altKey && selectedId) {
        // Bump the selected node's priority: none → low → medium → high → none
        // (both axes together — a quick keyboard flag for "this matters").
        e.preventDefault();
        const seq = [undefined, 'low', 'medium', 'high'] as const;
        const cur = useStore.getState().doc.nodes[selectedId]?.priority;
        const idx = cur ? seq.indexOf(cur.impact) : 0;
        const next = seq[(idx + 1) % seq.length];
        setPriority(selectedId, next ? { impact: next, ease: next } : undefined);
      } else if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, removeNodes, setPriority, selectedId, selectedIds, showShortcuts]);

  // The tree's title + a type badge derived from how the root is decomposed. An
  // undecomposed root reads as the generic issue tree — the freeform wording.
  const rootLabel = doc.nodes[doc.rootId]?.label || m.content.untitledTree;
  const rootSplit = splitOf(doc, doc.rootId);
  const kindLabel = m.enums.treeKind[rootSplit?.decomposition ?? 'freeform'];
  const modeLabel = doc.mode ? m.app.modeBadge[doc.mode] : null;

  // PNG/PDF/PPTX render the canvas, so they route through the store to the
  // canvas; JSON only needs the document, so it downloads straight from here.
  const onExportJson = () => downloadText('mece-tree.json', treeToJson(doc), 'application/json');
  // The byte-order mark is how Excel knows the file is UTF-8; without it "Øst"
  // opens as "Ã˜st".
  const onExportCsv = () =>
    downloadText('mece-tree.csv', `\uFEFF${treeToCsv(doc, m)}`, 'text/csv;charset=utf-8');
  const onExportAnswer = () =>
    downloadText('mece-answer.html', answerPageHtml(doc, m), 'text/html');
  // A backend-free, read-anywhere share link: the tree's JSON, base64'd into the URL
  // hash. Opening the link imports the tree as a new library entry (see App).
  const onCopyShareLink = () => {
    const bytes = new TextEncoder().encode(treeToJson(doc));
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    const url = `${window.location.origin}${window.location.pathname}#doc=${encodeURIComponent(btoa(bin))}`;
    copy(url);
  };
  const exportItems: MenuEntry[] = [
    { key: 'png', label: m.app.exportPng, onClick: () => requestExport('png') },
    { key: 'svg', label: m.app.exportSvg, onClick: () => requestExport('svg') },
    { key: 'pdf', label: m.app.exportPdf, onClick: () => requestExport('pdf') },
    { key: 'pptx', label: m.app.exportPptx, onClick: () => requestExport('pptx') },
    { key: 'copyImg', label: m.app.exportCopyImage, onClick: () => requestExport('copy') },
    { key: 'sep-e', divider: true },
    { key: 'json', label: m.app.exportJson, onClick: onExportJson },
    { key: 'csv', label: m.app.exportCsv, onClick: onExportCsv },
    { key: 'answer', label: m.app.exportAnswer, onClick: onExportAnswer },
    { key: 'share', label: m.app.exportShareLink, onClick: onCopyShareLink },
  ];
  // On a compact (mobile) header the secondary actions collapse into the ⋯ menu.
  const compactItems: MenuEntry[] = compact
    ? [
        { key: 'c-undo', label: m.app.undo, onClick: undo, disabled: !canUndo },
        { key: 'c-redo', label: m.app.redo, onClick: redo, disabled: !canRedo },
        { key: 'c-synthesis', label: m.app.synthesis, onClick: () => setShowSynthesis((v) => !v) },
        { key: 'c-settings', label: m.app.settings, onClick: () => setShowSettings(true) },
        { key: 'c-shortcuts', label: m.app.shortcuts, onClick: () => setShowShortcuts(true) },
        { key: 'c-sep', divider: true },
      ]
    : [];
  // Secondary actions, tucked into an overflow menu to keep the header clustered.
  const overflowItems: MenuEntry[] = [
    ...compactItems,
    { key: 'quickAdd', label: m.app.quickAdd, onClick: () => setShowQuickCapture(true) },
    { key: 'sep0', divider: true },
    { key: 'copy', label: m.app.copyMarkdown, onClick: onCopyMarkdown },
    { key: 'open', label: m.app.openFile, onClick: () => void onOpenFile() },
    { key: 'import', label: m.app.importOutline, onClick: () => setShowImport(true) },
    { key: 'save', label: m.app.save, onClick: () => void onSaveJson() },
    { key: 'saveAs', label: m.app.saveAs, onClick: () => void onSaveAs() },
    { key: 'template', label: m.app.saveAsTemplate, onClick: () => setShowSaveTemplate(true) },
    { key: 'sep1', divider: true },
    { key: 'present', label: m.app.present, onClick: () => setShowPresentation(true) },
    { key: 'print', label: m.app.print, onClick: () => setShowPrint(true) },
    { key: 'sep2', divider: true },
    { key: 'about', label: m.app.about, onClick: () => setShowAbout(true) },
    { key: 'sep3', divider: true },
    { key: 'new', label: m.app.newTree, onClick: () => newDoc() },
    { key: 'sep4', divider: true },
    {
      key: 'delete',
      label: m.app.deleteTree,
      destructive: true,
      onClick: () => setShowDeleteConfirm(true),
    },
  ];

  // The docked panel beside the canvas: the MECE review dock when it's open,
  // else the per-node inspector. On a compact viewport the same panel is a
  // dismissible bottom sheet instead, shown only when there's something in it.
  const sidePanel = reviewOpen ? <ReviewPanel /> : <Inspector />;
  const compactSheet = (reviewOpen || selectedId !== null) && (
    <div className="fixed inset-x-0 bottom-0 z-30 flex max-h-[70vh] flex-col rounded-t-2xl border-neutral-200 border-t bg-white shadow-2xl">
      <div className="flex shrink-0 items-center justify-center py-2">
        <span aria-hidden="true" className="h-1 w-10 rounded-full bg-neutral-300" />
        <button
          type="button"
          aria-label={m.app.closePanel}
          onClick={() => (reviewOpen ? setReviewOpen(false) : select(null))}
          className="absolute top-1.5 right-2 rounded px-2 text-neutral-500 text-sm hover:text-neutral-800"
        >
          ✕
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{sidePanel}</div>
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-[#faf9f5] text-neutral-800">
      <header className="flex shrink-0 items-center gap-2 border-neutral-200 border-b bg-white px-4 py-2.5">
        {/* Left cluster — brand, back, and the tree's title + type */}
        <button
          type="button"
          onClick={() => setView('start')}
          className="shrink-0 whitespace-nowrap rounded-md px-1 font-semibold text-[#3f6fb0] text-lg tracking-tight hover:opacity-80"
          title={m.app.backToStartTitle}
        >
          MECE Studio
        </button>
        {!compact && (
          <>
            <Divider />
            <button
              type="button"
              onClick={() => setView('start')}
              className={GHOST_BTN}
              title={m.app.allTreesTitle}
            >
              {m.app.backToStart}
            </button>
            <Divider />
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="max-w-[16rem] truncate font-medium text-[14px] text-neutral-800"
                title={rootLabel}
              >
                {rootLabel}
              </span>
              <span className="shrink-0 rounded-md bg-[#eef2f9] px-1.5 py-0.5 font-medium text-[#3f6fb0] text-[10px]">
                {kindLabel}
              </span>
              {modeLabel && (
                <span className="shrink-0 rounded-md border border-[#c9d9ef] px-1.5 py-0.5 font-medium text-[#3f6fb0] text-[10px]">
                  {modeLabel}
                </span>
              )}
            </span>
          </>
        )}

        {/* Right cluster — health, history, synthesis, export, utilities */}
        <div className="ml-auto flex items-center gap-1">
          <HealthChip />
          {!compact && (
            <>
              <Divider />
              <IconBtn
                label={m.app.undo}
                title={m.app.undoTitle}
                disabled={!canUndo}
                onClick={undo}
              >
                ↶
              </IconBtn>
              <IconBtn
                label={m.app.redo}
                title={m.app.redoTitle}
                disabled={!canRedo}
                onClick={redo}
              >
                ↷
              </IconBtn>
              <Divider />
              <button
                type="button"
                onClick={() => setShowSynthesis((v) => !v)}
                className={GHOST_BTN}
              >
                {m.app.synthesis}
              </button>
            </>
          )}
          <HeaderMenu
            triggerLabel={m.app.exportMenu}
            triggerContent={
              <>
                {m.app.exportMenu}
                <span aria-hidden="true" className="text-[10px] opacity-70">
                  ▾
                </span>
              </>
            }
            triggerClassName="inline-flex items-center gap-1.5 rounded-md bg-[#3f6fb0] px-3 py-1.5 font-medium text-[13px] text-white shadow-sm transition hover:bg-[#365f98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f6fb0]/40"
            items={exportItems}
          />
          {!compact && (
            <>
              <IconBtn
                label={m.app.settings}
                title={m.app.settings}
                onClick={() => setShowSettings(true)}
              >
                ⚙
              </IconBtn>
              <IconBtn
                label={m.app.shortcuts}
                title={m.app.shortcutsTitle}
                onClick={() => setShowShortcuts(true)}
              >
                ?
              </IconBtn>
            </>
          )}
          <HeaderMenu
            triggerLabel={m.app.moreActions}
            triggerContent={<span aria-hidden="true">⋯</span>}
            triggerClassName="grid h-8 w-8 place-items-center rounded-md text-[18px] text-neutral-600 leading-none hover:bg-neutral-100"
            items={overflowItems}
          />
        </div>
      </header>

      <TabStrip />
      <AnswerBanner />

      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          <Canvas />
          {showSynthesis && <SynthesisPanel onClose={() => setShowSynthesis(false)} />}
          {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
          {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)} />}
          {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
          {showImport && <ImportDialog onClose={() => setShowImport(false)} />}
          {showPrint && <PrintPreview onClose={() => setShowPrint(false)} />}
          {showPresentation && <PresentationView onClose={() => setShowPresentation(false)} />}
          {showQuickCapture && <QuickCaptureDialog onClose={() => setShowQuickCapture(false)} />}
          {showDeleteConfirm && (
            <ConfirmDialog
              label={m.app.deleteTree}
              message={m.app.deleteTreeConfirm({ name: rootLabel })}
              confirmLabel={m.app.deleteTree}
              destructive
              onConfirm={doDelete}
              onClose={() => setShowDeleteConfirm(false)}
            />
          )}
          {showSaveTemplate && (
            <PromptDialog
              label={m.app.saveTemplateTitle}
              subtitle={m.app.saveTemplateSubtitle}
              initialValue={rootLabel}
              submitLabel={m.app.saveTemplateSubmit}
              onSubmit={(name) => saveAsTemplate(name)}
              onClose={() => setShowSaveTemplate(false)}
            />
          )}
        </main>
        {compact ? compactSheet : sidePanel}
      </div>
    </div>
  );
}
