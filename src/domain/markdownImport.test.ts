import { describe, expect, it } from 'vitest';
import { en } from '@/i18n/locales/en';
import { addFact, setExplains, setKillTest, setPrediction } from './diagnosis';
import { toMarkdown } from './export';
import { createDoc, createEvidence } from './factory';
import { addLink } from './links';
import { markdownToDoc } from './markdownImport';
import { graftCaptureOutline } from './outlineCapture';
import { addChild, addEvidence, childrenOf, setNodeValue, setPriority, setStatus } from './tree';

/** Labels of a node's children, in order. */
function childLabels(doc: ReturnType<typeof markdownToDoc>, id: string): string[] {
  if (!doc) return [];
  return childrenOf(doc, id as never).map((n) => n.label);
}

describe('markdownToDoc', () => {
  it('returns null for empty / whitespace input', () => {
    expect(markdownToDoc('', 1)).toBeNull();
    expect(markdownToDoc('   \n\n', 1)).toBeNull();
  });

  it('makes the first heading the root and bullets its children', () => {
    const doc = markdownToDoc('# Why are sales down?\n- Pricing\n- Demand\n- Distribution', 1);
    expect(doc).not.toBeNull();
    expect(doc?.nodes[doc.rootId]?.label).toBe('Why are sales down?');
    expect(childLabels(doc, doc?.rootId ?? '')).toEqual(['Pricing', 'Demand', 'Distribution']);
  });

  it('nests by indentation', () => {
    const doc = markdownToDoc('# Root\n- A\n  - A1\n  - A2\n- B', 1);
    const rootKids = childrenOf(doc as never, doc?.rootId as never);
    expect(rootKids.map((n) => n.label)).toEqual(['A', 'B']);
    const a = rootKids[0];
    expect(childLabels(doc, a?.id ?? '')).toEqual(['A1', 'A2']);
  });

  it('accepts numbered and *-bullets, and a bare first line as the root', () => {
    const doc = markdownToDoc('My question\n1. First\n2. Second\n   * Nested', 1);
    expect(doc?.nodes[doc.rootId]?.label).toBe('My question');
    const kids = childrenOf(doc as never, doc?.rootId as never);
    expect(kids.map((n) => n.label)).toEqual(['First', 'Second']);
    expect(childLabels(doc, kids[1]?.id ?? '')).toEqual(['Nested']);
  });

  it('round-trips the structure of an exported Markdown outline', () => {
    const source = markdownToDoc('# Sales\n- Pricing\n  - Too high\n- Demand', 1);
    const md = toMarkdown(source as never, en);
    const back = markdownToDoc(md, 2);
    // The hierarchy survives a round-trip (labels carry export meta, so compare shape).
    expect(back?.nodes[back.rootId]?.label).toContain('Sales');
    const kids = childrenOf(back as never, back?.rootId as never);
    expect(kids).toHaveLength(2);
    expect(childLabels(back, kids[0]?.id ?? '')).toHaveLength(1); // Pricing → Too high
  });

  it('drops exported evidence lines rather than turning them into nodes', () => {
    const doc = markdownToDoc('# Root\n- Claim\n  - ✓ (strong) supporting fact', 1);
    const claim = childrenOf(doc as never, doc?.rootId as never)[0];
    expect(claim?.label).toBe('Claim');
    expect(childLabels(doc, claim?.id ?? '')).toEqual([]); // evidence line skipped
  });
});

describe('importing our own export', () => {
  it('brings back only the branches, with clean labels, from a fully worked tree', () => {
    let doc = createDoc('Why are page loads slow?', 0);
    const a = addChild(doc, doc.rootId, 'Database');
    const b = addChild(a.doc, doc.rootId, 'Network');
    const leaf = addChild(b.doc, a.childId, 'Missing index');
    doc = addFact(leaf.doc, { id: 'f1', dimension: 'where', is: 'EU', isNot: 'US' });
    doc = setExplains(doc, a.childId, 'f1', 'no');
    doc = setKillTest(doc, a.childId, 'Replay\nthe slow query');
    doc = setPrediction(doc, a.childId, 'Load drops by half');
    doc = setStatus(doc, a.childId, 'supported');
    doc = setPriority(doc, a.childId, { impact: 'high', ease: 'low' });
    doc = setNodeValue(doc, doc.rootId, { amount: 9, unit: 's' });
    doc = setNodeValue(doc, a.childId, { amount: 1200.5, unit: 'ms (p95)' });
    doc = setPriority(doc, b.childId, { impact: 'high', ease: 'high' });
    doc = addEvidence(doc, a.childId, createEvidence('Slow log', true));
    doc = addLink(doc, { id: 'l1', a: a.childId, b: b.childId, note: 'only together' });

    const back = markdownToDoc(toMarkdown(doc, en), 1);
    expect(back?.nodes[back.rootId]?.label).toBe('Why are page loads slow?');
    expect(childLabels(back, back?.rootId ?? '')).toEqual(['Database', 'Network']);
    const db = childrenOf(back as never, back?.rootId as never)[0]?.id ?? '';
    expect(childLabels(back, db)).toEqual(['Missing index']);
    expect(Object.keys(back?.nodes ?? {})).toHaveLength(4);
  });
});

it("leaves a user's own brackets and dashes in the label", () => {
  const doc = markdownToDoc('# Q\n- Cost (2024)\n- Growth — high priority\n- __Bold__', 1);
  expect(childLabels(doc, doc?.rootId ?? '')).toEqual([
    'Cost (2024)',
    'Growth — high priority',
    '__Bold__',
  ]);
});

describe('graftCaptureOutline', () => {
  it('adds a flat list as direct children of the parent', () => {
    const doc = createDoc('Root', 1);
    const next = graftCaptureOutline(doc, doc.rootId, 'Pricing\nDemand\nDistribution');
    expect(childLabels(next, doc.rootId)).toEqual(['Pricing', 'Demand', 'Distribution']);
  });

  it('nests indented lines under the preceding line', () => {
    const doc = createDoc('Root', 1);
    const next = graftCaptureOutline(
      doc,
      doc.rootId,
      'Pricing\n  Cost floor\n  Value ceiling\nDemand'
    );
    const kids = childrenOf(next, doc.rootId);
    expect(kids.map((n) => n.label)).toEqual(['Pricing', 'Demand']);
    expect(childLabels(next, kids[0]?.id ?? '')).toEqual(['Cost floor', 'Value ceiling']);
  });

  it('strips bullet markers and is a no-op on empty text', () => {
    const doc = createDoc('Root', 1);
    expect(graftCaptureOutline(doc, doc.rootId, '   \n')).toBe(doc);
    const next = graftCaptureOutline(doc, doc.rootId, '- Pricing\n- Demand');
    expect(childLabels(next, doc.rootId)).toEqual(['Pricing', 'Demand']);
  });
});
