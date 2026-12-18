import { describe, expect, it } from 'vitest';
import { crc32, zipOf, zipStore } from './zip';

const text = (s: string) => new TextEncoder().encode(s);

describe('crc32', () => {
  it('is the standard checksum', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe('zipStore', () => {
  const zip = zipStore([
    { name: 'models/model_01.pdb', data: text('ATOM 1\nEND\n') },
    { name: 'rmsf.tsv', data: text('label\trmsf_A\nA1\t0.5\n') },
  ]);
  const view = new DataView(zip.buffer);

  it('starts with a local header and ends with the end-of-directory record that counts both entries', () => {
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 8, true)).toBe(2);
    expect(view.getUint16(end + 10, true)).toBe(2);
  });

  it('stores each file as it is, with its checksum and its name', () => {
    const body = text('ATOM 1\nEND\n');
    expect(view.getUint32(14, true)).toBe(crc32(body));
    expect(view.getUint32(18, true)).toBe(body.length);
    const nameLength = view.getUint16(26, true);
    expect(new TextDecoder().decode(zip.subarray(30, 30 + nameLength))).toBe('models/model_01.pdb');
    expect(new TextDecoder().decode(zip.subarray(30 + nameLength, 30 + nameLength + body.length))).toBe('ATOM 1\nEND\n');
  });

  it('points the directory at the second entry', () => {
    const end = zip.length - 22;
    const directory = view.getUint32(end + 16, true);
    const second = directory + 46 + 'models/model_01.pdb'.length;
    expect(view.getUint32(second, true)).toBe(0x02014b50);
    const offset = view.getUint32(second + 42, true);
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
  });
});

describe('zipOf', () => {
  it('fetches the files in order and reports each as it is done', async () => {
    const seen: string[] = [];
    const progress: number[] = [];
    const blob = await zipOf(['a.txt', 'b.txt'], async (name) => {
      seen.push(name);
      return text(name);
    }, (n) => progress.push(n));
    expect(seen).toEqual(['a.txt', 'b.txt']);
    expect(progress).toEqual([1, 2]);
    expect(blob.type).toBe('application/zip');
    expect(blob.size).toBeGreaterThan(100);
  });
});
