import { describe, expect, it } from 'vitest';
import { oneLine } from './text';

describe('oneLine', () => {
  it('folds lines onto one and trims the ends', () => {
    expect(oneLine('  Why\r\n\n   now? ')).toBe('Why now?');
    expect(oneLine('keeps  inner   spaces')).toBe('keeps  inner   spaces');
    expect(oneLine(' \n ')).toBe('');
  });

  it('drops control characters, which XML exports cannot hold', () => {
    expect(oneLine('Sales\u000bdown\u0001')).toBe('Sales down');
  });

  it('stays fast on a long run of spaces', () => {
    const text = `a${' '.repeat(300_000)}b`;
    const start = performance.now();
    expect(oneLine(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(1000); // the regex took most of a minute
  });
});
