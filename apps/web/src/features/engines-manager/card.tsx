// The card of one part, worked out from the documents the server sent (UX_SPEC 7.1): one chip from the state table, the
// facts a person needs to decide (size, last self-test, what it needs, what needs it, its limits) and, when the part is
// broken, the decoded cause. Used by the list and by the detail page, so the two can never disagree.
import type { ComponentDoc, EngineDoc, StatusDoc, SystemDoc } from '../../shared/api';
import { copy } from '../../shared/messages';
import { Measure, fillNodes, type ComponentCardProps } from '../../shared/system';
import { limitsLine } from './limits';
import { cardState, causeOf, installProgress, reasonOf, selfTestLine, sizeFacts, titleOf, updateVersion, versionOf } from './model';

export function cardFor(c: ComponentDoc, engine: EngineDoc | null, titles: Record<string, string>, status: StatusDoc | undefined, machine?: SystemDoc['machine_changed']): Omit<ComponentCardProps, 'onAction' | 'busy' | 'disabledReasons'> {
  const state = cardState(c, engine);
  const facts = sizeFacts(c);
  const needs = (c.dependencies ?? []).filter((d) => d && typeof d === 'object' && d.applies).map((d) => titles[d.id] ?? d.id);
  const neededBy = (c.dependants ?? []).map((id) => titles[id] ?? id);
  const installed = state !== 'not_installed' && state !== 'not_available';
  const update = updateVersion(c);
  // The status document says which engines have a self-test at all (`has_selftest`, false for Vina-GPU). One that has none stays in `check_again` for ever; its card says so and offers
  // nothing to run (H8). A status that says nothing about it (an older server, or not read yet) leaves the card as it always was.
  const noSelfTest = Boolean(c.engine_id) && status?.engines?.find((e) => e.id === c.engine_id)?.has_selftest === false;
  return {
    id: c.id,
    title: titleOf(c),
    state,
    why: c.provided_by
      ? copy('engines.manage.provided_by', { title: titles[c.provided_by] ?? c.provided_by })
      : state === 'needs_rebuild' && machine?.text ? machine.text : (c.why ?? c.description),
    engine: c.engine_id ? { id: c.engine_id, verified: engine?.selftest?.status === 'ok' || engine?.verified } : null,
    version: versionOf(c, engine),
    sizeText: c.provided_by ? null : installed
      ? fillNodes(copy('engines.manage.sizes_installed'), { disk: <Measure kind="disk" text={facts.onDisk ?? facts.disk} basis={`component:${c.id}:size_on_disk`} evidence={c.sizes?.evidence} /> })
      : fillNodes(copy('ui.setup.choose.row_sizes'), {
          download: <Measure kind="download" text={facts.download} basis={`component:${c.id}:download_bytes`} evidence={c.sizes?.evidence} />,
          disk: <Measure kind="disk" text={facts.disk} basis={`component:${c.id}:disk_bytes`} evidence={c.sizes?.evidence} />,
        }),
    selfTestText: installed ? (noSelfTest ? copy('engines.state.no_selftest_line') : selfTestLine(engine)) : null,
    noSelfTest,
    needsText: needs.length > 0 ? copy('engines.manage.needs', { list: needs.join(', ') }) : copy('engines.manage.needs_nothing'),
    neededByText: neededBy.length > 0 ? copy('engines.manage.needed_by', { list: neededBy.join(', ') }) : copy('engines.manage.needed_by_nothing'),
    limitsText: engine ? limitsLine(engine) : null,
    cause: state === 'needs_repair' || state === 'installed_not_working' ? causeOf(c, engine, titles) : null,
    reason: state === 'not_available' ? reasonOf(c) : null,
    updateText: update ? copy('engines.manage.update_to', { version: update }) : null,
    progress: state === 'installing' ? installProgress(c, status) : null,
  };
}
