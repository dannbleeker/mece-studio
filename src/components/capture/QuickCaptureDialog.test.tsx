// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useToastStore } from '@/components/toast/toastStore';
import { MAX_NODES } from '@/domain/outlineCapture';
import { childrenOf } from '@/domain/tree';
import { en } from '@/i18n/locales/en';
import { useStore } from '@/store';
import { QuickCaptureDialog } from './QuickCaptureDialog';

const FRESH = useStore.getState();

beforeEach(() => {
  localStorage.clear();
  useStore.setState(FRESH, true);
  useToastStore.setState({ toasts: [] });
});
afterEach(cleanup);

function add(text: string) {
  render(<QuickCaptureDialog onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText(en.app.quickAddFieldLabel), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: en.app.quickAddSubmit }));
}
const bullets = (count: number) =>
  Array.from({ length: count }, (_, i) => `- Line ${i}`).join('\n');
const toasts = () => useToastStore.getState().toasts.map((t) => t.message);

describe('QuickCaptureDialog', () => {
  it('says so when a nested paste is longer than one capture reads', () => {
    add(bullets(MAX_NODES + 1));
    expect(toasts()).toEqual([en.app.importCapped({ max: MAX_NODES })]);
  });

  it('adds a short paste without comment', () => {
    add(bullets(3));
    const { doc } = useStore.getState();
    expect(childrenOf(doc, doc.rootId).map((n) => n.label)).toEqual(['Line 0', 'Line 1', 'Line 2']);
    expect(toasts()).toEqual([]);
  });
});
