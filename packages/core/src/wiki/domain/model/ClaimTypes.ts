import type { isRecord } from '../../../shared/validation.js';
import type { EvidenceClaim, EvidenceIssue } from './EvidenceTypes.js';
import type { Refinement } from 'effect/Predicate';
import type { $Array, Unknown } from 'effect/Schema';

export interface StoredClaim extends EvidenceClaim {
  statement: string;
}

export interface ClaimDecision {
  id?: string;
  statement: string;
  evidence: $Array<Unknown>['Type'];
}

export interface MetadataClaim {
  evidence: readonly { resource: string }[];
}

export interface MetadataProjection {
  bytes: Uint8Array;
  page: string;
  claims: readonly MetadataClaim[];
  event?: Verification;
}

export interface Frontmatter {
  body: string;
  doc: {
    set(key: string, value: unknown): void;
    delete(key: string): boolean;
  };
  fields: Readonly<Refinement.Out<typeof isRecord>>;
}

export interface ResourceAdapter {
  parse(resource: string): { path: string };
  format(resource: { path: string }): string;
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
