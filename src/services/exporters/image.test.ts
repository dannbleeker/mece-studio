// @vitest-environment happy-dom
import type { Node } from '@xyflow/react';
import { afterEach, describe, expect, it } from 'vitest';
import { captureConfig } from './image';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('captureConfig', () => {
  it('shrinks a tree wider than the frame until all of it fits', () => {
    document.body.innerHTML = '<div class="react-flow__viewport"></div>';
    const at = (id: string, x: number): Node => ({
      id,
      position: { x, y: 0 },
      width: 200,
      height: 80,
      data: {},
    });
    const cfg = captureConfig([at('left', 0), at('right', 12_000)]);
    const transform = cfg?.options.style.transform ?? '';
    const [, x, zoom] = transform.match(/translate\((.+?)px.*scale\((.+)\)/) ?? [];
    expect(Number(x)).toBeGreaterThanOrEqual(0);
    expect(Number(x) + 12_200 * Number(zoom)).toBeLessThanOrEqual(cfg?.width ?? 0);
  });
});
