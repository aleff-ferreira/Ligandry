// The public surface of the notices module (UX_SPEC 4.8, 10.3): the one row that shows a notice, wherever it is raised, and
// the grouping of heads-ups by cause. The Plan module re-exports both for the wizard; the run and molecule pages import them
// from here, because they show notices and must not carry the wizard (UX_SPEC 9.2: the weight of a route).
export { NoticeRow, type NoticeRowProps } from './NoticeRow';
export { groupNotices, type NoticeGroup } from './groupNotices';
