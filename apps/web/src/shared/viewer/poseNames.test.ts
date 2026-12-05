// What a pose is called in a sentence: its label, told apart from another pose of the same label, and never its opaque id (F217).
import { describe, expect, it } from 'vitest';
import { poseNames } from './poseNames';

const engineName = (engine: string): string => ({ 'autodock-gpu': 'AutoDock-GPU', gnina: 'GNINA' })[engine] ?? engine;
const named = (poses: { id: string; label: string; engine?: string }[]): Record<string, string> => Object.fromEntries(poseNames(poses, engineName));

describe('poseNames', () => {
  it('keeps the label of a pose that no other pose shares', () => {
    expect(named([{ id: '4f2a9c01d3e7b8a2-1', label: 'rank 1', engine: 'gnina' }, { id: '9be01d44a7c3f5e0-2', label: 'rank 2', engine: 'gnina' }])).toEqual({
      '4f2a9c01d3e7b8a2-1': 'rank 1',
      '9be01d44a7c3f5e0-2': 'rank 2',
    });
  });

  it('adds the engine to poses that share a label, so neither is called by the other\'s name', () => {
    expect(named([{ id: 'a', label: 'rank 1', engine: 'autodock-gpu' }, { id: 'b', label: 'rank 1', engine: 'gnina' }, { id: 'c', label: 'rank 2', engine: 'gnina' }])).toEqual({
      a: 'rank 1 (AutoDock-GPU)',
      b: 'rank 1 (GNINA)',
      c: 'rank 2',
    });
  });

  it('adds an engine only where there is one: the pose with none keeps the bare label, which is then its own', () => {
    expect(named([{ id: 'a', label: 'rank 1', engine: 'gnina' }, { id: 'b', label: 'rank 1' }])).toEqual({ a: 'rank 1 (GNINA)', b: 'rank 1' });
  });

  it('numbers poses that still share a name once the engine has been added, in the order given', () => {
    expect(named([{ id: 'a', label: 'ref' }, { id: 'b', label: 'ref' }, { id: 'c', label: 'ref' }])).toEqual({ a: 'ref (1)', b: 'ref (2)', c: 'ref (3)' });
    expect(named([{ id: 'a', label: 'rank 1', engine: 'gnina' }, { id: 'b', label: 'rank 1', engine: 'gnina' }, { id: 'c', label: 'rank 1', engine: 'autodock-gpu' }])).toEqual({
      a: 'rank 1 (GNINA) (1)',
      b: 'rank 1 (GNINA) (2)',
      c: 'rank 1 (AutoDock-GPU)',
    });
  });

  it('says an engine it does not know by the name it was given', () => {
    expect(named([{ id: 'a', label: 'rank 1', engine: 'future-engine' }, { id: 'b', label: 'rank 1', engine: 'gnina' }])).toEqual({ a: 'rank 1 (future-engine)', b: 'rank 1 (GNINA)' });
  });

  it('falls back to the id for a pose with no label, rather than leave a hole in the sentence', () => {
    expect(named([{ id: 'only-key', label: '  ' }])).toEqual({ 'only-key': 'only-key' });
  });
});
