// Writing the appearance (UX_SPEC 7.4, AC-SETTINGS-01): the change applies at once through the local store (so the
// page never waits for the server) and is then written to GET/PUT /api/settings, which is the record. Until the
// server copy has been read once nothing is written, so a page opened without a session never overwrites settings.
import { useQueryClient } from '@tanstack/react-query';
import { api, keys } from '../api';
import { useUiStore, type Appearance } from './store';

export function useAppearanceWriter(): (patch: Partial<Appearance>) => void {
  const setAppearance = useUiStore((s) => s.setAppearance);
  const synced = useUiStore((s) => s.serverSynced);
  const queryClient = useQueryClient();
  return (patch) => {
    setAppearance(patch);
    if (!synced) return;
    void api
      .PUT('/api/settings', { body: { appearance: patch } as never })
      .then((r) => {
        if (r.data) queryClient.setQueryData(keys.settings(), r.data);
      })
      .catch(() => undefined);
  };
}
