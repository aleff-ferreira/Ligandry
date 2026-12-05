// Writing the appearance (UX_SPEC 7.4, AC-SETTINGS-01): the change applies at once through the local store (so the
// page never waits for the server) and is then written to GET/PUT /api/settings, which is the record. Until the
// server copy has been read once nothing is written, so a page opened without a session never overwrites settings.
import { useQueryClient } from '@tanstack/react-query';
import { api, keys } from '../api';
import { useUiStore, type Appearance } from './store';

/**
 * `onResult` hears how the write ended: the error of one that failed, `null` once one worked. The change is already applied here when the write fails, so a page that shows
 * the setting (Settings, Appearance) has to say that it was not saved; without `onResult` a failure stays silent, as it is for the top bar's theme switch.
 */
export function useAppearanceWriter(onResult?: (error: unknown) => void): (patch: Partial<Appearance>) => void {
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
        onResult?.(null);
      })
      .catch((error: unknown) => onResult?.(error));
  };
}
