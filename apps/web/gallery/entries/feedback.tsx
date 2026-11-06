// Feedback (UX_SPEC 8.13, owner W2): StatusPill (shape plus word for every state of 8.4), Banner, Progress
// (determinate, indeterminate with elapsed text, stacked), Skeleton, EmptyState (always one action), ErrorPanel
// (four parts plus the code and Copy details). Nothing is carried by colour alone (L12) and no cell is ever blank (L6).
import fixtures from '../fixtures.json';
import { AppError } from '../../src/shared/api';
import { copy } from '../../src/shared/messages';
import { Banner, Button, EmptyState, ErrorPanel, Progress, Skeleton, StatusPill, type StateKind } from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

const STATES: StateKind[] = [
  'ok',
  'done',
  'info',
  'heads_up',
  'decision',
  'blocker',
  'failure',
  'invalid',
  'running',
  'queued',
  'paused',
  'skipped',
  'not_available',
  'waiting',
  'stopped',
];

const overLimit = new AppError({
  code: 'ADG-REFUSED',
  status: 409,
  severity: 'failure',
  title: copy('plan.ADG-TORS-HARD.title', { engine: 'AutoDock-GPU' }),
  cause: copy('results.reason.over_limit', { n: fixtures.over_limit.free_bonds, limit: fixtures.over_limit.limit }),
  effect: copy('errors.DECISIONS_OPEN.effect'),
  todo: copy('plan.ADG-TORS-HARD.fix.skip'),
  raw: `Error: Ligand includes too many rotatable bonds (more than ${fixtures.over_limit.limit}).`,
  id: '7f3a',
});

export const feedback: GalleryEntry[] = [
  {
    id: 'StatusPill',
    group: 'Feedback',
    owner: 'W2',
    notes: 'Every state of 8.4: a filled or outlined shape plus its word, with the light-theme ink outline.',
    states: STATES.map((kind) => ({ name: kind, node: <StatusPill kind={kind} /> })),
  },
  {
    id: 'Banner',
    group: 'Feedback',
    owner: 'W2',
    notes: 'A blocking banner has no dismiss control (7.3); role="alert" is set once for blocking errors.',
    states: [
      { name: 'info', node: <Banner kind="info" title={copy('ui.notices.title')}>{copy('ui.notices.resolves')}</Banner> },
      { name: 'heads-up-with-action', node: <Banner kind="heads_up" title={copy('ui.home.rule.1.title')} actions={<Button size="sm">{copy('ui.home.rule.1.primary')}</Button>}>{copy('ui.home.rule.1.body', { component: 'GNINA', percent: '43%' })}</Banner> },
      { name: 'blocker', node: <Banner kind="blocker" live="alert" title={copy('errors.DECISIONS_OPEN.title', { count: 2 })}>{copy('errors.DECISIONS_OPEN.cause')}</Banner> },
      { name: 'dismissable', node: <Banner kind="info" title={copy('ui.state.reconnected')} onDismiss={() => undefined} /> },
    ],
  },
  {
    id: 'Progress',
    group: 'Feedback',
    owner: 'W2',
    notes: 'Determinate carries aria-valuenow; indeterminate carries aria-busy and elapsed text, which is also its reduced-motion twin (8.8).',
    states: [
      { name: 'determinate', node: <Progress label={copy('ui.home.bridge.install')} fraction={fixtures.install_fraction} /> },
      { name: 'determinate-with-estimate', node: <Progress label={copy('ui.home.bridge.install')} fraction={fixtures.install_fraction} detail={copy('ui.home.rule.3.body', { range: '28 to 41 min' })} estimate /> },
      { name: 'indeterminate-with-elapsed', node: <Progress label={copy('ui.install_pill.waiting_build')} fraction={null} elapsedSeconds={fixtures.elapsed_seconds} /> },
      { name: 'stacked', node: <Progress label={copy('ui.home.bridge.install')} fraction={0.6} segments={[{ fraction: 0.35, label: 'AutoDock-GPU' }, { fraction: 0.25, label: 'GNINA' }]} /> },
    ],
  },
  {
    id: 'Skeleton',
    group: 'Feedback',
    owner: 'W2',
    notes: 'Appears after 120 ms so a fast answer never flashes; static under reduced motion.',
    states: [
      { name: 'one-line', node: <Skeleton delayMs={0} /> },
      { name: 'paragraph', node: <Skeleton delayMs={0} lines={4} /> },
    ],
  },
  {
    id: 'EmptyState',
    group: 'Feedback',
    owner: 'W2',
    notes: 'One sentence, one of the three line illustrations and exactly one primary action (2.9).',
    states: [
      { name: 'no-target', node: <EmptyState illustration="no-target" sentence={copy('ui.targets.empty')} action={<Button variant="primary">{copy('ui.targets.add')}</Button>} /> },
      { name: 'no-molecules', node: <EmptyState illustration="no-molecules" sentence={copy('ui.molsets.empty')} action={<Button variant="primary">{copy('ui.molsets.add')}</Button>} /> },
      {
        name: 'no-results',
        node: (
          <EmptyState
            illustration="no-results"
            sentence={copy('ui.screens.empty')}
            action={<Button variant="primary">{copy('ui.screens.example')}</Button>}
            secondary={<Button>{copy('ui.screens.new')}</Button>}
          />
        ),
      },
    ],
  },
  {
    id: 'ErrorPanel',
    group: 'Feedback',
    owner: 'W2',
    notes: 'Four parts: what happened, why, what it affects, what to do; the engine-s own words are quoted, never rewritten (L7).',
    states: [
      { name: 'four-parts-with-quote', node: <ErrorPanel error={overLimit} actions={<Button size="sm" variant="primary">{copy('ui.action.try_again')}</Button>} /> },
      {
        name: 'alert',
        node: (
          <ErrorPanel
            alert
            error={new AppError({ code: 'E_INTERNAL', status: 500, title: copy('errors.E_INTERNAL.title'), cause: copy('errors.E_INTERNAL.cause', { id: '7f3a' }), effect: copy('errors.E_INTERNAL.effect'), todo: copy('errors.E_INTERNAL.todo'), id: '7f3a' })}
          />
        ),
      },
      {
        name: 'network',
        node: (
          <ErrorPanel
            error={new AppError({ code: 'NETWORK', status: 0, title: copy('errors.NETWORK.title'), cause: copy('errors.NETWORK.cause', { origin: 'http://127.0.0.1:8000' }), effect: copy('errors.NETWORK.effect'), todo: copy('errors.NETWORK.todo'), id: '0a1b' })}
          />
        ),
      },
    ],
  },
];
