import type { originalPlatformError } from '../shared/platform-error.js';
import type { isRecord } from '../shared/validation.js';
import type { EvidenceClaim, EvidenceIssue } from './evidence.types.js';
import type { Effect } from 'effect/Effect';
import type { FileSystem } from 'effect/FileSystem';
import type { Refinement } from 'effect/Predicate';
import type { $Array, Unknown } from 'effect/Schema';
import type { Document } from 'yaml';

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
  doc: Document;
  fields: Readonly<Refinement.Out<typeof isRecord>>;
  hasFrontmatter: boolean;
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

export type ClaimsIssue =
  | EvidenceIssue
  | { code: 'sidecar_missing' | 'page_changed' };

export interface ClaimsPageTarget {
  root: string;
  page: string;
}

export interface UpdateAdapter<ProjectionError, ProjectionServices = never> {
  packageJsonUrl: URL;
  projectMetadata(
    currentPage: Buffer,
    page: string,
    claims: StoredClaim[],
    verification: Verification | undefined,
  ): Effect<Buffer, ProjectionError, ProjectionServices>;
  uncertain: SaveInput['uncertain'];
}

export interface SaveInput {
  markdown: string;
  sidecar: string;
  currentPage: Buffer;
  nextPage: Buffer;
  sidecarContent: string;
  uncertain: (error: ReturnType<typeof originalPlatformError>) => Error;
}

export interface SaveFileOperations extends Pick<
  FileSystem,
  'open' | 'lstat' | 'remove' | 'rename'
> {
  uuid: Effect<string>;
}
