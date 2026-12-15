export interface WikiIssue {
  code: string;
  page?: string;
  path?: string;
  message?: string;
  claimId?: string;
  resource?: string;
}

export interface WikiPageListing {
  page: string;
  sidecar: 'present' | 'missing' | 'invalid';
  claims: number | null;
}

export interface WikiIgnore {
  ignores(path: string): boolean;
}

export type TrackedScope = 'committed' | 'staged' | 'unstaged';

export interface WikiChange {
  scope: TrackedScope | 'untracked';
  status: string;
  path?: string;
  from?: string;
}
