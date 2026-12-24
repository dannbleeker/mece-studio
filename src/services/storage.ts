import { migrateToCurrent, type RawDocument } from '@/domain/migrations';
import { sanitizeDoc } from '@/domain/sanitize';
import { DEFAULT_SETTINGS, type Settings } from '@/domain/settings';
import { asLocaleCode, type DocId, type IssueTreeDoc } from '@/domain/types';

const LIBRARY_KEY = 'mece-studio:library:v1';
const LEGACY_DOC_KEY = 'mece-studio:doc:v1';
const docKey = (id: string) => `mece-studio:doc:${id}`;
const SETTINGS_KEY = 'mece-studio:settings:v1';
const OPEN_TABS_KEY = 'mece-studio:tabs:v1';
const USER_TEMPLATES_KEY = 'mece-studio:userTemplates:v1';

/** A user-saved reusable template — a tree's structure with instance data stripped. */
export interface UserTemplate {
  id: string;
  name: string;
  doc: IssueTreeDoc;
}

/** One entry in the document library — enough to list it without loading it. */
export interface LibraryEntry {
  id: string;
  name: string;
}

/** The set of saved trees and which one is open. */
export interface Library {
  activeId: string;
  docs: LibraryEntry[];
}

/** localStorage if it's available (guarded for SSR / node test env). */
function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isEntry(value: unknown): value is LibraryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  return typeof e.id === 'string' && typeof e.name === 'string';
}

function isLibrary(value: unknown): value is Library {
  if (typeof value !== 'object' || value === null) return false;
  const l = value as Record<string, unknown>;
  return typeof l.activeId === 'string' && Array.isArray(l.docs);
}

/**
 * Migrate an unvalidated, parsed value up to the current schema, then settle its
 * shape. Returns `null` for anything that isn't an object or can't be made into
 * a document. This is the single seam every document read — localStorage, the
 * legacy key, saved templates, file import and share links — passes through.
 *
 * The checks live in `sanitizeDoc` rather than at each reader: a missing
 * `evidence` list, a cycle or a two-parent node would throw or spin in the
 * canvas and the exporters, none of which carry their own guard. Enforcing it
 * once at the door makes every one of them safe by invariant.
 */
function coerceDoc(parsed: unknown): IssueTreeDoc | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  return sanitizeDoc(migrateToCurrent(parsed as RawDocument));
}

/** Read a stored document by key, migrating it before its shape is trusted. */
function readDoc(key: string): IssueTreeDoc | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    if (!raw) return null;
    return coerceDoc(JSON.parse(raw));
  } catch {
    return null;
  }
}

function readJson<T>(key: string, guard: (v: unknown) => v is T): T | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return guard(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Persist `value` under `key`. Returns whether the write actually landed.
 *
 * Most callers legitimately ignore the result — a failed autosave is non-fatal
 * and the next keystroke retries. It is returned for the one caller that must
 * not ignore it: a migration that deletes the original after copying it. Quota
 * is the realistic failure here, and a quota error arrives exactly when the
 * user has the most to lose.
 */
function writeJson(key: string, value: unknown): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Quota / serialization errors are non-fatal for a local-first app.
    return false;
  }
}

