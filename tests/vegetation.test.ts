import { describe, expect, it } from 'vitest';
import { modelFor, STAND_IN } from '../src/vegetation/vegetation';
import { SPECIES } from '../src/vegetation/species';

describe('vegetation model choice', () => {
  const built = new Set(['tree_fir', 'tree_pine', 'tree_fir_sapling', 'tree_pine_sapling', 'tree_pine_young', 'rock_a']);
  const has = (id: string) => built.has(id);
  it('draws a built species as itself', () => expect(modelFor('rock_a', has)).toBe('rock_a'));
  it('draws an unbuilt tree with its built stand-in', () => expect(modelFor('tree_larch', has)).toBe('tree_fir'));
  it('skips a species with no model and no stand-in', () => expect(modelFor('fern', has)).toBeNull());
  it('stand-ins name real species ids', () => {
    const ids = new Set(SPECIES.map((s) => s.id));
    for (const [k, v] of Object.entries(STAND_IN)) { expect(ids.has(k)).toBe(true); expect(ids.has(v)).toBe(true); }
  });
});

describe('tree LOD bands', async () => {
  const { treeEnds } = await import('../src/vegetation/vegetation');
  it('follow the preset mesh distance and stay ordered', () => {
    expect(treeEnds(160, 3).map(Math.round)).toEqual([40, 96, 960]);
    expect(treeEnds(220, 3)[2]).toBeCloseTo(1320);
    expect(treeEnds(110, 2).length).toBe(2);
  });
});
