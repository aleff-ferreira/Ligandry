// The saved poses as the molecule page reads them (F170, F174, F176, F216), from the JSON the real server sent: an AutoDock-GPU search of 100 runs
// (the fixture keeps the first twelve and the best), a GNINA search of nine poses, and the Boltz-2 and DynamicBind induced-fit poses.
import { describe, expect, it } from 'vitest';
import adgPoses from './fixtures/real/adg.poses.json';
import boltzPoses from './fixtures/real/boltz2.poses.json';
import dynamicbindPoses from './fixtures/real/dynamicbind.poses.json';
import gninaPoses from './fixtures/real/gnina.poses.json';
import { poseLandscape } from './poseLandscape';
import { complexUrlOf, hasNaTz, normalizePoses, primaryPoseScore, type EnginePoses, type NormalizedPose } from './poseList';

const url = (poseId: string) => `/api/runs/r/poses/${poseId}`;
const listOf = (doc: unknown): NormalizedPose[] => normalizePoses((doc as { engines: Record<string, EnginePoses> }).engines, url);

describe('F170: the table order is not the engine\'s pose number', () => {
  const adg = listOf(adgPoses);

  it('lists AutoDock-GPU best first, then by energy, and keeps the LGA run of every pose', () => {
    expect(adg[0]).toMatchObject({ rank: 1, engineIndex: 92 });          // the best pose is run 92
    expect(adg.slice(0, 5).map((p) => [p.rank, p.engineIndex])).toEqual([[1, 92], [2, 4], [3, 5], [4, 7], [5, 8]]);
    // so a table position is not a run number, and sending it as one would rescore a different pose
    expect(adg.filter((p) => p.rank === p.engineIndex).length).toBeLessThan(adg.length);
  });

  it('every pose keeps the address the server gave it, and the run number is never replaced by the table position', () => {
    const second = adg.find((p) => p.rank === 2);
    expect(second?.engineIndex).toBe(4);
    expect(second?.pose_id.endsWith('-4')).toBe(true);
  });

  it('GNINA and the predictors are listed in the engine\'s own order, so the rank is the engine\'s number', () => {
    for (const doc of [gninaPoses, boltzPoses, dynamicbindPoses]) {
      for (const pose of listOf(doc)) expect(pose.rank).toBe(pose.engineIndex);
    }
  });

  it('takes the pose\'s own score, not the first number of its scores', () => {
    const scores = { term_intermolecular: { state: 'value' as const, value: -7.5, basis: 'dlg' }, energy: { state: 'value' as const, value: -6.3, basis: 'dlg' } };
    expect(primaryPoseScore('autodock-gpu', 'p', scores).value).toBe(-6.3);
    expect(primaryPoseScore('gnina', 'p', undefined)).toMatchObject({ state: 'missing' });
  });
});

describe('F174: which pose GNINA shows, and what its poses are', () => {
  it('carries the sentence that says the page opens on the best Vina pose, and which pose is GNINA\'s favourite', () => {
    const group = (gninaPoses as unknown as { engines: { gnina: EnginePoses } }).engines.gnina;
    expect(group.pose_choice?.id).toBe('GN-RANK');
    expect(group.pose_choice?.text).toContain('the pose with the best Vina score');
    const poses = listOf(gninaPoses);
    expect(poses.filter((p) => p.is_best)).toHaveLength(1);
    expect(poses.filter((p) => p.is_engine_top)).toHaveLength(1);
    expect(poses).toHaveLength(9);
  });
});

describe('F172: the readings the pose list carries', () => {
  it('keeps the box verdict of every pose', () => {
    expect(listOf(adgPoses).every((p) => p.in_box === true)).toBe(true);
    expect(listOf(boltzPoses).every((p) => p.in_box === null)).toBe(true);       // Boltz-2 has no box
  });

  it('keeps a pose\'s NA-TZ reading, and gives the table a column only when some pose has one', () => {
    expect(hasNaTz(listOf(adgPoses))).toBe(false);                             // this search had no NA atom to read
    const doc = JSON.parse(JSON.stringify(adgPoses)) as { engines: { 'autodock-gpu': { poses: Array<Record<string, unknown>> } } };
    doc.engines['autodock-gpu'].poses[0]!.na_tz = { min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true };
    const poses = listOf(doc);
    expect(hasNaTz(poses)).toBe(true);
    expect(poses.find((p) => p.na_tz)?.na_tz).toEqual({ min_distance_A: 0.62, atom: 7, n_na: 3, captured: true, near: true });
  });
});

describe('F176: the distance that counts rivals', () => {
  const search = listOf(adgPoses);

  it('carries both distances: the server says the plain one is in file order with no symmetry correction', () => {
    expect(search.every((p) => typeof p.rmsd_symmetry_to_best?.value === 'number')).toBe(true);
    expect((adgPoses as unknown as { engines: { 'autodock-gpu': { note: string } } }).engines['autodock-gpu'].note).toContain('no symmetry correction');
  });

  it('a flipped symmetric group is a rival by the plain distance and not by the symmetric one', () => {
    // twelve poses within a kcal/mol of rank 1; the plain distance puts them 3 A away, the symmetry-corrected one 0.2 A
    const poses = Array.from({ length: 12 }, (_, i) => ({ energy: -6.4 + i * 0.01, rmsdToBest: i === 0 ? 0 : 3 }));
    const symmetric = poses.map((p, i) => ({ ...p, rmsdToBest: i === 0 ? 0 : 0.2 }));
    expect(poseLandscape(poses, 'file_order')).toMatchObject({ rivals: 11, tone: 'crowded', rmsdBasis: 'file_order' });
    expect(poseLandscape(symmetric, 'symmetry')).toMatchObject({ rivals: 0, tone: 'decisive', rmsdBasis: 'symmetry' });
  });
});

describe('F216: an induced-fit pose is drawn from its complex, never from a protein and an SDF in one text', () => {
  it('Boltz-2 and DynamicBind poses carry the address of the protein and of the complex', () => {
    for (const doc of [boltzPoses, dynamicbindPoses]) {
      for (const pose of listOf(doc)) {
        expect(pose.protein_url).toContain('part=protein');
        expect(pose.complex_url).toContain('format=pdb&part=complex');
        expect(complexUrlOf(pose)).toBe(pose.complex_url);
      }
    }
  });

  it('derives the complex from the protein part when the server names only that', () => {
    expect(complexUrlOf({ protein_url: '/api/runs/r/poses/p-1?format=pdb&part=protein', complex_url: null, url: '/api/runs/r/poses/p-1' })).toBe('/api/runs/r/poses/p-1?format=pdb&part=complex');
  });

  it('a pose with no predicted protein has no complex', () => {
    const [pose] = listOf(gninaPoses);
    expect(pose && complexUrlOf(pose)).toBeNull();
    expect(complexUrlOf({ protein_url: '/somewhere/else.pdb', complex_url: null, url: 'x' })).toBeNull();
  });
});
