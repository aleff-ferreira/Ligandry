// The structure reader: PDB, PDBQT and SDF text to typed arrays with the right elements, residues and bonds.
import { describe, expect, it } from 'vitest';
import { atomicNumber, elementFromAutoDockType, elementFromPdb } from './elements';
import { isPolymerResidue, parseStructure } from './structure';

import { demoLigandSdf, pdbAtom } from './fixtures';

const pdb = (serial: number, name: string, res: string, chain: string, seq: number, x: number, y: number, z: number, element: string, record: 'ATOM  ' | 'HETATM' = 'ATOM  ', alt = ' '): string => {
  const line = pdbAtom(serial, name.trim(), res, chain, seq, [x, y, z], element, record);
  return `${line.slice(0, 16)}${alt}${line.slice(17)}`;
};

describe('elements', () => {
  it('knows symbols in any case and the AutoDock atom types', () => {
    expect(atomicNumber('Zn')).toBe(30);
    expect(atomicNumber('ZN')).toBe(30);
    expect(atomicNumber('xx')).toBe(0);
    expect(elementFromAutoDockType('OA')).toBe(8);
    expect(elementFromAutoDockType('HD')).toBe(1);
    expect(elementFromAutoDockType('A')).toBe(6);
    expect(elementFromAutoDockType('Cl')).toBe(17);
  });

  it('reads the element from the name when the element column is missing', () => {
    expect(elementFromPdb('CA', ' C', '', false)).toBe(6); // a C-alpha is a carbon
    expect(elementFromPdb('CA', 'CA', '', true)).toBe(20); // a lone CA in a HETATM record is calcium
    expect(elementFromPdb('CA1', 'CA', '', true)).toBe(6); // a numbered one in a ligand is a carbon
    expect(elementFromPdb('HG1', 'HG', '', false)).toBe(1); // a serine hydrogen, not mercury
    expect(elementFromPdb('1HB', '1H', '', false)).toBe(1);
    expect(elementFromPdb('CL1', 'CL', '', true)).toBe(17);
    expect(elementFromPdb('ZN', 'ZN', '', true)).toBe(30);
    expect(elementFromPdb('OD1', 'OD', '', false)).toBe(8);
  });

  it('lets the element column win', () => {
    expect(elementFromPdb('CA', 'CA', 'C', true)).toBe(6);
  });
});

