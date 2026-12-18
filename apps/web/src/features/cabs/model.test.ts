// What the CABS-flex pages decide: how a peptide is read as it is typed, what the form asks the server, where a running study stands, and what a finished one offers the charts.
import { describe, expect, it } from 'vitest';
import type { CabsResult, CabsStudy, JobEstimateDoc } from '../../shared/api';
import {
  EMPTY_FORM, bandsOf, chainsOnly, clusterRows, commandLine, headlineWords, hotspotRows, isKind, kindFlag, mobileStretches, missingInput, profilePoints, rampRange, readDisulfides, readSecondary, readSequence,
  stageRows, statusView, studyBody, type CabsForm,
} from './model';

const form = (over: Partial<CabsForm>): CabsForm => ({ ...EMPTY_FORM, ...over });

describe('readSequence', () => {
  it('drops a FASTA header, spaces, line breaks and case', () => {
    expect(readSequence('>peptide 1\nhkl vq\n lth\n').sequence).toBe('HKLVQLTH');
  });

  it('reports every character that is not one of the 20 amino acids, with its position, and removes none of them', () => {
    const read = readSequence('HKXLV1');
    expect(read.sequence).toBe('HKXLV1');
    expect(read.invalid).toEqual([{ position: 3, char: 'X' }, { position: 6, char: '1' }]);
    expect(readSequence('').invalid).toEqual([]);
  });
});

describe('readSecondary and readDisulfides', () => {
  it('accepts nothing, or one of C H E T for each residue', () => {
    expect(readSecondary('', 5)).toEqual({ value: '', problem: null });
    expect(readSecondary('chhhc', 5)).toEqual({ value: 'CHHHC', problem: null });
    expect(readSecondary('CHH', 5).problem).toBe('length');
    expect(readSecondary('CHXHC', 5).problem).toBe('letters');
  });

  it('reads pairs of cysteine numbers, an empty text as no pairs and anything else as a mistake', () => {
    expect(readDisulfides('3-12, 5-9')).toEqual([[3, 12], [5, 9]]);
    expect(readDisulfides('')).toEqual([]);
    expect(readDisulfides('3 to 12')).toBeNull();
    expect(readDisulfides('3-12,')).toBeNull();
  });
});

describe('missingInput and studyBody', () => {
  it('asks for what each kind needs, and for a peptide that can be read', () => {
    expect(missingInput(form({ kind: 'flex' }))).toBe('target');
    expect(missingInput(form({ kind: 'flex', targetId: 't1' }))).toBeNull();
    expect(missingInput(form({ kind: 'peptide' }))).toBe('sequence');
    expect(missingInput(form({ kind: 'peptide', sequence: 'HKXLV' }))).toBe('peptide_problem');
    expect(missingInput(form({ kind: 'peptide', sequence: 'HKLVQ', secondary: 'CH' }))).toBe('peptide_problem');
    expect(missingInput(form({ kind: 'dock', targetId: 't1' }))).toBe('sequence');
    expect(missingInput(form({ kind: 'dock', targetId: 't1', sequence: 'HKLVQ' }))).toBeNull();
  });

  it('writes a flexibility request with the target and its chains, and only what was changed from the preset', () => {
    const body = studyBody(form({ kind: 'flex', targetId: 't1', chains: ['A'], preset: 'quick', replicas: 2, temperatureFrom: 1, temperatureTo: 2, seed: 7, models: 5 }));
    expect(body).toMatchObject({ kind: 'flex', target_id: 't1', chains: ['A'], preset: 'quick', models: 5, seed: 7, minimize: true, keep_raw: false });
    expect(body.sampling).toEqual({ replicas: 2, temperature: [1, 2] });
    expect(body.peptide).toBeUndefined();
    expect(studyBody(form({ kind: 'flex', targetId: 't1' })).sampling).toBeUndefined();
    expect(studyBody(form({ kind: 'flex', targetId: 't1' })).models).toBe(10);
  });

  it('writes a peptide request with no target, and a docking request with both, the site and the mode', () => {
    const peptide = studyBody(form({ kind: 'peptide', sequence: ' hklvq ', secondary: 'CHHHC' }));
    expect(peptide.target_id).toBeUndefined();
    expect(peptide.peptide).toEqual({ sequence: 'HKLVQ', cyclic: false, disulfides: [], secondary_structure: 'CHHHC' });
    expect(peptide.mode).toBeUndefined();
    const dock = studyBody(form({ kind: 'dock', targetId: 't1', sequence: 'HKLVQ', mode: 'plddt' }), ['44:A', '8:A']);
    expect(dock).toMatchObject({ kind: 'dock', target_id: 't1', mode: 'plddt', site: { residues: ['44:A', '8:A'], weight: 0.5 } });
  });
});

describe('stageRows', () => {
  const estimate = { stages: [['setup', 2], ['build', 3], ['sampling', 35], ['cluster', 5], ['reconstruct', 80], ['analyse', 5]].map(([id, seconds]) => ({ id, label: id, seconds, resource: 'cpu' })) } as unknown as JobEstimateDoc;

  it('marks the stages before the current one done, the current one in progress with its own share, and the rest waiting', () => {
    const rows = stageRows(estimate, 'sampling', (2 + 3 + 17.5) / 130);
    expect(rows.map((r) => r.state)).toEqual(['done', 'done', 'running', 'pending', 'pending', 'pending']);
    expect(rows[2]!.fraction).toBeCloseTo(0.5, 2);
  });

  it('has every stage done when the study is, and every stage waiting when it has not begun', () => {
    expect(stageRows(estimate, null, 1, true).every((r) => r.state === 'done' && r.fraction === 1)).toBe(true);
    expect(stageRows(estimate, null, 0).every((r) => r.state === 'pending')).toBe(true);
  });

  it('shares the time evenly when the study came without an estimate', () => {
    const rows = stageRows(null, 'cluster', 0.7);
    expect(rows).toHaveLength(6);
    expect(rows[3]!.state).toBe('running');
  });
});

