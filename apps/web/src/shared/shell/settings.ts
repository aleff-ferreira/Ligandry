// Writing the appearance (UX_SPEC 7.4, AC-SETTINGS-01): the change applies at once through the local store (so the
// page never waits for the server) and is then written to GET/PUT /api/settings, which is the record. Until the
// server copy has been read once nothing is written, so a page opened without a session never overwrites settings.
import { useQueryClient } from '@tanstack/react-query';
import { api, asAppError, keys } from '../api';
import { copy } from '../messages';
import { useToast } from '../ui';
import { useUiStore, type Appearance } from './store';

/**
 * `onResult` hears how the write ended: the error of one that failed, `null` once one worked. The change is already applied here when the write fails, so the person has to be told
 * that the record did not keep it. A page that shows the setting (Settings, Appearance) tells it in an error panel of its own and passes `onResult`. A caller that has no such place
 * (the top bar's theme switch, the command palette's entries) leaves it out, and the failure is said in a toast with the error's title: UX_SPEC 2.9 keeps toasts for success, but the
 * top bar and the palette are chrome over every page with no region of their own for an error panel, and a failure that is not shown looks like a choice that was kept.
 */
export function useAppearanceWriter(onResult?: (error: unknown) => void): (patch: Partial<Appearance>) => void {
  const setAppearance = useUiStore((s) => s.setAppearance);
  const synced = useUiStore((s) => s.serverSynced);
  const queryClient = useQueryClient();
  const toast = useToast();
  return (patch) => {
    setAppearance(patch);
    if (!synced) return;
    const heard =
      onResult ??
      ((error: unknown) => {
        if (error) toast(copy('ui.toast.appearance_not_saved', { title: asAppError(error).title }));
      });
    void api
      .PUT('/api/settings', { body: { appearance: patch } as never })
      .then((r) => {
        if (r.data) queryClient.setQueryData(keys.settings(), r.data);
        heard(null);
      })
      .catch((error: unknown) => heard(error));
  };
}
