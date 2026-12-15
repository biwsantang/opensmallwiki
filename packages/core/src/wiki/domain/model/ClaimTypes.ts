import type { EvidenceClaim, EvidenceIssue } from './EvidenceTypes.js';

export interface StoredClaim extends EvidenceClaim {
  statement: string;
}

export interface Verification {
  by: string;
  at: string;
}

export interface Sidecar {
  schemaVersion: 1;
  pageVersion: string;
  claims: StoredClaim[];
  verification?: Verification;
}

export type ClaimsIssue = EvidenceIssue | { code: 'sidecar_missing' | 'page_changed' };

export interface ClaimsPageTarget {
  root: string;
  page: string;
}