describe('words and flags', () => {
  it('has a shape and a word for every status, and shows an unknown one as written', () => {
    expect(statusView('running')).toMatchObject({ kind: 'running', word: 'Running', live: true });
    expect(statusView('queued').live).toBe(true);
    expect(statusView('failed').kind).toBe('failure');
    expect(statusView('cancelled')).toMatchObject({ kind: 'stopped', live: false });
    expect(statusView('strange')).toEqual({ kind: 'info', word: 'strange', live: false });
  });

  it('knows the three kinds and the flag of each', () => {
    expect(['flex', 'peptide', 'dock', 'screen'].map(isKind)).toEqual([true, true, true, false]);
    expect(['flex', 'peptide', 'dock'].map((k) => kindFlag(k as never))).toEqual(['cabs_flex', 'cabs_peptide', 'cabs_dock']);
  });
});

const result = (): CabsResult =>
  ({
    schema: 1,
    kind: 'flex',
    versions: {},
    input: { sha256: null, residues: 10, chains: ['A'] },
    settings: {},
    command: ['-i', '/some/where/input.pdb', '-w', '/some/where/work', '--log', '-z', '7'],
    timings_s: {},
    total_s: 10,
    residues: Array.from({ length: 10 }, (_, i) => ({ chain: 'A', number: i + 1, icode: '', name: 'ALA', label: `A${i + 1}`, rmsf_A: [0.5, 0.5, 0.6, 0.5, 0.5, 0.5, 5.1, 6.2, 5.8, 0.6][i] as number })),
    rmsf: { min: 0.5, median: 0.55, mean: 2, max: 6.2 },
    models: [{ n: 1, file: 'models/model_01.pdb', cluster_size: 30, cluster_fraction: 0.6 }, { n: 2, file: 'models/model_02.pdb', cluster_size: 20, cluster_fraction: 0.4 }],
    contacts: null,
    docking: { peptide_chains: ['P'], receptor_chains: ['A'], per_model: [], hotspots: [{ label: 'A44', fraction: 0.8 }, { label: 'A8', fraction: 0.3 }] },
    files: [],
    notices: [],
  }) as unknown as CabsResult;

describe('what a finished study offers the charts', () => {
  it('finds the most mobile stretch (the top tenth of the residues), merged across a gap, with its peak, and turns it into a band', () => {
    const base = result();
    const twenty = { ...base, residues: Array.from({ length: 20 }, (_, i) => ({ chain: 'A', number: i + 1, icode: '', name: 'ALA', label: `A${i + 1}`, rmsf_A: i === 10 ? 5 : i === 12 ? 6 : 0.5 })) } as CabsResult;
    const stretches = mobileStretches(profilePoints(twenty));
    expect(stretches).toHaveLength(1);
    expect(stretches[0]).toMatchObject({ from: 10, to: 12, peak: 6 });
    expect(bandsOf(stretches, 'Most mobile')[0]).toEqual({ from: 10, to: 12, label: 'Most mobile: A11 to A13' });
    // With ten residues the top tenth is one residue.
    expect(mobileStretches(profilePoints(base))).toMatchObject([{ from: 7, to: 7, peak: 6.2 }]);
  });

  it('draws the ramp from nothing to the largest fluctuation rounded up to a half', () => {
    expect(rampRange(result())).toEqual({ min: 0, max: 6.5 });
  });

  it('lists the clusters and the hot spots as bars, and the models and the interface in the words of a list of studies', () => {
    expect(clusterRows(result()).map((r) => [r.id, r.value])).toEqual([['1', 30], ['2', 20]]);
    expect(hotspotRows(result()).map((r) => r.display)).toEqual(['80%', '30%']);
    expect(hotspotRows(result(), 1)).toHaveLength(1);
    const study = { kind: 'flex', status: 'done', headline: { models: 10, rmsf_median_A: 0.89, rmsf_max_A: 6.35 } } as CabsStudy;
    expect(headlineWords(study)).toEqual(['10 models', 'median 0.89 Å', 'up to 6.35 Å']);
    expect(headlineWords({ ...study, status: 'running' })).toEqual([]);
    expect(headlineWords({ kind: 'dock', status: 'done', headline: { models: 10, interface_residues: 9, hotspots: ['A44', 'A8'] } } as CabsStudy)).toEqual(['10 models', '9 interface residues', 'hot spots A44, A8']);
  });

  it('writes the command with the folders of the machine named for what they were, and keeps the peptide chain of a model apart', () => {
    expect(commandLine(result().command as string[])).toBe('CABSflex -i structure.pdb -w work --log -z 7');
    const text = ['ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C', 'ATOM      2  CA  HIS P   1       1.000   0.000   0.000  1.00  0.00           C', 'END'].join('\n');
    expect(chainsOnly(text, ['P'])).toBe('ATOM      2  CA  HIS P   1       1.000   0.000   0.000  1.00  0.00           C');
  });
});
