import { describe, expect, it } from 'vitest';
import { computeApplicabilityMatrix, type TreatmentSpec } from './applicability';

describe('computeApplicabilityMatrix', () => {
  const treatments: TreatmentSpec[] = [
    { id: 'dry', label: 'Dry', waters: 'remove', selected_waters: [] },
    { id: 'hydrated', label: 'Hydrated', waters: 'keep', selected_waters: [] },
    { id: 'bridge', label: 'Bridge HOH', waters: 'selected', selected_waters: ['A:301'] },
  ];

  it('keeps distinct water treatments active for rigid docking engines and collapses duplicates for boltz2 and dynamicbind', () => {
    const cells = computeApplicabilityMatrix(treatments, ['autodock-gpu', 'gnina', 'boltz2', 'dynamicbind']);
    expect(cells).toHaveLength(12);

    const adg = cells.filter((c) => c.engineId === 'autodock-gpu');
    expect(adg.every((c) => c.active && c.deduplicatedTo === null && c.sensitivityMode === 'water_sensitive')).toBe(true);

    const gnina = cells.filter((c) => c.engineId === 'gnina');
    expect(gnina.every((c) => c.active && c.deduplicatedTo === null)).toBe(true);

    const boltz = cells.filter((c) => c.engineId === 'boltz2');
    expect(boltz.map((c) => c.active)).toEqual([true, false, false]);
    expect(boltz[0]?.sensitivityMode).toBe('sequence_only');
    expect(boltz[1]?.deduplicatedTo).toBe('dry__boltz2');
    expect(boltz[2]?.deduplicatedTo).toBe('dry__boltz2');

    const dyn = cells.filter((c) => c.engineId === 'dynamicbind');
    expect(dyn.map((c) => c.active)).toEqual([true, false, false]);
    expect(dyn[0]?.sensitivityMode).toBe('protein_only');
    expect(dyn[1]?.deduplicatedTo).toBe('dry__dynamicbind');
  });

  it('collapses duplicate water treatments for cellgemma, which never reads the protein, as the server does', () => {
    const cells = computeApplicabilityMatrix(treatments, ['autodock-gpu', 'cellgemma']);
    const cell = cells.filter((c) => c.engineId === 'cellgemma');
    expect(cell.map((c) => c.active)).toEqual([true, false, false]);
    expect(cell[0]?.sensitivityMode).toBe('not_used');
    expect(cell[1]?.deduplicatedTo).toBe('dry__cellgemma');
    expect(cell[1]?.rationale).toContain('never reads the protein');
    expect(cells.filter((c) => c.engineId === 'autodock-gpu').every((c) => c.active)).toBe(true);
  });
});
