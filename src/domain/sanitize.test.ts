import { describe, expect, it } from 'vitest';
import { createDoc, createEvidence } from './factory';
import { recomputeMece } from './mece';
import { MAX_TREE_DEPTH, sanitizeDoc } from './sanitize';
import { addChild, addEvidence, childrenOf, setStatus } from './tree';
import type { IssueTreeDoc, NodeId } from './types';

/** Everything a document can't express in its own type: that's what files contain. */
// biome-ignore lint/suspicious/noExplicitAny: building deliberately malformed input
type Loose = any;

const raw = (doc: IssueTreeDoc): Loose => JSON.parse(JSON.stringify(doc));

function sample(): IssueTreeDoc {
  let doc = createDoc('Why?', 1);
  doc = addChild(doc, doc.rootId, 'A').doc;
  return addChild(doc, doc.rootId, 'B').doc;
}

describe('sanitizeDoc', () => {
  it('returns a well-formed document unchanged', () => {
    let doc = sample();
    const a = childrenOf(doc, doc.rootId)[0]?.id as NodeId;
    doc = addEvidence(doc, a, createEvidence('Seen', false, 'strong', 5));
    doc = setStatus(doc, a, 'refuted');
    expect(sanitizeDoc(raw(doc))).toEqual(raw(doc));
  });

  it('keeps fields it does not know, so a newer save survives an older window', () => {
    const doc = raw(sample());
    doc.future = { x: 1 };
    doc.nodes[doc.rootId].tags = ['t'];
    const clean = sanitizeDoc(doc) as Loose;
    expect(clean.future).toEqual({ x: 1 });
    expect(clean.nodes[doc.rootId].tags).toEqual(['t']);
  });

  it('keeps one-line fields on one line', () => {
    const doc = raw(sample());
    doc.nodes[doc.rootId].label = 'Why\u000bnow?';
    doc.nodes[doc.rootId].value = { amount: 1, unit: 'M\nDKK' };
    (Object.values(doc.splits)[0] as Loose).dimension = 'by\nregion';
    doc.facts = [{ id: 'f', dimension: 'what', is: 'EU\nonly' }];
    const clean = sanitizeDoc(doc) as Loose;
    expect(clean.nodes[doc.rootId].label).toBe('Why now?');
    expect(clean.nodes[doc.rootId].value.unit).toBe('M DKK');
    expect((Object.values(clean.splits)[0] as Loose).dimension).toBe('by region');
    expect(clean.facts[0].is).toBe('EU only');
  });

  it('repairs a node whose fields are missing or mistyped', () => {
    const doc = raw(sample());
    doc.nodes[doc.rootId] = {
      label: 7,
      status: 'exploded',
      priority: { impact: 'high' },
      value: { amount: '12' },
      detail: {},
      explains: 'yes',
      statusLog: [{ at: 9e15, from: 'open', to: 'parked' }],
      evidence: [null, { summary: 'ok', addedAt: 9e15 }, { summary: 'ok', id: 'evidence-1' }],
    };
    const root = sanitizeDoc(doc)?.nodes[doc.rootId as NodeId];
    expect(root).toEqual({
      id: doc.rootId,
      label: '',
      status: 'open',
      evidence: [
        { id: 'evidence-1', summary: 'ok', strength: 'indicative', supports: true },
        { id: 'evidence-1-2', summary: 'ok', strength: 'indicative', supports: true },
      ],
    });
  });

  it('repairs document-level fields', () => {
    const doc = raw(sample());
    Object.assign(doc, {
      id: 4,
      title: null,
      answer: [],
      mode: 'when',
      layout: null,
      problemBrief: { situation: 1, owner: 'Me' },
      createdAt: 'yesterday',
      updatedAt: 1e300,
      facts: [
        { id: 'f', dimension: 'what', is: 'x' },
        { id: 'f', dimension: 'what', is: 'y' },
      ],
    });
    const clean = sanitizeDoc(doc) as IssueTreeDoc;
    expect(clean.id).toEqual(expect.any(String));
    expect(clean.title).toBe('');
    expect(clean).not.toHaveProperty('answer');
    expect(clean).not.toHaveProperty('mode');
    expect(clean.layout).toEqual({ direction: 'LR' });
    expect(clean.problemBrief).toEqual({ owner: 'Me' });
    expect([clean.createdAt, clean.updatedAt]).toEqual([0, 0]);
    expect(clean.facts).toHaveLength(1);
  });

  it('repairs a split and drops children that do not exist', () => {
    const doc = raw(sample());
    const split = Object.values(doc.splits)[0] as Loose;
    split.childIds.push('ghost', 'constructor', 3);
    split.decomposition = 'nonsense';
    split.mece = { exclusive: { state: 'warn', message: { code: 'no.such.code' } } };
    const clean = sanitizeDoc(doc) as IssueTreeDoc;
    expect(childrenOf(clean, clean.rootId)).toHaveLength(2);
    const repaired = Object.values(clean.splits)[0];
    expect(repaired?.decomposition).toBe('freeform');
    expect(repaired?.mece).toEqual({
      exclusive: { state: 'warn' },
      exhaustive: { state: 'unknown' },
    });
    expect(() => recomputeMece(clean)).not.toThrow();
  });

  it('drops what the root cannot reach, including a detached loop', () => {
    const doc = raw(sample());
    doc.nodes.x = { ...doc.nodes[doc.rootId], id: 'x' };
    doc.nodes.y = { ...doc.nodes[doc.rootId], id: 'y' };
    doc.splits.s1 = { id: 's1', parentId: 'x', childIds: ['y'], decomposition: 'freeform' };
    doc.splits.s2 = { id: 's2', parentId: 'y', childIds: ['x'], decomposition: 'freeform' };
    const clean = sanitizeDoc(doc) as IssueTreeDoc;
    expect(Object.keys(clean.nodes)).toHaveLength(3);
    expect(Object.keys(clean.splits)).toHaveLength(1);
  });

  it('refuses names every object inherits as ids', () => {
    const doc = raw(sample());
    doc.rootId = 'constructor';
    expect(sanitizeDoc(doc)).toBeNull();
  });

  it('rejects a cycle, a second parent, and a chain too deep to walk', () => {
    const cyclic = raw(sample());
    const split = Object.values(cyclic.splits)[0] as Loose;
    split.childIds.push(cyclic.rootId);
    expect(sanitizeDoc(cyclic)).toBeNull();

    const twoParents = raw(sample());
    const kids = (Object.values(twoParents.splits)[0] as Loose).childIds;
    twoParents.splits.extra = { id: 'extra', parentId: kids[0], childIds: [kids[1]] };
    expect(sanitizeDoc(twoParents)).toBeNull();

    let deep = createDoc('Q', 1);
    let at = deep.rootId;
    for (let i = 0; i <= MAX_TREE_DEPTH; i++) {
      const next = addChild(deep, at, 'n');
      deep = next.doc;
      at = next.childId;
    }
    expect(sanitizeDoc(raw(deep))).toBeNull();
  });
});
