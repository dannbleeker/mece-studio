// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '@/components/toast/Toaster';
import { useToastStore } from '@/components/toast/toastStore';
import { MAX_NODES } from '@/domain/markdownImport';
import { en } from '@/i18n/locales/en';
import { useStore } from '@/store';
import { ImportDialog } from './ImportDialog';

const FRESH = useStore.getState();

beforeEach(() => {
  localStorage.clear();
  useStore.setState(FRESH, true);
  useToastStore.setState({ toasts: [] });
});
afterEach(cleanup);

function importLines(count: number) {
  const onClose = vi.fn();
  render(
    <>
      <ImportDialog onClose={onClose} />
      <Toaster />
    </>
  );
  const text = Array.from({ length: count }, (_, i) => `- Line ${i}`).join('\n');
  fireEvent.change(screen.getByLabelText(en.app.importFieldLabel), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: en.app.importSubmit }));
  expect(onClose).toHaveBeenCalled();
}

describe('ImportDialog', () => {
  it('says so when the outline was longer than one import reads', () => {
    importLines(MAX_NODES + 20);
    expect(screen.getByText(en.app.importCapped({ max: MAX_NODES }))).toBeTruthy();
  });

  it('stays quiet for an outline that fits', () => {
    importLines(3);
    expect(screen.queryByText(en.app.importCapped({ max: MAX_NODES }))).toBeNull();
  });
});
