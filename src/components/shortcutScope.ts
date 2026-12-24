/**
 * When a window-level shortcut must stand down.
 *
 * The editor's shortcuts listen on `window`, so they hear every key pressed
 * anywhere: in a field, on a focused button, inside a dialog over the canvas.
 * Both listeners (Workspace, Canvas) ask here, so they can't disagree about
 * which keys are theirs.
 */

const closest = (target: EventTarget | null, selector: string): Element | null =>
  target instanceof Element ? target.closest(selector) : null;

/** A dialog is covering the page. */
export const modalOpen = (): boolean => document.querySelector('[aria-modal="true"]') !== null;

/** The key belongs to a field being typed in, or to a dialog covering the canvas. */
export function shortcutsBlocked(e: KeyboardEvent): boolean {
  return (
    (e.target instanceof HTMLElement && e.target.isContentEditable) ||
    closest(e.target, 'input, textarea, select') !== null ||
    modalOpen()
  );
}

/** Focus is on something that Enter activates and Tab moves on from. */
export function onControl(e: KeyboardEvent): boolean {
  return closest(e.target, 'button, a[href], summary') !== null;
}
