// The public surface of shared/approval: the hosted workstation's submissions as the pages read them, the confirmation of a held request, and what a state is called.
export { SentForApproval, type SentForApprovalProps } from './SentForApproval';
export { submissionKindWord, submissionStatus, type SubmissionStatusView } from './state';
export { SUBMISSION_STATES, isAwaitingApproval, isOpen, type AwaitingApproval, type Submission, type SubmissionFilter, type SubmissionKind, type SubmissionState } from './types';
export { ComputePlacement } from './ComputePlacement';
export { usePlacement, placementLabel } from './usePlacement';
