// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyToClipboard, downloadDataUrl, downloadText } from './download';

describe('copyToClipboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('writes the text to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyToClipboard('hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('reports a blocked clipboard instead of throwing', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
    });
    await expect(copyToClipboard('x')).resolves.toBe(false);
  });
});

describe('downloads', () => {
  const clicked: HTMLAnchorElement[] = [];

  beforeEach(() => {
    clicked.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:abc');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function mockClick(
      this: HTMLAnchorElement
    ) {
      clicked.push(this);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('downloadText creates a blob anchor with the filename and revokes the URL after the click', () => {
    vi.useFakeTimers();
    try {
      downloadText('tree.json', '{}', 'application/json');
      expect(clicked).toHaveLength(1);
      expect(clicked[0]?.download).toBe('tree.json');
      expect(clicked[0]?.href).toContain('blob:abc');
      expect(document.querySelector('a')).toBeNull(); // anchor cleaned up

      // Revoking in the same task can cancel a download that has not started
      // fetching yet, so it must be deferred — not merely called eventually.
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:abc');
    } finally {
      vi.useRealTimers();
    }
  });

  it('downloadDataUrl clicks an anchor pointing at the data URL', () => {
    downloadDataUrl('tree.png', 'data:image/png;base64,XXX');
    expect(clicked[0]?.download).toBe('tree.png');
    expect(clicked[0]?.href).toBe('data:image/png;base64,XXX');
  });
});
