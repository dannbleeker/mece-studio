import type { IssueTreeDoc } from './types';
import { freshMece } from './types/split';

/**
 * Strip a document down to a reusable template: its structure and labels (nodes,
 * splits, decomposition, dimension, operator, and the structural `logic` mode)
 * with all instance data removed — values, evidence, priority, notes, hypothesis
 * status, the governing answer, the problem brief, the "is / is not" facts, the
 * combined-cause links with their notes, and each split's "so-what" summary. So a saved template seeds a clean starting point, not a filled-in
 * analysis. Pure.
 */
export function templateFromDoc(doc: IssueTreeDoc): IssueTreeDoc {
  const nodes = {} as IssueTreeDoc['nodes'];
  for (const n of Object.values(doc.nodes)) {
    nodes[n.id] = { id: n.id, label: n.label, status: 'open', evidence: [] };
  }
  // Splits carry structure (kept), but `summary` is instance data, and the cached
  // MECE findings quote it (branch labels, totals); the engine rebuilds those.
  const splits = {} as IssueTreeDoc['splits'];
  for (const s of Object.values(doc.splits)) {
    const next = { ...s, mece: freshMece() };
    delete next.summary;
    splits[s.id] = next;
  }
  // Undated, so a tree opened from it starts its own clock.
  const template: IssueTreeDoc = { ...doc, nodes, splits, createdAt: 0, updatedAt: 0 };
  delete template.answer;
  delete template.problemBrief;
  delete template.facts;
  delete template.links;
  return template;
}
