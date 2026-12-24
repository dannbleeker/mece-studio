/**
 * Text that may span lines, folded onto one: a label, or a note in a bullet that
 * a line break would split. Split and joined rather than matched with
 * `\s*\n\s*`, which takes quadratic time over a long run of spaces: a shared file
 * holding one would freeze the app on every load.
 *
 * Every control character counts as a line break, not only a newline. Text pasted
 * from PowerPoint carries vertical tabs, which XML forbids: one in a label is
 * enough to make the picture exports fail and the PowerPoint file unreadable.
 */
export const oneLine = (text: string): string =>
  text
    .split(/\p{Cc}+/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
