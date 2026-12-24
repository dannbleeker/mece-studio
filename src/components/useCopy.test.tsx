// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/i18n/locales/en';
import { copyToClipboard } from '@/services/download';
import { showToast } from './toast/toastStore';
import { useCopy } from './useCopy';

vi.mock('@/services/download', () => ({ copyToClipboard: vi.fn() }));
vi.mock('./toast/toastStore', () => ({ showToast: vi.fn() }));

function CopyButton() {
  const copy = useCopy();
  return (
    <button type="button" onClick={() => copy('text')}>
      copy
    </button>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useCopy', () => {
  it('says so when the clipboard is blocked, and stays quiet when it worked', async () => {
    render(<CopyButton />);
    vi.mocked(copyToClipboard).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button'));
    vi.mocked(copyToClipboard).mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', en.canvas.copyFailed));
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
