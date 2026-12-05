// What the campaign pages say about a status (F207). The server's campaign status is done, failed, running or partial
// (ligandry/campaigns.py: partial is a campaign with finished cells that has nothing running, so some cell stopped, was
// interrupted or failed); a cell can also be queued, stopped or interrupted. Only done and failed were drawn as themselves:
// everything else, a stopped campaign included, was drawn as running.
import { RUN_POLL_MS } from '../../shared/run-state';
import { copy } from '../../shared/messages';
import type { StateKind } from '../../shared/ui';

export interface CampaignStatusView {
  kind: StateKind;
  word: string;
  /** Something is still being docked: the page follows it. */
  live: boolean;
}

export function campaignStatus(status: string | null | undefined): CampaignStatusView {
  switch (status) {
    case 'done':
      return { kind: 'done', word: copy('ui.campaign_detail.status.done'), live: false };
    case 'failed':
      return { kind: 'failure', word: copy('ui.campaign_detail.status.failed'), live: false };
    case 'running':
      return { kind: 'running', word: copy('ui.campaign_detail.status.running'), live: true };
    case 'queued':
      return { kind: 'queued', word: copy('ui.campaign_detail.status.queued'), live: true };
    case 'partial':
      return { kind: 'heads_up', word: copy('ui.campaign_detail.status.partial'), live: false };
    case 'stopped':
      return { kind: 'stopped', word: copy('ui.campaign_detail.status.stopped'), live: false };
    case 'interrupted':
      return { kind: 'stopped', word: copy('ui.campaign_detail.status.interrupted'), live: false };
    default:
      // A state this interface does not know is shown as the server wrote it, never as "running".
      return { kind: 'info', word: status ?? '', live: false };
  }
}

/** The refetchInterval of a campaign query: 5 s while any campaign shown is running or queued. */
export function campaignPollInterval(statuses: ReadonlyArray<string | null | undefined>): number | false {
  return statuses.some((s) => campaignStatus(s).live) ? RUN_POLL_MS : false;
}
