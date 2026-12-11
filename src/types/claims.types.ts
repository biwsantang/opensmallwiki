import type { isRecord } from "../shared/validation.js"
import type { EvidenceClaim, EvidenceIssue } from "./evidence.types.js"
import type { Effect } from "effect/Effect"
import type { Refinement } from "effect/Predicate"
import type { Document } from "yaml"

export interface StoredClaim extends EvidenceClaim {
  statement: string
}

export interface ClaimDecision {
  id?: string
  statement: string
  evidence: ReadonlyArray<unknown>
}

export interface MetadataClaim {
  evidence: ReadonlyArray<{ resource: string }>
}

export interface Frontmatter {
  body: string
  doc: Document.Parsed
  fields: Readonly<Refinement.Out<typeof isRecord>>
  hasFrontmatter: boolean
}

export interface ResourceAdapter {
  parse(resource: string): { path: string }
  format(resource: { path: string }): string
}

export interface Verification {
  by: string
  at: string
}

export interface Sidecar {
  schemaVersion: 1
  pageVersion: string
  claims: Array<StoredClaim>
  verification?: Verification
}

export type ClaimsIssue =
  | EvidenceIssue
  | { code: "sidecar_missing" | "page_changed" }

export interface ClaimsPageTarget {
  root: string
  page: string
}

export interface UpdateAdapter<ProjectionError = unknown> {
  packageJsonUrl: URL
  projectMetadata(
    currentPage: Buffer,
    page: string,
    claims: Array<StoredClaim>,
    verification: Verification | undefined,
  ): Effect<Buffer, ProjectionError>
  uncertain: (error: unknown) => Error
}

export interface SaveInput {
  markdown: string
  sidecar: string
  currentPage: Buffer
  nextPage: Buffer
  sidecarContent: string
  uncertain: (error: unknown) => Error
}

export interface SaveStage {
  path: string
  content: string | Buffer
  mode?: number
}

export interface SaveFileOperations {
  open(
    path: string,
    flag: "wx",
    mode?: number,
  ): Promise<{
    writeFile(content: SaveStage["content"]): Promise<void>
    close(): Promise<void>
  }>
  lstat(path: string): Promise<{ mode: number }>
  rename(from: string, to: string): Promise<void>
  unlink(path: string): Promise<void>
  uuid(): string
}
