// The door check for documents this app didn't just build itself.
//
// A document can arrive from a file, a share link, a paste, or storage written
// by another version. TypeScript says nothing about any of those, and a single
// wrong type is enough to take the whole app down: a node without an `evidence`
// array throws while the canvas renders, and because the document was persisted
// first, it throws again on every later load.
//
// So the shape is settled here, once. Anything that can be repaired without
// guessing (a missing list, an unknown status, a mistyped note) is reduced to
// "absent"; anything that would change what the tree says (no root, a cycle, a
// node under two parents) rejects the document. Everything past this point may
// trust the types. Fields this version doesn't know are carried through
// untouched, so an older app window never strips a newer one's data.
import { nanoid } from 'nanoid';
import { DECOMPOSITION_TYPES } from './constants';
import { explainsOf, factsOf } from './diagnosis';
import { linksOf, pruneLinks } from './links';
import { isTimestamp, statusLogOf } from './provenance';
import { oneLine } from './text';
import { isStrictTree } from './tree';
import {
  asLocaleCode,
  type CheckResult,
  type EvidenceItem,
  type IssueNode,
  type IssueTreeDoc,
  type NodeId,
  type ProblemBrief,
  type Split,
} from './types';

/**
 * Deepest tree accepted from outside. Several walkers recurse (layout, export,
 * print), so a chain thousands of levels long would overflow the stack in each
 * of them. No readable issue tree comes near this.
 */
export const MAX_TREE_DEPTH = 1000;

type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Usable as a key in the plain-object maps the model is built from. Names every
 * object inherits (`constructor`, `__proto__`) would make a lookup for a node
 * that doesn't exist succeed.
 */
const isId = (v: unknown): v is string =>
  typeof v === 'string' && v !== '' && !(v in Object.prototype);

const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T | undefined =>
  allowed.find((a) => a === v);

/** Copy `raw`, then set each known field to its checked value, or drop it when there is none. */
function withFields(raw: Raw, fields: Raw): Raw {
  const out: Raw = { ...raw };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out;
}

const textOrNone = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A field shown on one line. */
const lineOrNone = (v: unknown): string | undefined =>
  typeof v === 'string' ? oneLine(v) || undefined : undefined;

function cleanEvidence(v: unknown, index: number): EvidenceItem | null {
  if (!isObject(v) || typeof v.summary !== 'string') return null;
  return withFields(v, {
    id: isId(v.id) ? v.id : `evidence-${index}`,
    strength: oneOf(['anecdote', 'indicative', 'strong'], v.strength) ?? 'indicative',
    supports: v.supports !== false,
    source: textOrNone(v.source),
    date: textOrNone(v.date),
    author: textOrNone(v.author),
    url: textOrNone(v.url),
    addedAt: isTimestamp(v.addedAt) ? v.addedAt : undefined,
  }) as unknown as EvidenceItem;
}

/** Evidence with unusable items dropped and repeated ids made distinct. */
function cleanEvidenceList(v: unknown): EvidenceItem[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: EvidenceItem[] = [];
  v.forEach((entry, index) => {
    const item = cleanEvidence(entry, index);
    if (!item) return;
    let id = item.id;
    while (seen.has(id)) id = `${id}-${index}`;
    seen.add(id);
    out.push(id === item.id ? item : { ...item, id });
  });
  return out;
}

function cleanNode(id: string, raw: Raw): IssueNode {
  const levels = ['low', 'medium', 'high'] as const;
  const impact = isObject(raw.priority) ? oneOf(levels, raw.priority.impact) : undefined;
  const ease = isObject(raw.priority) ? oneOf(levels, raw.priority.ease) : undefined;
  const value = isObject(raw.value) ? raw.value : undefined;
  const hasAmount = typeof value?.amount === 'number' && Number.isFinite(value.amount);
  const node = raw as unknown as IssueNode;
  const log = statusLogOf(node);
  const explains = explainsOf(node);
  return withFields(raw, {
    id,
    label: oneLine(textOrNone(raw.label) ?? ''),
    detail: textOrNone(raw.detail),
    status: oneOf(['open', 'supported', 'refuted', 'parked'], raw.status) ?? 'open',
    priority: impact && ease ? { impact, ease } : undefined,
    evidence: cleanEvidenceList(raw.evidence),
    value: value && hasAmount ? withFields(value, { unit: lineOrNone(value.unit) }) : undefined,
    collapsed: typeof raw.collapsed === 'boolean' ? raw.collapsed : undefined,
    statusLog: log.length > 0 ? log : undefined,
    killTest: textOrNone(raw.killTest),
    prediction: textOrNone(raw.prediction),
    explains: Object.keys(explains).length > 0 ? explains : undefined,
  }) as unknown as IssueNode;
}

/**
 * Only the state survives. The message is a cache the engine rewrites before
 * anything shows it, and an unknown code in it would have no wording.
 */
