import { FORMULA_TOLERANCE, MIN_SPLIT_CHILDREN } from '../constants';
import { combineValues } from '../rollup';
import type {
  CheckResult,
  DecompositionType,
  IssueNode,
  IssueTreeDoc,
  MeceStatus,
  Split,
  SplitId,
} from '../types';

/** Tunable knobs for the MECE checks (surfaced in app Settings). */
export interface MeceOptions {
  /** Relative tolerance for formula reconciliation (children combined vs parent). */
  formulaTolerance: number;
  /** Stricter sibling-overlap heuristic — also flags shorter shared words. */
  strictOverlap: boolean;
}

export const DEFAULT_MECE_OPTIONS: MeceOptions = {
  formulaTolerance: FORMULA_TOLERANCE,
  strictOverlap: false,
};

// Words too generic to signal a real overlap, plus the placeholder nouns the
// scaffolds seed (so a fresh "Segment 1 / Segment 2" doesn't flag itself).
//
// The vocabulary is a union across the languages people write trees in, not
// keyed by the UI locale: a tree's labels are user text in whatever language
// its author chose, so an English UI can hold a Danish tree. A Danish function
// word in an English tree is harmless — it simply never appears. Matching runs
// on normalised tokens, so entries are lower-case and accent-exact.
const OVERLAP_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'per',
  'of',
  'to',
  'in',
  'on',
  'or',
  'by',
  'vs',
  'versus',
  'not',
  'new',
  'issue',
  'issues',
  'sub',
  'item',
  'items',
  'area',
  'areas',
  'segment',
  'segments',
  'stage',
  'stages',
  'term',
  'terms',
  'component',
  'components',
  'part',
  'parts',
  'group',
  'groups',
  'branch',
  'branches',
  'option',
  'options',
  'other',
  'others',
  // Danish function words (three letters and up — shorter ones never pass the
  // minimum token length anyway).
  'den',
  'det',
  'til',
  'fra',
  'med',
  'ved',
  'mod',
  'ikke',
  'eller',
  'samt',
  'efter',
  'mellem',
  'andet',
  'andre',
  'øvrige',
  'øvrigt',
]);

// Words that mark a branch as the remainder bucket, matched as whole tokens.
// Token matching (rather than a `\b…\b` regex) is what makes this work outside
// a–z: `\b` is ASCII-only in JavaScript, so `/\bøvrige\b/` can never match.
const OTHER_WORDS = new Set([
  'other',
  'others',
  'remaining',
  'remainder',
  'rest',
  'misc',
  'miscellaneous',
  // Danish
  'andet',
  'andre',
  'øvrige',
  'øvrigt',
  'resten',
  'resterende',
  'diverse',
]);

const OTHER_PHRASE = /(?:^|\s)everything\s+else(?:\s|$)/iu;

/**
 * Split a label into lower-case word tokens. `\p{L}` / `\p{N}` keep every
 * letter and digit — æ, ø, å, é, ü — inside its word; the old `[^a-z0-9]`
 * split cut "Østjylland" down to "stjylland". NFC first so a decomposed "ø"
 * (o + combining stroke) and a precomposed one compare equal.
 */
