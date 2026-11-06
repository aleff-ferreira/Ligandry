// What a card of Engines and tools shows, worked out from the documents the server sent (UX_SPEC 7.1). Two vocabularies
// meet here: the component states of API_CONTRACT 4.7 and the engine states of 4.4; both read as the same chip. The page
// never decides whether a part works: it renders the state, the decoded cause and the dates the server gave it.
import type { ComponentDoc, EngineDoc, StatusDoc } from '../../shared/api';
import { formatBytes, formatDuration, formatDurationRange, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { installText, type ComponentCardProps, type ComponentState } from '../../shared/system';

const COMPONENT_STATES: readonly string[] = ['not_installed', 'installing', 'installed', 'needs_repair', 'needs_rebuild', 'not_available', 'update_available', 'installed_not_working', 'check_stale'];
const FROM_ENGINE: Record<string, ComponentState> = {
  ready: 'installed',
  check_again: 'check_stale',
  needs_repair: 'needs_repair',
  needs_rebuild: 'needs_rebuild',
  not_installed: 'not_installed',
  not_available: 'not_available',
  update_available: 'update_available',
  installing: 'installing',
};

/** The card state of a part, from its component document and, for an engine, its engine document. */
export function cardState(component: ComponentDoc, engine?: EngineDoc | null): ComponentState {
  const raw = component.state as string | undefined;
  if (raw && COMPONENT_STATES.includes(raw)) return raw as ComponentState;
  if (raw && FROM_ENGINE[raw]) return FROM_ENGINE[raw];
  const fromEngine = engine?.state ? FROM_ENGINE[engine.state] : undefined;
  if (fromEngine) return fromEngine;
  if (component.status === 'unavailable') return 'not_available';
  return component.installed ? 'installed' : 'not_installed';
}

export function versionOf(component: ComponentDoc, engine?: EngineDoc | null): string | null {
  const v = component.version as unknown;
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && 'installed' in v) return (v as { installed: string | null }).installed;
  return engine?.version ?? null;
}

export function updateVersion(component: ComponentDoc): string | null {
  const v = component.version as unknown;
  return v && typeof v === 'object' && 'update_available' in v ? ((v as { update_available: string | null }).update_available ?? null) : null;
}

export function titleOf(component: ComponentDoc): string {
  return component.title ?? component.name;
}

/** The decoded cause of a part that does not work, in the catalogue's words when the code is known. */
export function causeOf(component: ComponentDoc, engine?: EngineDoc | null, titles: Record<string, string> = {}): { code: string; text: string } | null {
  const health = engine?.health;
  const decoded = health?.decoded ?? component.health?.selftest?.decoded ?? null;
  const code = health?.code ?? component.health?.code ?? (decoded && 'code' in decoded ? decoded.code : null);
  if (!code) return null;
  const provider = decoded && 'provided_by' in decoded && decoded.provided_by ? (titles[decoded.provided_by] ?? decoded.provided_by) : null;
  const params = {
    engine: engine?.name ?? titleOf(component),
    ...(provider ? { component: provider } : {}),
    library: decoded?.library ?? '',
    need: decoded?.need ?? '',
    have: decoded?.have ?? '',
  };
  const text = installText(code, 'cause', params) ?? health?.message ?? component.health?.message ?? engine?.message ?? '';
  return text ? { code, text } : null;
}

export function selfTestLine(engine?: EngineDoc | null): string | null {
  const t = engine?.selftest ?? null;
  if (!t) return engine ? copy('engines.state.never_tested') : null;
  if (t.status === 'failed') return copy('engines.manage.selftest_failed', { when: t.at ? formatRelative(t.at) : '' }).trim();
  if (t.status === 'not_run') return copy('engines.state.never_tested');
  const when = t.at ? formatRelative(t.at) : '';
  return t.gpu
    ? copy('engines.manage.selftest_passed', { when, seconds: t.seconds === null ? '' : formatDuration(t.seconds), gpu: t.gpu })
    : copy('engines.manage.selftest_passed_plain', { when, seconds: t.seconds === null ? '' : formatDuration(t.seconds) });
}

export function sizeFacts(component: ComponentDoc): { download: string; disk: string; onDisk: string | null; time: string | null } {
  const s = component.sizes;
  return {
    download: s ? formatBytes(s.download_bytes) : formatBytes(component.size_mb * 1024 ** 2),
    disk: s ? formatBytes(s.disk_bytes) : copy('ui.setup.choose.size_unknown'),
    onDisk: component.size_on_disk_bytes ? formatBytes(component.size_on_disk_bytes) : null,
    time: component.time?.seconds ? formatDurationRange(component.time.seconds) : null,
  };
}

export function reasonOf(component: ComponentDoc): string | null {
  return component.requirements_status?.missing?.[0]?.what ?? component.rating?.notes?.[0] ?? component.reasons?.[0] ?? null;
}

export function installProgress(component: ComponentDoc, status: StatusDoc | undefined): ComponentCardProps['progress'] {
  const install = status?.install;
  if (!install || install.component !== component.id) return null;
  return { fraction: install.fraction, label: copy('ui.setup.install.bar_label') };
}

/** The group a part sits in on the Engines page (7.1): Core, engines, preparation tools, compute locations, extras. */
export type EnginesGroup = 'core' | 'engine' | 'prep' | 'compute' | 'extra';
export const ENGINES_GROUPS: readonly EnginesGroup[] = ['core', 'engine', 'prep', 'compute', 'extra'];
export function groupOf(component: ComponentDoc): EnginesGroup {
  switch (component.group) {
    case 'engine':
      return 'engine';
    case 'prep':
      return 'prep';
    case 'backend':
      return 'compute';
    case 'extra':
      return 'extra';
    default:
      return 'core';
  }
}
