import { join } from "node:path"
import { Context, Effect, FileSystem } from "effect"
import { errorMessage } from "../shared/platform-error.js"

export type Evidence = { resource: string; version: string }
type Claim = { id: string; evidence: Evidence[] }
type Issue = {
  code:
    | "evidence_version_unsupported"
    | "evidence_changed"
    | "evidence_unresolved"
  claimId: string
  resource: string
  message?: string
}
export type EvidenceAdapter = {
  parse(resource: string): { path: string; range?: unknown }
  parseLineVersion(version: string): unknown
  resolve(
    root: string,
    resource: string,
    previousVersion?: string,
  ): Promise<Evidence | null>
  error(message: string): Error
}

export class EvidenceRepository extends Context.Service<
  EvidenceRepository,
  EvidenceAdapter
>()("opensmallwiki/EvidenceRepository") {}

const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u

// Reject symlinks in existing components, not an atomic filesystem sandbox.
export const safePathEffect = Effect.fn("safePath")(function* (
  root: string,
  parts: string[],
  allowMissing = false,
) {
  const adapter = yield* EvidenceRepository
  const fs = yield* FileSystem.FileSystem
  let path = root,
    missing = false
  for (const part of parts) {
    path = join(path, part)
    if (missing) continue
    const info = yield* fs
      .lstat(path)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" && allowMissing
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      )
    if (!info) missing = true
    else if (info.type === "SymbolicLink")
      return yield* Effect.fail(adapter.error("Symlink path is not supported"))
  }
  return path
})

export const supportedEvidence = (
  item: Evidence,
  adapter: EvidenceAdapter,
): boolean => {
  try {
    const parsed = adapter.parse(item.resource)
    return parsed.range
      ? Boolean(adapter.parseLineVersion(item.version))
      : evidencePattern.test(item.version)
  } catch {
    return false
  }
}

export const resolveEvidenceEffect = Effect.fn("resolveEvidence")(function* (
  root: string,
  resource: string,
  previousVersion?: string,
) {
  const adapter = yield* EvidenceRepository
  const rawPath = resource.slice("repo://".length).split("#")[0]
  const decoded = yield* Effect.try({
    try: () => decodeURIComponent(rawPath),
    catch: () => adapter.error("Invalid evidence path encoding"),
  })
  if (
    decoded.includes("\\") ||
    decoded
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git",
      )
  )
    return yield* Effect.fail(adapter.error("Invalid evidence path"))
  const parsed = yield* Effect.try({
    try: () => adapter.parse(resource),
    catch: (error) => error,
  })
  yield* safePathEffect(root, parsed.path.split("/"))
  const evidence = yield* Effect.tryPromise({
    try: () => adapter.resolve(root, resource, previousVersion),
    catch: (error) => error,
  })
  if (!evidence)
    return yield* Effect.fail(
      adapter.error("Evidence file or line range cannot be resolved"),
    )
  return evidence
})

export const evidenceIssuesEffect = Effect.fn("evidenceIssues")(function* (
  root: string,
  claims: Claim[],
) {
  const adapter = yield* EvidenceRepository
  const issues: Issue[] = []
  for (const claim of claims) {
    for (const item of claim.evidence) {
      if (!supportedEvidence(item, adapter)) {
        issues.push({
          code: "evidence_version_unsupported",
          claimId: claim.id,
          resource: item.resource,
        })
        continue
      }
      const result = yield* resolveEvidenceEffect(
        root,
        item.resource,
        item.version,
      ).pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      )
      if (!result.ok) {
        issues.push({
          code: "evidence_unresolved",
          claimId: claim.id,
          resource: item.resource,
          message: errorMessage(result.error),
        })
      } else if (result.value.version !== item.version) {
        issues.push({
          code: "evidence_changed",
          claimId: claim.id,
          resource: item.resource,
        })
      }
    }
  }
  return issues
})
