// The defaults of the settings the Draft and the receptor choices carry, and of the settings record, as the server states them
// (`GET /api/defaults`, UX_SPEC 4.7 "Defaults at a glance"). The page holds none of its own (L2): while the document is loading, or could not be
// read, a row shows no default line and its Reset says why in words, never a guessed value.
import { useQuery } from '@tanstack/react-query';
import { defaultsQuery, type DefaultsDoc, type SettingDefault } from '../api';
import { copy } from '../messages';

export type DefaultsStatus = 'loading' | 'ready' | 'failed';
export type DefaultsScope = 'draft' | 'settings';

export interface Defaults {
  status: DefaultsStatus;
  doc: DefaultsDoc | null;
  /** One setting's default, or undefined while the document is not here and for a key the server does not list. */
  get: (scope: DefaultsScope, id: string) => SettingDefault | undefined;
  draft: (id: string) => SettingDefault | undefined;
  setting: (id: string) => SettingDefault | undefined;
  /** The words for why a default is not shown (still loading, could not be read, none sent for this setting); null when it is shown. */
  whyNot: (scope: DefaultsScope, id: string) => string | null;
}

/** The accessor over a defaults document (or the lack of one). Pure, so the settings tray and the tests use it without a hook. */
export function makeDefaults(doc: DefaultsDoc | null | undefined, status: DefaultsStatus): Defaults {
  const get = (scope: DefaultsScope, id: string): SettingDefault | undefined => (doc ? doc[scope]?.[id] : undefined);
  return {
    status: doc ? 'ready' : status === 'ready' ? 'failed' : status,
    doc: doc ?? null,
    get,
    draft: (id) => get('draft', id),
    setting: (id) => get('settings', id),
    whyNot: (scope, id) => {
      if (get(scope, id)) return null;
      if (!doc) return status === 'loading' ? copy('plan.settings.defaults_loading') : copy('plan.settings.defaults_failed');
      return copy('plan.settings.defaults_none');
    },
  };
}

/** The server's defaults for this window, read once. */
export function useDefaults(): Defaults {
  const query = useQuery(defaultsQuery());
  return makeDefaults(query.data, query.isPending ? 'loading' : query.isError ? 'failed' : 'ready');
}