function cleanCheck(v: unknown): CheckResult {
  const state = isObject(v) ? oneOf(['pass', 'warn', 'unknown'], v.state) : undefined;
  return { state: state ?? 'unknown' };
}

function cleanSplit(id: string, raw: Raw, childIds: NodeId[]): Split {
  const mece = isObject(raw.mece) ? raw.mece : {};
  return withFields(raw, {
    id,
    childIds,
    decomposition: oneOf(DECOMPOSITION_TYPES, raw.decomposition) ?? 'freeform',
    operator: oneOf(['sum', 'product', 'difference'], raw.operator),
    dimension: lineOrNone(raw.dimension),
    logic: oneOf(['inductive', 'deductive'], raw.logic),
    order: oneOf(['importance', 'time', 'structure'], raw.order),
    summary: textOrNone(raw.summary),
    mece: { exclusive: cleanCheck(mece.exclusive), exhaustive: cleanCheck(mece.exhaustive) },
  }) as unknown as Split;
}

const BRIEF_FIELDS: readonly (keyof ProblemBrief)[] = [
  'situation',
  'complication',
  'owner',
  'decisionMakers',
  'successCriteria',
  'inScope',
  'outOfScope',
  'desiredOutcome',
];

function cleanBrief(v: unknown): Raw | undefined {
  if (!isObject(v)) return undefined;
  const brief = withFields(v, Object.fromEntries(BRIEF_FIELDS.map((k) => [k, textOrNone(v[k])])));
  return Object.keys(brief).length > 0 ? brief : undefined;
}

/** Facts and links are read by id all over the UI, so a repeated or unusable id is dropped here. */
function withUniqueIds<T extends { id: string }>(items: T[]): T[] | undefined {
  const seen = new Set<string>();
  const out = items.filter((item) => {
    if (!isId(item.id) || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  return out.length > 0 ? out : undefined;
}

/**
 * Turn a migrated but untrusted object into a document every reader can rely
 * on, or `null` when it can't be one.
 */
export function sanitizeDoc(raw: Raw): IssueTreeDoc | null {
  if (!isId(raw.rootId) || !isObject(raw.nodes) || !isObject(raw.splits)) return null;

  const nodes: Record<string, IssueNode> = {};
  for (const [id, node] of Object.entries(raw.nodes)) {
    if (isId(id) && isObject(node)) nodes[id] = cleanNode(id, node);
  }
  // The root must be a real node: without it the canvas is empty and every
  // root-keyed operation a no-op.
  if (!nodes[raw.rootId]) return null;

  // One split per parent (readers take the first, so a second would hold hidden
  // branches), each naming only nodes that exist.
  const splitByParent = new Map<string, Split>();
  for (const [id, split] of Object.entries(raw.splits)) {
    if (!isId(id) || !isObject(split) || !isId(split.parentId) || !nodes[split.parentId]) continue;
    if (splitByParent.has(split.parentId) || !Array.isArray(split.childIds)) continue;
    const childIds = split.childIds.filter((c): c is NodeId => isId(c) && nodes[c] !== undefined);
    if (childIds.length > 0) splitByParent.set(split.parentId, cleanSplit(id, split, childIds));
  }
  const splits = Object.fromEntries([...splitByParent.values()].map((s) => [s.id, s]));

  const createdAt = isTimestamp(raw.createdAt) ? raw.createdAt : 0;
  const doc = withFields(raw, {
    id: isId(raw.id) ? raw.id : nanoid(),
    title: textOrNone(raw.title) ?? '',
    nodes,
    splits,
    answer: textOrNone(raw.answer),
    problemBrief: cleanBrief(raw.problemBrief),
    mode: oneOf(['why', 'how'], raw.mode),
    facts: withUniqueIds(factsOf(raw as unknown as IssueTreeDoc)),
    links: withUniqueIds(linksOf({ ...(raw as unknown as IssueTreeDoc), nodes })),
    locale: asLocaleCode(raw.locale),
    layout: { direction: isObject(raw.layout) && raw.layout.direction === 'TB' ? 'TB' : 'LR' },
    createdAt,
    updatedAt: isTimestamp(raw.updatedAt) ? raw.updatedAt : createdAt,
  }) as unknown as IssueTreeDoc;

  if (!isStrictTree(doc)) return null;

  // Walk down level by level: this bounds the depth, and finds what the root
  // can't reach. Nothing draws a detached branch, yet search, counts and every
  // reader that walks `nodes` directly would still see it.
  const keptNodes: Record<string, IssueNode> = {};
  const keptSplits: Record<string, Split> = {};
  let level: string[] = [raw.rootId];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_TREE_DEPTH) return null;
    const next: string[] = [];
    for (const id of level) {
      keptNodes[id] = nodes[id] as IssueNode;
      const split = splitByParent.get(id);
      if (!split) continue;
      keptSplits[split.id] = split;
      next.push(...split.childIds);
    }
    level = next;
  }
  const kept = { ...doc, nodes: keptNodes, splits: keptSplits } as IssueTreeDoc;
  return pruneLinks(kept);
}
