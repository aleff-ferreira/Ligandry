import { describe, expect, it } from 'vitest';
import { planFixtures as f } from './index';
import { answerChange } from './hooks';
import { applyMergePatch } from './patch';
import {
  FRAME_STEPS,
  SCREEN_ID,
  asSentence,
  firstIncompleteStep,
  groupNotices,
  headsUpsOf,
  needsYouCount,
  neighbour,
  openDecisions,
  problemsOf,
  readEffectiveParams,
  sentenceText,
  stepHref,
  stepStates,
  textOrCopy,
} from './model';

describe('the steps of the journey (UX_SPEC 4.0)', () => {
  it('has the overview, the five steps and Review, in order, each with its screen id', () => {
    expect(FRAME_STEPS).toEqual(['overview', 'target', 'pocket', 'molecules', 'engines', 'flexibility', 'review']);
    expect(SCREEN_ID.engines).toBe('NEW.ENGINES');
    expect(SCREEN_ID.flexibility).toBe('NEW.FLEX');
    expect(stepHref('review')).toBe('/screens/new/review');
  });

  it('knows the step before and after, and the ends', () => {
    expect(neighbour('pocket', 1)).toBe('molecules');
    expect(neighbour('pocket', -1)).toBe('target');
    expect(neighbour('review', 1)).toBeNull();
    expect(neighbour('overview', -1)).toBeNull();
  });
});

describe('stepper statuses (UX_SPEC 4.0): Not started, Ready, Needs you, Done, and locked only with a reason', () => {
  it('reads every step as Not started before there is a Plan', () => {
    const states = stepStates(null);
    expect(Object.values(states).map((s) => s.status)).toEqual(['not_started', 'not_started', 'not_started', 'not_started', 'not_started', 'not_started']);
  });

  it('maps the Plan readiness lines: ok is Done, note is Ready, missing is Not started, needs_you and blocked need you', () => {
    const plan = f.planDoc({
      readiness: {
        ...f.planDoc().readiness,
        target: { status: 'ok', text: 'tr.pdb' },
        pocket: { status: 'note', text: 'Large box' },
        molecules: { status: 'missing', text: 'No molecules' },
        engines: { status: 'needs_you', text: 'An alignment is needed' },
        flexibility: { status: 'ok', text: 'All free' },
      },
    });
    const s = stepStates(plan);
    expect([s.target.status, s.pocket.status, s.molecules.status, s.engines.status, s.flexibility.status]).toEqual(['done', 'ready', 'not_started', 'needs_you', 'done']);
    expect(s.target.text).toBe('tr.pdb');
  });

  it('shows Needs you for a step that has an open Decision, whatever its readiness says', () => {
    const plan = f.planDoc({ decisions: [f.overLimitDecision()] });
    expect(stepStates(plan).flexibility.status).toBe('needs_you');
  });

  it('locks a step only when it is blocked and an earlier step is missing, and says why', () => {
    const plan = f.planDoc({
      readiness: {
        ...f.planDoc().readiness,
        molecules: { status: 'missing', text: 'No molecules yet' },
        flexibility: { status: 'blocked', text: 'Add molecules first' },
      },
    });
    const s = stepStates(plan).flexibility;
    expect(s.status).toBe('locked');
    expect(s.reason).toBe('Add molecules first');
  });

  it('reads Review as Ready when the server says it can start and as Needs you when something blocks it', () => {
    expect(stepStates(f.planDoc()).review.status).toBe('ready');
    expect(stepStates(f.planDoc({ can_start: false, decisions: [f.overLimitDecision()] })).review.status).toBe('needs_you');
  });

  it('walks Guide me to the first step that is not done', () => {
    expect(firstIncompleteStep(null)).toBe('target');
    expect(firstIncompleteStep(f.planDoc())).toBe('review');
    const plan = f.planDoc({ readiness: { ...f.planDoc().readiness, molecules: { status: 'missing', text: '' } } });
    expect(firstIncompleteStep(plan)).toBe('molecules');
  });
});

describe('what needs the person', () => {
  const answered = f.overLimitDecision({ id: 'dec-answered', answered_by: { option: 'skip_ad', at: '2026-10-13T12:00:00.000Z', policy: null, reason: null } });

  it('counts an open Decision, never an answered one and never one a Policy answered', () => {
    const plan = f.planDoc({ decisions: [f.overLimitDecision(), answered, f.msaDecision({ answered_by: { option: 'file', at: '2026-10-13T12:00:00.000Z', policy: 'pol-1', reason: null } })] });
    expect(openDecisions(plan).map((d) => d.id)).toEqual(['dec-over-limit']);
  });

  it('adds blockers to the count, and falls back to the draft when there is no Plan', () => {
    const blocker = f.notice('ADG-LS-HEUR', 'blocker', 'Refinement-only local search is blocked');
    const plan = f.planDoc({ decisions: [f.overLimitDecision()], blockers: [blocker] });
    expect(needsYouCount(plan, null)).toBe(2);
    expect(needsYouCount(null, { needs_you: 4 })).toBe(4);
    expect(needsYouCount(null, null)).toBe(0);
  });

  it('lists a blocker once even when it is in both lists, and keeps failures with the problems', () => {
    const blocker = f.notice('X', 'blocker', 'A blocker', { id: 'same' });
    const plan = f.planDoc({ blockers: [blocker], notices: [blocker, f.notice('Y', 'failure', 'Failed'), f.notice('Z', 'heads_up', 'Only a heads-up')] });
    expect(problemsOf(plan).map((n) => n.code)).toEqual(['X', 'Y']);
    expect(headsUpsOf(plan).map((n) => n.code)).toEqual(['Z']);
  });

  it('groups heads-ups by cause, in order of first appearance (UX_SPEC 4.6)', () => {
    const groups = groupNotices([
      f.notice('X-HIGH-TORSIONS', 'heads_up', '41 molecules have 16+ free bonds', { id: 'a', group: 'torsions' }),
      f.notice('GN-MACRO-FIXED', 'heads_up', 'GNINA will treat 2 large rings as rigid', { id: 'b' }),
      f.notice('X-HIGH-TORSIONS', 'heads_up', '3 more molecules have 16+ free bonds', { id: 'c', group: 'torsions' }),
    ]);
    expect(groups.map((g) => [g.key, g.notices.length])).toEqual([['torsions', 2], ['GN-MACRO-FIXED', 1]]);
  });
});

