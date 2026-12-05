// Heads-ups grouped by cause (UX_SPEC 4.6), as a pure function of the notices the server sent.
import type { Notice } from '../api';

export interface NoticeGroup {
  key: string;
  title: string;
  notices: Notice[];
}

/** Heads-ups grouped by cause (4.6): the server's `group`, else the notice's own code. Order of first appearance. */
export function groupNotices(notices: readonly Notice[]): NoticeGroup[] {
  const groups = new Map<string, NoticeGroup>();
  for (const notice of notices) {
    const key = notice.group ?? notice.code;
    const group = groups.get(key);
    if (group) group.notices.push(notice);
    else groups.set(key, { key, title: notice.title, notices: [notice] });
  }
  return [...groups.values()];
}
