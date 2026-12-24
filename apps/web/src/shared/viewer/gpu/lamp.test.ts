// One lamp lights the 3D stage and the interface around it: the shadows of the stylesheet fall the way the renderer's key light says.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEY } from './light';

const css = readFileSync(resolve(__dirname, '../../../styles/optics.css'), 'utf8');
const value = (name: string): number => Number(new RegExp(`--${name}: ([\\d.]+);`).exec(css)?.[1]);

describe('the lamp of the interface', () => {
  it('stands where the key light of the 3D stage stands', () => {
    // A thing one unit above a surface that faces the reader throws its shadow KEY.xy / KEY.z away from the lamp.
    expect(value('lamp-x')).toBeCloseTo(-KEY[0] / KEY[2], 3);
    expect(value('lamp-y')).toBeCloseTo(KEY[1] / KEY[2], 3);
  });
});
