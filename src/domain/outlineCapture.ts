// Quick capture: an indented paste grafted under a node already in the tree.
//
// Kept apart from `markdownImport.ts`, which builds a whole new tree from an
// outline: the store needs this half from the first paint, the other half only
// once the lazy editor opens its import dialog.
import { addChild } from './tree';
import type { IssueTreeDoc, NodeId } from './types';

/**
 * Cap on nodes an outline/OPML paste can create — shared by every importer, so
 * a pathological paste can't turn into an enormous tree.
 */
export const MAX_NODES = 500;
/** Indent (in spaces) that counts as one nesting level. */
export const INDENT_WIDTH = 2;

export interface OutlineItem {
  depth: number;
  label: string;
}

/** Strip a label of our own export annotations and collapse whitespace. */
export function cleanLabel(text: string): string {
  return text
    .replace(/\s+/g, ' ') // first, so the patterns below never cross a long run of spaces
    .replace(/\s*_\[(?:(?!_\[).)*\]_\s*$/, '') // trailing MECE note: _[segment · ME:… · CE:…]_
    .replace(/\s+— [✓✗⊘◆] .*$/, '') // trailing status: — ✓ supported, High priority
    .replace(/\s+_\([-−]?\d(?:(?!_\().)*\)_\s*$/, '') // trailing value: _(12 M DKK)_
    .trim();
}

/**
 * Parse capture text where EVERY non-blank line is an item (unlike parseOutline,
 * which keeps only headings/bullets and drops loose prose). Depth comes from the
 * leading indent (tabs or 2-space steps), with an optional bullet marker
 * stripped — so a flat paste stays flat and an indented paste nests.
 */
function captureLines(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\t/g, ' '.repeat(INDENT_WIDTH));
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const label = cleanLabel(line.trimStart().replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
    if (label) items.push({ depth: Math.floor(indent / INDENT_WIDTH), label });
  }
  return items;
}

/**
 * Graft an indented capture outline as a nested subtree under `parentId`, in one
 * pass — the incremental "quick capture" path. Unlike markdownToDoc (which mints
 * a new root document) this adds beneath an existing node. Depth is relative to
 * the shallowest pasted line, so a flat list becomes direct children. Pure.
 */
export function graftCaptureOutline(
  doc: IssueTreeDoc,
  parentId: NodeId,
  text: string
): IssueTreeDoc {
  const items = captureLines(text).slice(0, MAX_NODES);
  if (items.length === 0) return doc;
  const base = Math.min(...items.map((i) => i.depth));
  let next = doc;
  const stack: { depth: number; id: NodeId }[] = [{ depth: -1, id: parentId }];
  for (const item of items) {
    const depth = item.depth - base;
    while (stack.length > 1 && (stack[stack.length - 1]?.depth ?? -1) >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (!parent) break;
    const added = addChild(next, parent.id, item.label);
    next = added.doc;
    stack.push({ depth, id: added.childId });
  }
  return next;
}