describe('text', () => {
  it('joins the tokens of a Sentence into the plain text the Record shows too', () => {
    const plan = f.planDoc();
    expect(sentenceText(plan.sentence)).toBe(plan.sentence_plain);
    expect(sentenceText(undefined)).toBe('');
  });

  it('reads a catalogue id through the catalogue and leaves a sentence as it is', () => {
    expect(textOrCopy('engines.adg.card.protein')).toBe('The protein is held rigid.');
    expect(textOrCopy('Tries many positions.')).toBe('Tries many positions.');
    expect(textOrCopy(null)).toBe('');
    expect(textOrCopy('engines.adg.card.score', { per_bond: '0.2983' })).toContain('0.2983 kcal/mol per free bond');
  });

  it('ends a sentence with a full stop once', () => {
    expect(asSentence('This draft changed')).toBe('This draft changed.');
    expect(asSentence('Already ends.')).toBe('Already ends.');
  });
});

describe('effective parameters (UX_SPEC L4: where every value came from)', () => {
  it('reads the contract shape with its provenance, level and unit', () => {
    const entries = readEffectiveParams(f.planEngine('autodock-gpu'));
    const nrun = entries.find((e) => e.key === 'nrun');
    expect(nrun).toMatchObject({ value: 50, provenance: 'preset', label: 'Search repetitions (runs)', unit: 'runs', level: 'basic' });
    expect(entries.find((e) => e.key === 'seed')?.level).toBe('managed');
  });

  it('reads a bare value too, claiming nothing about where it came from', () => {
    const engine = { effective_params: { nrun: 20, heuristics: true } as never };
    expect(readEffectiveParams(engine)).toEqual([
      { key: 'nrun', value: 20, label: 'nrun', unit: null, level: null, provenance: null },
      { key: 'heuristics', value: true, label: 'heuristics', unit: null, level: null, provenance: null },
    ]);
  });
});

describe('answering a Decision (UX_SPEC 2.8)', () => {
  const draft = f.draftDoc();
  const when = '2026-10-13T12:05:00.000Z';

  it('records the option, the time and no reason, under the Decision id', () => {
    expect(answerChange(draft, { id: 'dec-over-limit' }, { id: 'skip_ad' }, when)).toEqual({ decisions: { 'dec-over-limit': { option: 'skip_ad', reason: null, at: when } } });
  });

  it('carries the change the option names, as a merge patch of the parts it touches', () => {
    const change = answerChange(draft, { id: 'dec-hetero' }, { id: 'keep', patch: [{ op: 'replace', path: '/pocket/spacing', value: 0.5 }] }, when);
    expect(change).toMatchObject({ pocket: { spacing: 0.5 }, decisions: { 'dec-hetero': { option: 'keep' } } });
  });

  // N041: a recorded answer closes a Decision, so the edit that records it has to carry the choice too. The plan's own hetero_group Decision (rooted at the draft, the receptor
  // having no Decisions of its own) names `add /target/hetero/<group>`: the answer and the choice are one edit, and a draft that already holds other choices keeps them.
  it('records a hetero_group answer and applies its choice in one edit, keeping the choices already made', () => {
    const held = f.draftDoc({ target: { receptor_id: 'r1', hetero: { FAD: 'keep' } } as never });
    const keep = { id: 'keep', patch: [{ op: 'add' as const, path: '/target/hetero/ZN', value: 'keep' }] };
    const remove = { id: 'remove', patch: [{ op: 'add' as const, path: '/target/hetero/ZN', value: 'remove' }] };
    for (const option of [keep, remove]) {
      const change = answerChange(held, { id: 'hetero_group:ZN' }, option, when);
      expect(change).toEqual({ target: { hetero: { ZN: option.id } }, decisions: { 'hetero_group:ZN': { option: option.id, reason: null, at: when } } });
      const after = applyMergePatch(held, change);
      expect((after.target as unknown as { hetero: object }).hetero).toEqual({ FAD: 'keep', ZN: option.id });
      expect((after.decisions as Record<string, { option: string }>)['hetero_group:ZN']?.option).toBe(option.id);
    }
  });

  it('applies the choice that takes a key out as well as records it (an option written as a remove used to record the answer and leave the key)', () => {
    const held = f.draftDoc({ target: { receptor_id: 'r1', hetero: { ZN: 'keep' } } as never });
    const change = answerChange(held, { id: 'hetero_group:ZN' }, { id: 'undecided', patch: [{ op: 'remove', path: '/target/hetero/ZN' }] }, when);
    const after = applyMergePatch(held, change);
    expect((after.target as unknown as { hetero: object }).hetero).toEqual({});
    expect(change).toMatchObject({ target: { hetero: { ZN: null } }, decisions: { 'hetero_group:ZN': { option: 'undecided' } } });
  });
});