/** Parse + validate a JSON string as a document (for file import). */
export function parseDoc(json: string): IssueTreeDoc | null {
  try {
    return coerceDoc(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * The display name for a document — its root question, or `fallback` when the
 * root has no text yet. The fallback is passed in rather than hardcoded because
 * it is a word: callers read it from the active locale's catalogue
 * (`m.content.untitledTree`), which keeps this service language-free.
 */
export function docName(doc: IssueTreeDoc, fallback: string): string {
  return doc.nodes[doc.rootId]?.label?.trim() || fallback;
}

export function loadDocById(id: string): IssueTreeDoc | null {
  const doc = readDoc(docKey(id));
  // The key is what the library lists. A blob claiming another id would save its
  // edits under that one, so they'd be gone on the next load.
  return doc && doc.id !== id ? { ...doc, id: id as DocId } : doc;
}

/** Persist one document. Returns false when the write was refused (quota, no storage). */
export function saveDocById(doc: IssueTreeDoc): boolean {
  return writeJson(docKey(doc.id), doc);
}

export function removeDocById(id: string): void {
  storage()?.removeItem(docKey(id));
}

export function loadLibrary(): Library | null {
  const library = readJson(LIBRARY_KEY, isLibrary);
  // Drop unusable entries, not the whole index: a null here reads as "never used"
  // and would have the caller seed a fresh library over every tree still listed.
  return library && { activeId: library.activeId, docs: library.docs.filter(isEntry) };
}

/**
 * Overwrite the whole index. Only for seeding storage (tests, a first-ever
 * run); every edit from a running window goes through `updateLibrary`, which
 * merges instead of replacing.
 */
export function saveLibrary(library: Library): boolean {
  return writeJson(LIBRARY_KEY, library);
}

/** What one action does to the index — a delta, never a full replacement. */
export interface LibraryChange {
  /** The tree this window now has open; omitted = leave it as it is. */
  activeId?: string;
  /** Add these entries, or rename them in place if already listed. */
  upsert?: LibraryEntry[];
  /** Drop these ids. */
  remove?: string[];
}

/**
 * Apply `change` to the index as it is in storage NOW, and return the result.
 *
 * Read-modify-write instead of writing this window's in-memory list: two open
 * windows share one index, and replacing it from a stale copy is what used to
 * delete the trees the other window created, or bring back the ones it
 * deleted. A delta only touches the entries this action is about.
 *
 * `fallback` is the base when nothing readable is persisted (storage blocked,
 * a first run) — the in-memory library, so a window without storage still
 * behaves exactly as before.
 */
export function updateLibrary(change: LibraryChange, fallback: Library): Library {
  const base = loadLibrary() ?? fallback;
  const removed = new Set(change.remove ?? []);
  const docs = base.docs.filter((e) => !removed.has(e.id));
  for (const entry of change.upsert ?? []) {
    const at = docs.findIndex((e) => e.id === entry.id);
    if (at === -1) docs.push(entry);
    else docs[at] = entry;
  }
  const next: Library = { activeId: change.activeId ?? base.activeId, docs };
  writeJson(LIBRARY_KEY, next);
  return next;
}

/**
 * Call `onChange` whenever ANOTHER window rewrites the library index. The
 * browser fires `storage` only in the windows that didn't make the write, so
 * this never echoes a window's own changes back to it. A `null` key is a
 * whole-storage clear, which takes the index with it. Returns an unsubscribe.
 */
export function onLibraryChanged(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (e: StorageEvent) => {
    if (e.key === LIBRARY_KEY || e.key === null) onChange();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/**
 * Load the persisted library and its active document, migrating a legacy
 * single-document save (`mece-studio:doc:v1`) into the library on first run.
 * Returns `null` only when there is no saved library at all (a first-ever run —
 * the store then seeds a fresh starter tree). A library the user emptied by
 * deleting every tree is a real, loadable state: it returns with `doc: null` so
 * the store keeps an empty library instead of reseeding a starter.
 *
 * `untitledFallback` names a library entry migrated from the pre-library save
 * format when its root question is blank. Passed in rather than hardcoded — it
 * is a word, and this service stays language-free.
 */
export function loadWorkspace(
  untitledFallback: string
): { library: Library; doc: IssueTreeDoc | null } | null {
  const s = storage();
  if (!s) return null;

  let library = loadLibrary();
  if (!library) {
    const legacy = readDoc(LEGACY_DOC_KEY);
    if (legacy) {
      // Copy, THEN delete — and only if the copy landed. `saveDocById` swallows a
      // quota failure, so deleting unconditionally meant a full localStorage could
      // erase the user's only tree: the copy never written, the original removed.
      // On a failed copy the legacy key stays put and the next run migrates again,
      // which is the harmless outcome; the alternative is not.
      if (saveDocById(legacy)) {
        s.removeItem(LEGACY_DOC_KEY);
        library = {
          activeId: legacy.id,
          docs: [{ id: legacy.id, name: docName(legacy, untitledFallback) }],
        };
        saveLibrary(library);
      }
    }
  }
  if (!library) return null; // never used → caller seeds the onboarding starter

  // A library the user emptied (deleted every tree) is an intentional empty
  // state, not a cold start — load it as empty rather than reseeding a starter.
  if (library.docs.length === 0) return { library: { activeId: '', docs: [] }, doc: null };

  // Fall back to the first doc if the active id is stale.
  const activeId = library.docs.some((d) => d.id === library.activeId)
    ? library.activeId
    : (library.docs[0]?.id ?? '');
  const doc = loadDocById(activeId);
  if (doc) return { library: { ...library, activeId }, doc };

  // The active blob is unreadable (e.g. a swallowed quota-save left it missing).
  // Returning null here would make the caller reseed and OVERWRITE the library,
  // orphaning every other saved tree — so fall back to any doc that still loads.
  for (const entry of library.docs) {
    const other = loadDocById(entry.id);
    if (other) return { library: { ...library, activeId: entry.id }, doc: other };
  }
  // Nothing loads: keep the library index (don't reseed over it); the caller seeds
  // a scratch doc while the entries survive for a later successful read.
  return { library: { ...library, activeId: '' }, doc: null };
}

/** Load global app settings, merged over defaults so unknown/absent keys degrade gracefully. */
export function loadSettings(): Settings {
  const raw = readJson<Record<string, unknown>>(
    SETTINGS_KEY,
    (v): v is Record<string, unknown> => typeof v === 'object' && v !== null
  );
  if (!raw) return { ...DEFAULT_SETTINGS };
  return {
    // An unknown or removed locale code falls back to the default rather than
    // leaving the app pointing at a catalogue that no longer ships.
    locale: asLocaleCode(raw.locale) ?? DEFAULT_SETTINGS.locale,
    sortSiblingsByPriority:
      typeof raw.sortSiblingsByPriority === 'boolean'
        ? raw.sortSiblingsByPriority
        : DEFAULT_SETTINGS.sortSiblingsByPriority,
    strictOverlap:
      typeof raw.strictOverlap === 'boolean' ? raw.strictOverlap : DEFAULT_SETTINGS.strictOverlap,
    formulaTolerance:
      typeof raw.formulaTolerance === 'number' && raw.formulaTolerance > 0
        ? raw.formulaTolerance
        : DEFAULT_SETTINGS.formulaTolerance,
  };
}

export function saveSettings(settings: Settings): void {
  writeJson(SETTINGS_KEY, settings);
}

/** The ids of the trees the user had open in tabs (empty/absent on first run). */
export function loadOpenTabs(): string[] {
  const raw = readJson<unknown[]>(OPEN_TABS_KEY, Array.isArray);
  return raw ? [...new Set(raw.filter((id): id is string => typeof id === 'string'))] : [];
}

export function saveOpenTabs(ids: string[]): void {
  writeJson(OPEN_TABS_KEY, ids);
}

function isTemplateShape(v: unknown): v is { id: string; name: string; doc: unknown } {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as UserTemplate).id === 'string' &&
    typeof (v as UserTemplate).name === 'string'
  );
}

/**
 * The user's saved custom templates (empty on first run).
 *
 * Each template's document goes through `coerceDoc`, exactly like a document
 * read from its own key or imported from a file — templates are persisted
 * `IssueTreeDoc`s and are just as old as the trees beside them, so they need the
 * same migration. Skipping it was harmless only while the migration registry was
 * empty; the first real `SCHEMA_VERSION` bump would have loaded every saved
 * template at the old schema and treated it as current. A template that can't be
 * coerced is dropped rather than surfaced as a broken tile.
 *
 * `fallback` is the answer when nothing readable is stored: a window without
 * storage passes its in-memory list, so it still behaves.
 */
export function loadUserTemplates(fallback: UserTemplate[] = []): UserTemplate[] {
  const raw = readJson<unknown[]>(USER_TEMPLATES_KEY, Array.isArray);
  if (!raw) return fallback;
  const out: UserTemplate[] = [];
  for (const entry of raw) {
    if (!isTemplateShape(entry)) continue;
    const doc = coerceDoc(entry.doc);
    if (doc) out.push({ id: entry.id, name: entry.name, doc });
  }
  return out;
}

export function saveUserTemplates(list: UserTemplate[]): void {
  writeJson(USER_TEMPLATES_KEY, list);
}
