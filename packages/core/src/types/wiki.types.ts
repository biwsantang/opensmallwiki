import type { ClaimsOperationFailure } from "../claims/claims.errors.js"
import type { Effect } from "effect/Effect"

export interface WikiIssue {
  code: string
  page?: string
  path?: string
  message?: string
  claimId?: string
  resource?: string
}

export interface WikiPageListing {
  page: string
  sidecar: "present" | "missing" | "invalid"
  claims: number | null
}

export interface WikiPageReader {
  check(
    root: string,
    page: string,
  ): Effect<{ issues: Array<WikiIssue> }, ClaimsOperationFailure>
  show(
    root: string,
    page: string,
  ): Effect<
    { sidecar: { claims: { length: number } } | null },
    ClaimsOperationFailure
  >
}

export interface WikiIgnore {
  ignores(path: string): boolean
}

export type TrackedScope = "committed" | "staged" | "unstaged"

export interface WikiChange {
  scope: TrackedScope | "untracked"
  status: string
  path?: string
  from?: string
}
