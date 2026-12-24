/**
 * Text that may span lines, folded onto one: a label, or a note in a bullet that
 * a line break would split. Split and joined rather than matched with
 * `\s*\n\s*`, which takes quadratic time over a long run of spaces: a shared file
 * holding one would freeze the app on every load.
 */
export const oneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