function wordTokens(label: string): string[] {
  return label
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Fold a regular English plural onto its singular so "Store" and "Stores"
 * read as the same word. Deliberately light: only a trailing `-s` on words of
 * five letters or more, never `-ss` ("business", "process"), and `-ies` → `-y`.
 * A miss here only costs a missed overlap; a wrong fold would invent one, so
 * irregular and non-English plurals are left alone on purpose.
 */
function stem(token: string): string {
  if (token.length >= 5 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length >= 5 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}

function contentTokens(label: string, minLength: number): string[] {
  return wordTokens(label)
    .filter((t) => t.length >= minLength && !OVERLAP_STOPWORDS.has(t))
    .map(stem);
}

/** Is this branch the remainder ("Other", "Øvrige", "Everything else")? */
function isOtherBucket(label: string): boolean {
  return OTHER_PHRASE.test(label) || wordTokens(label).some((t) => OTHER_WORDS.has(t));
}

/**
 * ME heuristic for split types we can't prove exclusive: flag siblings that
 * share a content word. A word shared by *every named* sibling (when there are
 * ≥3 branches) is the dimension they're split on — not an overlap — so it's
 * ignored; the check then collects every overlapping pair and reports the
 * first, naming the pair.
 *
 * "Named" excludes the remainder bucket: "Large stores / Small stores / Other"
 * is cut on *stores*, and the Other bucket not repeating the word doesn't make
 * the two named segments overlap.
 */
function siblingOverlap(children: IssueNode[], strict: boolean): CheckResult {
  const minLength = strict ? 3 : 4;
  const n = children.length;
  const isOther = children.map((c) => isOtherBucket(c.label));
  const named = isOther.filter((o) => !o).length;
  // token → indexes of the children whose label contains it.
  const tokenChildren = new Map<string, number[]>();
  children.forEach((child, i) => {
    for (const token of new Set(contentTokens(child.label, minLength))) {
      const idxs = tokenChildren.get(token);
      if (idxs) idxs.push(i);
      else tokenChildren.set(token, [i]);
    }
  });

  const pairs: { a: string; b: string; token: string }[] = [];
  const seenPair = new Set<string>();
  for (const [token, idxs] of tokenChildren) {
    if (idxs.length < 2) continue;
    // A word every named sibling shares is the split's dimension, not an
    // overlap — whether or not the remainder bucket repeats it.
    const namedSharing = idxs.filter((i) => !isOther[i]).length;
    if (n >= 3 && named >= 2 && namedSharing === named) continue;
    for (let i = 0; i < idxs.length; i++) {
      for (let j = i + 1; j < idxs.length; j++) {
        const key = `${idxs[i]}-${idxs[j]}`;
        if (seenPair.has(key)) continue;
        seenPair.add(key);
        const a = children[idxs[i] as number];
        const b = children[idxs[j] as number];
        if (a && b) pairs.push({ a: a.label, b: b.label, token });
      }
    }
  }

  const first = pairs[0];
  if (!first) {
    return { state: 'unknown', message: { code: 'mece.exclusive.noObviousOverlap' } };
  }
  return {
    state: 'warn',
    message: {
      code: 'mece.exclusive.siblingOverlap',
      params: { a: first.a, b: first.b, token: first.token, more: pairs.length - 1 },
    },
  };
}

// A branch whose *whole* label states an axis to cut on ("By region", "Per
// quarter") rather than a category. Anchored to the start so it catches the
// real mistake — listing cut-methods as branches — without firing on ordinary
// labels that merely contain "by"/"per" (e.g. "Grow revenue by expansion").
const AXIS_PHRASE = /^(?:by|per)\s+(\p{L}[\p{L}-]{2,})/iu;

function axisMarker(label: string): string | null {
  const m = AXIS_PHRASE.exec(label.normalize('NFC').trim());
  return m?.[1] ? m[1].toLowerCase() : null;
}

/**
 * Conservative lexical mixed-axis check: fires only when ≥2 siblings each *name*
 * a decomposition axis up front ("By X" / "Per X") and those axes differ — the
 * classic non-ME slip of listing several ways to cut instead of one cut's
 * categories. High-precision by design (you're flagged only if you wrote the
 * axes out), and it runs only after `siblingOverlap` finds nothing, so it adds
 * signal without masking a concrete overlap.
 */
function mixedAxis(children: IssueNode[]): CheckResult {
  const markers = children.map((c) => axisMarker(c.label)).filter((m): m is string => m !== null);
  const distinct = [...new Set(markers)];
  if (markers.length >= 2 && distinct.length >= 2) {
    return {
      state: 'warn',
      message: { code: 'mece.exclusive.mixedAxis', params: { axes: distinct.slice(0, 3) } },
    };
  }
  return { state: 'unknown' };
}

/** CE check for segments: they're only exhaustive with an explicit "Other" bucket. */
function segmentExhaustive(children: IssueNode[]): CheckResult {
  const hasOther = children.some((c) => isOtherBucket(c.label));
  return hasOther
    ? { state: 'pass', message: { code: 'mece.exhaustive.segmentHasOther' } }
    : { state: 'warn', message: { code: 'mece.exhaustive.segmentNeedsOther' } };
}

/**
 * The distinct units declared across a formula split's parent and children.
 *
 * Blank units are ignored: leaving the unit empty is normal, and means "same as
 * everything else here", not a second unit. Comparison is case- and
 * whitespace-insensitive so "DKK m" and "dkk m" are one unit, not two.
 */
function declaredUnits(parent: IssueNode | undefined, children: IssueNode[]): string[] {
  const seen = new Map<string, string>();
  for (const node of [parent, ...children]) {
    const unit = node?.value?.unit?.trim();
    if (!unit) continue;
    const key = unit.toLowerCase().replace(/\s+/g, ' ');
    if (!seen.has(key)) seen.set(key, unit);
  }
  return [...seen.values()];
}

function formulaExhaustive(
  split: Split,
  children: IssueNode[],
  doc: IssueTreeDoc,
  tolerance: number
): CheckResult {
  const parent = doc.nodes[split.parentId];

  // Adding or subtracting terms in different units produces a number that means
  // nothing, so neither "reconciles" nor "off by x%" would be a true answer —
  // say what is actually wrong instead. A product is exempt: multiplying
  // dimensions is *supposed* to change unit (k DKK × k units = M DKK), which is
  // exactly how the value-driver examples are built.
  if (split.operator !== 'product') {
    const units = declaredUnits(parent, children);
    if (units.length > 1) {
      return {
        state: 'warn',
        message: { code: 'mece.exhaustive.formulaMixedUnits', params: { units } },
      };
    }
  }

  const parentValue = parent?.value?.amount;
  const childValues = children.map((c) => c.value?.amount);
  if (parentValue === undefined || childValues.some((v) => v === undefined)) {
    return { state: 'unknown', message: { code: 'mece.exhaustive.formulaNeedsValues' } };
  }
  const combined = combineValues(childValues as number[], split.operator);
  const denom = Math.abs(parentValue) > 1e-9 ? Math.abs(parentValue) : 1;
  const rel = Math.abs(combined - parentValue) / denom;
  // Raw numbers only — the edge applies Intl.NumberFormat for the locale.
  return rel <= tolerance
    ? {
        state: 'pass',
        message: { code: 'mece.exhaustive.formulaReconciles', params: { combined } },
      }
    : {
        state: 'warn',
        message: {
          code: 'mece.exhaustive.formulaOff',
          params: { combined, parent: parentValue, relative: rel },
        },
      };
}

// A term that reads like a running total — summing it double-counts the rest.
const TOTAL_TERM = /\b(total|overall|aggregate|combined)\b/i;

/**
 * ME for a formula split. Product / difference terms are exclusive dimensions by
 * construction. Additive (sum) terms *can* double-count, so flag the classic
 * smells: a term named like a running total, or two terms with the same label.
 * (Semantic double-counts with no lexical tell are the AI judge's job.)
 */
function formulaExclusive(split: Split, children: IssueNode[]): CheckResult {
  const clean: CheckResult = { state: 'pass', message: { code: 'mece.exclusive.formulaClean' } };
  if (split.operator && split.operator !== 'sum') return clean;
  const total = children.find((c) => TOTAL_TERM.test(c.label));
  if (total) {
    return {
      state: 'warn',
      message: { code: 'mece.exclusive.formulaRunningTotal', params: { label: total.label } },
    };
  }
  const labels = children.map((c) => c.label.trim().toLowerCase());
  const dupIndex = labels.findIndex((l, i) => l.length > 0 && labels.indexOf(l) !== i);
  if (dupIndex !== -1) {
    return {
      state: 'warn',
      message: {
        code: 'mece.exclusive.formulaDuplicateTerm',
        params: { label: children[dupIndex]?.label ?? '' },
      },
    };
  }
  return clean;
}

// Words that turn a branch into the negation of its sibling ("not-A", "No —
// hold", "Without a card", "Ikke i butikken").
const NEGATION_WORDS = new Set([
  'not',
  'no',
  'non',
  'none',
  'never',
  'nothing',
  'without',
  // Danish
  'ikke',
  'ingen',
  'intet',
  'uden',
]);

// Prefixes that negate the word they're glued to. Deliberately not "in-",
// "im-", "dis-": they start too many ordinary words ("Internet", "Income",
// "Display") to read as proof of a complement.
const NEGATION_PREFIXES = ['non', 'un', 'u'];

// Pairs that are complements by meaning without either side negating the other.
const COMPLEMENT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['online', 'offline'],
  ['internal', 'external'],
  ['inside', 'outside'],
  ['inbound', 'outbound'],
  ['new', 'existing'],
  // Danish
  ['intern', 'ekstern'],
  ['ny', 'eksisterende'],
  ['nye', 'eksisterende'],
];

/** Same tokens except one, where `neg` is `base` with a negating prefix glued on. */
function differsByNegatingPrefix(base: string[], neg: string[]): boolean {
  if (base.length !== neg.length) return false;
  const diffs = base.flatMap((t, i) => (t === neg[i] ? [] : [i]));
  if (diffs.length !== 1) return false;
  const i = diffs[0] as number;
  const b = base[i] as string;
  const n = neg[i] as string;
  return NEGATION_PREFIXES.some((p) => n === p + b && b.length >= 3);
}

/**
 * Do two labels read as A / not-A? Only then is a binary split *provably* MECE;
 * "Revenue / Costs" put in a binary split is two topics, not a complement, and
 * the engine shouldn't vouch for it. Conservative in the other direction too:
 * it recognises a negation word, a negating prefix, or a known complement pair,
 * and nothing subtler — anything else falls back to an honest "not shown".
 */
function readsAsComplement(a: string, b: string): boolean {
  const ta = wordTokens(a);
  const tb = wordTokens(b);
  // One side has to negate the other: "No budget / No time" is two topics.
  const negates = (tokens: string[]) => tokens.some((t) => NEGATION_WORDS.has(t));
  if (negates(ta) !== negates(tb)) return true;
  if (differsByNegatingPrefix(ta, tb) || differsByNegatingPrefix(tb, ta)) return true;
  const sa = new Set(ta);
  const sb = new Set(tb);
  return COMPLEMENT_PAIRS.some(([x, y]) => (sa.has(x) && sb.has(y)) || (sa.has(y) && sb.has(x)));
}

/**
 * A binary split's verdict on either axis. Two branches worded as a complement
 * are provably MECE; two branches that aren't stay `unknown` — not `warn`,
 * because nothing has been shown to be wrong, only not shown to be right.
 */
function binaryStatus(children: IssueNode[], axis: 'exclusive' | 'exhaustive'): CheckResult {
  const [a, b] = children;
  if (children.length !== 2 || !a || !b) {
    return { state: 'warn', message: { code: `mece.${axis}.binaryNeedsTwo` } };
  }
  return readsAsComplement(a.label, b.label)
    ? { state: 'pass', message: { code: `mece.${axis}.binaryClean` } }
    : { state: 'unknown', message: { code: `mece.${axis}.binaryNotComplement` } };
}

/**
 * CE guidance for split types we can't prove exhaustive. The state stays
 * `unknown` (so it never enters the review dock or count — only `warn` does),
 * but a type-specific prompt in the inspector coaches the check the user makes.
 */
function exhaustiveHint(decomposition: DecompositionType): CheckResult {
  switch (decomposition) {
    case 'process':
      return { state: 'unknown', message: { code: 'mece.exhaustive.processEndToEnd' } };
    case 'framework':
      return { state: 'unknown', message: { code: 'mece.exhaustive.frameworkNotPartition' } };
    default:
      return { state: 'unknown', message: { code: 'mece.exhaustive.freeformUnchecked' } };
  }
}

function exclusiveStatus(split: Split, children: IssueNode[], options: MeceOptions): CheckResult {
  switch (split.decomposition) {
    case 'binary':
      return binaryStatus(children, 'exclusive');
    case 'formula':
      return formulaExclusive(split, children);
    default: {
      // A concrete word-overlap is the stronger, more specific finding — keep it
      // first. Only when nothing overlaps do we look for a mixed-axis slip.
      const overlap = siblingOverlap(children, options.strictOverlap);
      if (overlap.state === 'warn') return overlap;
      const mixed = mixedAxis(children);
      return mixed.state === 'warn' ? mixed : overlap;
    }
  }
}

function exhaustiveStatus(
  split: Split,
  children: IssueNode[],
  doc: IssueTreeDoc,
  options: MeceOptions
): CheckResult {
  switch (split.decomposition) {
    case 'binary':
      return binaryStatus(children, 'exhaustive');
    case 'formula':
      return formulaExhaustive(split, children, doc, options.formulaTolerance);
    case 'segment':
      return segmentExhaustive(children);
    default:
      return exhaustiveHint(split.decomposition);
  }
}

/**
 * Evaluate one split's MECE status — mutually exclusive (no overlap) and
 * collectively exhaustive (no gaps). Pure; the heart of the "MECE brain".
 */
export function evaluateSplit(
  split: Split,
  doc: IssueTreeDoc,
  options: MeceOptions = DEFAULT_MECE_OPTIONS
): MeceStatus {
  const children = split.childIds
    .map((id) => doc.nodes[id])
    .filter((n): n is IssueNode => n !== undefined);

  if (children.length < MIN_SPLIT_CHILDREN) {
    return {
      exclusive: { state: 'pass' },
      exhaustive: {
        state: 'warn',
        message: {
          code: 'mece.exhaustive.tooFewChildren',
          params: { min: MIN_SPLIT_CHILDREN },
        },
      },
    };
  }

  // A deductive split is an argument chain (premise → premise → conclusion), not a
  // partition — mutual exclusivity and collective exhaustiveness don't apply. So we
  // don't overlap-check it (an argument SHOULD build on itself); we prompt about the
  // chain instead. Marking a split deductive is the user's declared intent.
  if (split.logic === 'deductive') {
    return {
      exclusive: { state: 'pass', message: { code: 'mece.exclusive.deductive' } },
      exhaustive: { state: 'unknown', message: { code: 'mece.exhaustive.deductive' } },
    };
  }

  return {
    exclusive: exclusiveStatus(split, children, options),
    exhaustive: exhaustiveStatus(split, children, doc, options),
  };
}

/** Recompute MECE status for every split in the doc. Pure — returns a new doc. */
export function recomputeMece(
  doc: IssueTreeDoc,
  options: MeceOptions = DEFAULT_MECE_OPTIONS
): IssueTreeDoc {
  const splits: Record<SplitId, Split> = {};
  for (const [id, split] of Object.entries(doc.splits)) {
    splits[id as SplitId] = { ...split, mece: evaluateSplit(split, doc, options) };
  }
  return { ...doc, splits };
}