describe('parseStructure', () => {
  const lines = [
    pdb(1, ' N', 'ALA', 'A', 1, 10, 12, 14, 'N'),
    pdb(2, ' CA', 'ALA', 'A', 1, 11, 12, 14, 'C'),
    pdb(3, ' CA', 'GLY', 'A', 2, 14.8, 12.2, 14.1, 'C'),
    pdb(4, ' CA', 'GLY', 'A', 2, 99, 99, 99, 'C', 'ATOM  ', 'B'), // the second alternate position is dropped
    pdb(5, ' O', 'HOH', 'A', 300, 20, 20, 20, 'O', 'HETATM'),
    pdb(6, 'ZN', 'ZN', 'A', 400, 16, 16, 16, 'ZN', 'HETATM'),
    pdb(7, ' C1', 'LIG', 'B', 1, 0, 0, 0, 'C', 'HETATM'),
    pdb(8, ' C2', 'LIG', 'B', 1, 1.5, 0, 0, 'C', 'HETATM'),
    'CONECT    7    8',
    'ENDMDL',
    pdb(9, ' CA', 'ALA', 'A', 9, 50, 50, 50, 'C'),
  ].join('\n');
  const s = parseStructure(lines);

  it('keeps atoms with elements and counts waters separately', () => {
    expect(s.format).toBe('pdb');
    expect(s.count).toBe(6);
    expect(s.stats.waters).toBe(1);
    expect(Array.from(s.z)).toEqual([7, 6, 6, 30, 6, 6]);
    expect(s.names[1]).toBe('CA');
  });

  it('groups atoms into residues and flags hetero groups', () => {
    expect(s.residues.map((r) => [r.name, r.chain, r.hetero])).toEqual([
      ['ALA', 'A', false],
      ['GLY', 'A', false],
      ['ZN', 'A', true],
      ['LIG', 'B', true],
    ]);
    expect(s.stats.chains).toEqual(['A']);
    expect(Array.from(s.residueOf)).toEqual([0, 0, 1, 2, 3, 3]);
  });

  it('reads only the first model and the bonds a CONECT record states', () => {
    expect(s.count).toBe(6);
    expect(Array.from(s.statedBonds ?? [])).toEqual([4, 5]);
  });

  it('computes bounds', () => {
    expect(s.bounds?.min).toEqual([0, 0, 0]);
    expect(s.bounds?.max[0]).toBeCloseTo(16, 5);
    expect(s.bounds?.radius).toBeGreaterThan(8);
  });

  it('reads PDBQT atom types and charges', () => {
    const pdbqt = [
      'ATOM      1  N   UNL     1       0.338  -0.335  -1.015  1.00  0.00    -0.350 N ',
      'ATOM      2  C   UNL     1       1.460  -0.754  -1.692  1.00  0.00    +0.243 C ',
      'ATOM      3  O   UNL     1       1.537  -1.838  -2.266  1.00  0.00    -0.273 OA',
      'ATOM      4  H   UNL     1       0.419   0.428  -0.350  1.00  0.00    +0.163 HD',
    ].join('\n');
    expect(Array.from(parseStructure(pdbqt).z)).toEqual([7, 6, 8, 1]);
  });

  it('reads the first molecule of a V2000 SDF with its bonds', () => {
    const sdf = [
      'water',
      '',
      '',
      '  3  2  0  0  0  0  0  0  0  0999 V2000',
      '    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0',
      '    0.7570    0.5860    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0',
      '   -0.7570    0.5860    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0',
      '  1  2  1  0',
      '  1  3  1  0',
      'M  END',
      '$$$$',
    ].join('\n');
    const m = parseStructure(sdf);
    expect(m.format).toBe('sdf');
    expect(Array.from(m.z)).toEqual([8, 1, 1]);
    expect(Array.from(m.statedBonds ?? [])).toEqual([0, 1, 0, 2]);
    expect(Array.from(m.bondOrders ?? [])).toEqual([1, 1]);
    expect(m.stats.hydrogens).toBe(2);
  });

  it('keeps the bond orders of an SDF, with aromatic as 4 and query types as single', () => {
    const sdf = ['x', '', '', '  4  3  0  0  0  0  0  0  0  0999 V2000', ...['C', 'C', 'O', 'N'].map((e, i) => `    ${i}.0000    0.0000    0.0000 ${e}   0  0`), '  1  2  4  0', '  2  3  2  0', '  2  4  8  0', 'M  END'].join('\n');
    expect(Array.from(parseStructure(sdf).bondOrders ?? [])).toEqual([4, 2, 1]);
  });

  it('counts a CONECT partner listed twice or three times as a double or triple bond, from either end', () => {
    const text = [
      pdb(1, 'C1', 'LIG', 'L', 1, 0, 0, 0, 'C', 'HETATM'),
      pdb(2, 'N1', 'LIG', 'L', 1, 1.2, 0, 0, 'N', 'HETATM'),
      pdb(3, 'O1', 'LIG', 'L', 1, 0, 1.2, 0, 'O', 'HETATM'),
      'CONECT    1    2    2    2',
      'CONECT    3    1',
    ].join('\n');
    const s = parseStructure(text);
    const bonds = Array.from(s.statedBonds ?? []);
    const orders = Array.from(s.bondOrders ?? []);
    const byPair = new Map<string, number>();
    for (let i = 0; i < bonds.length; i += 2) byPair.set(`${bonds[i]}-${bonds[i + 1]}`, orders[i / 2]!);
    expect(byPair.get('0-1')).toBe(3);
    expect(byPair.get('0-2')).toBe(1);
  });

  it('reads the CONECT records that follow the last ENDMDL, where the PDB format puts them, and still only the first model\'s atoms (F224)', () => {
    const wrapped = [
      'MODEL        1',
      pdb(1, 'C1', 'LIG', 'A', 1, 0, 0, 0, 'C', 'HETATM'),
      pdb(2, 'O1', 'LIG', 'A', 1, 1.21, 0, 0, 'O', 'HETATM'),
      'ENDMDL',
      'MODEL        2',
      pdb(1, 'C1', 'LIG', 'A', 1, 0.1, 0, 0, 'C', 'HETATM'),
      pdb(2, 'O1', 'LIG', 'A', 1, 1.3, 0, 0, 'O', 'HETATM'),
      'ENDMDL',
      'CONECT    1    2    2',
      'CONECT    2    1    1',
      'END',
    ].join('\n');
    const s = parseStructure(wrapped);
    expect(s.count).toBe(2); // the second model's atoms are not read
    expect(s.xyz[3]).toBeCloseTo(1.21, 3);
    expect(Array.from(s.statedBonds ?? [])).toEqual([0, 1]);
    expect(Array.from(s.bondOrders ?? [])).toEqual([2]); // the double bond that was stated, not a single one
    // The same file without the wrapper says the same.
    const plain = parseStructure(wrapped.split('\n').filter((l) => !/^(MODEL|ENDMDL)/.test(l) && !l.includes('0.100') && !l.includes('1.300')).join('\n'));
    expect(Array.from(plain.statedBonds ?? [])).toEqual(Array.from(s.statedBonds ?? []));
    expect(Array.from(plain.bondOrders ?? [])).toEqual(Array.from(s.bondOrders ?? []));
  });

  it('ignores a CONECT record after the last ENDMDL that names an atom the first model does not have', () => {
    const text = [pdb(1, 'C1', 'LIG', 'A', 1, 0, 0, 0, 'C', 'HETATM'), pdb(2, 'O1', 'LIG', 'A', 1, 1.21, 0, 0, 'O', 'HETATM'), 'ENDMDL', 'CONECT    1   99', 'END'].join('\n');
    expect(parseStructure(text).statedBonds).toBeNull();
  });

  it('returns an empty structure for nothing, for text it cannot read, and for V3000', () => {
    expect(parseStructure(null).count).toBe(0);
    expect(parseStructure('').count).toBe(0);
    expect(parseStructure('hello\nworld\nthis is not a structure\n').count).toBe(0);
    expect(parseStructure('a\nb\nc\n  3  2  0  0  0  0            999 V3000\n').count).toBe(0);
  });

  // N050: a PDB followed by an SDF (a receptor and a pose joined into one text) was read as a PDB that has no ligand: the block was skipped without a word.
  it('N050: reads an SDF block that follows PDB records as one more group, the ligand, instead of skipping it', () => {
    const receptor = [pdb(1, 'N', 'ALA', 'A', 1, 0, 0, 0, 'N'), pdb(2, 'CA', 'ALA', 'A', 1, 1.46, 0, 0, 'C'), pdb(3, 'C', 'ALA', 'A', 1, 2, 1.4, 0, 'C'), 'END'].join('\n');
    const alone = parseStructure(demoLigandSdf());
    const joined = parseStructure(`${receptor}\n${demoLigandSdf()}`);
    expect(joined.format).toBe('pdb');
    expect(joined.count).toBe(3 + alone.count);
    expect(joined.stats.atoms).toBe(3 + alone.count);
    expect(joined.stats.hydrogens).toBe(alone.stats.hydrogens);
    expect(joined.stats.chains).toEqual(['A']);                          // the ligand is a hetero group, not a chain
    const ligand = joined.residues[joined.residues.length - 1]!;
    expect(ligand).toMatchObject({ name: 'LIG', hetero: true, start: 3, end: 3 + alone.count });
    expect(Array.from(joined.residueOf.slice(3))).toEqual(Array(alone.count).fill(joined.residues.length - 1));
    // the atoms are the SDF's (moved after the receptor's) and so are its stated bonds, renumbered
    expect(Array.from(joined.xyz.slice(9, 12))).toEqual(Array.from(alone.xyz.slice(0, 3)));
    expect(joined.statedBonds).not.toBeNull();
    expect(Array.from(joined.statedBonds!)).toEqual(Array.from(alone.statedBonds!, (index) => index + 3));
    expect(Array.from(joined.bondOrders!)).toEqual(Array.from(alone.bondOrders!));
    expect(joined.bounds!.max[0]).toBeGreaterThanOrEqual(alone.bounds!.max[0]);
    // a PDB alone, and an SDF alone, are as they were
    expect(parseStructure(receptor).count).toBe(3);
    expect(parseStructure(receptor).residues).toHaveLength(1);
    expect(alone.format).toBe('sdf');
  });

  it('tells polymer residues from ligands', () => {
    expect(isPolymerResidue('ALA')).toBe(true);
    expect(isPolymerResidue('MSE')).toBe(true);
    expect(isPolymerResidue('FAD')).toBe(false);
  });
});

describe('the B-factor column', () => {
  const withB = (line: string, b: string): string => `${line.slice(0, 60)}${b.padStart(6)}${line.slice(66)}`;

  it('is read for each atom, and is zero where it is blank', () => {
    const lines = [withB(pdb(1, 'N', 'ALA', 'A', 1, 0, 0, 0, 'N'), '1.25'), withB(pdb(2, 'CA', 'ALA', 'A', 1, 1.4, 0, 0, 'C'), '6.35'), `${pdb(3, 'C', 'ALA', 'A', 1, 2.6, 0.7, 0, 'C').slice(0, 60)}      ${pdb(3, 'C', 'ALA', 'A', 1, 2.6, 0.7, 0, 'C').slice(66)}`];
    const s = parseStructure(lines.join('\n'));
    expect(s.count).toBe(3);
    expect(Array.from(s.bfactor)).toEqual([1.25, 6.35, 0].map((v) => Math.fround(v)));
  });

  it('has one value for every atom of a file, and an SDF has zeros', () => {
    const s = parseStructure(demoLigandSdf());
    expect(s.bfactor).toHaveLength(s.count);
    expect(Array.from(s.bfactor).every((v) => v === 0)).toBe(true);
  });
});
