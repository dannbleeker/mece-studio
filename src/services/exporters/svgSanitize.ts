/**
 * Sanitise an SVG string before it is written to a file.
 *
 * An exported `.svg` is a standalone document a browser will *execute* when
 * opened, so a diagram export must never carry script. MECE's canvas content is
 * already inert (React-escaped text, never raw HTML — see
 * `components/canvas/export-safety.test.ts`), but exporting via
 * `html-to-image`'s `toSvg` serialises the live DOM into an SVG with a
 * `<foreignObject>` HTML clone, so we defend at the sink too: parse the SVG and
 * strip anything executable before it leaves the app. Mirrors the spirit of
 * mindmap-studio's `io/svgSanitize.ts`.
 */

/** Elements removed wholesale — they can load or run code. */
const DANGEROUS_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base']);
/** Attributes that carry a URL we must vet, by local name so `xlink:href` (any prefix) counts. */
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction']);
/** Schemes that execute when followed. `data:` is only safe as an image or a font. */
const DANGEROUS_URL = /^(?:javascript:|vbscript:|data:(?!image\/|font\/))/i;

/** A name without its namespace prefix, lower-cased: `<svg:script>` is a script too. */
const localName = (name: string): string => name.slice(name.indexOf(':') + 1).toLowerCase();

/**
 * Whether a URL would run code. Browsers ignore control characters and
 * whitespace while reading a scheme, so `java\nscript:` counts; drop them first.
 */
const isDangerousUrl = (url: string): boolean =>
  DANGEROUS_URL.test([...url].filter((c) => c > ' ').join(''));

/** SVG animation can write an attribute after load, past any check made here. */
function animatesUnsafely(el: Element): boolean {
  const target = localName(el.getAttribute('attributeName')?.trim() ?? '');
  return URL_ATTRS.has(target) || target.startsWith('on');
}

/** Recursively strip dangerous elements and attributes in-place. */
function scrub(el: Element): void {
  for (const child of Array.from(el.children)) {
    if (DANGEROUS_TAGS.has(localName(child.tagName)) || animatesUnsafely(child)) child.remove();
    else scrub(child);
  }
  for (const name of el.getAttributeNames()) {
    const local = localName(name);
    // Event handlers (onload, onclick, onbegin, …) never belong in an export.
    const handler = local.startsWith('on');
    if (handler || (URL_ATTRS.has(local) && isDangerousUrl(el.getAttribute(name) ?? ''))) {
      el.removeAttribute(name);
    }
  }
}

/**
 * Return `svg` with every script element, inline event handler, and
 * script-bearing URL removed. Fails closed: returns `''` if the input can't be
 * parsed as SVG, or if the environment has no DOM parser.
 */
export function sanitizeSvg(svg: string): string {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return '';
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  // A parse error yields a <parsererror> document — refuse to emit it.
  if (doc.getElementsByTagName('parsererror').length > 0) return '';
  const root = doc.documentElement;
  if (localName(root.tagName) !== 'svg') return '';
  scrub(root);
  return new XMLSerializer().serializeToString(root);
}
