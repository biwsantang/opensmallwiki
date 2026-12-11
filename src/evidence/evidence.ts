import { Context, Effect, FileSystem, Path, Result } from "effect"
import { flatten, some } from "effect/Array"
import { isTruthy } from "effect/Predicate"
import { includes, slice, split, toLowerCase } from "effect/String"
import { errorMessage, nullIfNotFound } from "../shared/platform-error.js"
import {
  EvidenceExternalError,
  isEvidenceExternalError,
} from "./evidence.errors.js"
import type {
  Evidence,
  EvidenceAdapter,
  EvidenceClaim,
  EvidenceIssue,
} from "../types/evidence.types.js"

export type { Evidence, EvidenceAdapter } from "../types/evidence.types.js"
export { isEvidenceExternalError } from "./evidence.errors.js"

export class EvidenceRepository extends Context.Service<
  EvidenceRepository,
  EvidenceAdapter
>()("opensmallwiki/EvidenceRepository") {}

const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u

export const safePathEffect = Effect.fn("safePath")(function* ({
  root,
  parts,
  allowMissing = false,
}: {
  root: string
  parts: ReadonlyArray<string>
  allowMissing?: boolean
}) {
  const adapter = yield* EvidenceRepository
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path

  let path = root
  let missing = false
  for (const part of parts) {
    path = paths.join(path, part)
    if (missing) {
      continue
    }

    const stat = fs.lstat(path)
    const info = yield* Effect.filterOrFail(
      allowMissing ? nullIfNotFound(stat) : stat,
      (entry) => entry?.type !== "SymbolicLink",
      () => adapter.error("Symlink path is not supported"),
    )
    missing = info === null
  }

  return path
})

export const supportedEvidence = ({
  item,
  adapter,
}: {
  item: Evidence
  adapter: EvidenceAdapter
}): boolean =>
  Result.getOrElse(
    Result.try(() =>
      isTruthy(adapter.parse(item.resource).range)
        ? adapter.parseLineVersion(item.version)
        : evidencePattern.test(item.version),
    ),
    () => false,
  )

export const resolveEvidenceEffect = Effect.fn("resolveEvidence")(function* ({
  root,
  resource,
  previousVersion,
}: {
  root: string
  resource: string
  previousVersion?: string
}) {
  const adapter = yield* EvidenceRepository
  const rawPath = split(slice(resource, "repo://".length), "#")[0]

  const decoding = Effect.try({
    try: () => decodeURIComponent(rawPath),
    catch: () => adapter.error("Invalid evidence path encoding"),
  })

  yield* Effect.filterOrFail(
    decoding,
    (path) =>
      !includes(path, "\\") &&
      !some(
        split(path, "/"),
        (part) =>
          part.length === 0 ||
          part === "." ||
          part === ".." ||
          toLowerCase(part) === ".git",
      ),
    () => adapter.error("Invalid evidence path"),
  )

  const parsed = yield* Effect.try({
    try: () => adapter.parse(resource),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  })

  yield* safePathEffect({ root, parts: split(parsed.path, "/") })

  const resolving = Effect.tryPromise({
    try: () => adapter.resolve(root, resource, previousVersion),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  })

  return yield* Effect.filterOrFail(
    resolving,
    (evidence): evidence is Evidence => isTruthy(evidence),
    () => adapter.error("Evidence file or line range cannot be resolved"),
  )
})

export const evidenceIssuesEffect = Effect.fn("evidenceIssues")(function* ({
  root,
  claims,
}: {
  root: string
  claims: ReadonlyArray<EvidenceClaim>
}) {
  const adapter = yield* EvidenceRepository

  const checkVersion = ({
    claim,
    item,
  }: {
    claim: EvidenceClaim
    item: Evidence
  }) => {
    const resolving = resolveEvidenceEffect({
      root,
      resource: item.resource,
      previousVersion: item.version,
    })
    return Effect.match(resolving, {
      onFailure: (failure): Result.Result<EvidenceIssue, void> =>
        Result.succeed({
          code: "evidence_unresolved",
          claimId: claim.id,
          resource: item.resource,
          message: errorMessage(
            isEvidenceExternalError(failure) ? failure.cause : failure,
          ),
        }),
      onSuccess: (resolved): Result.Result<EvidenceIssue, void> =>
        resolved.version === item.version
          ? Result.failVoid
          : Result.succeed({
              code: "evidence_changed",
              claimId: claim.id,
              resource: item.resource,
            }),
    })
  }

  const issuesByClaim = yield* Effect.forEach(
    claims,
    (claim) =>
      Effect.filterMapEffect(
        claim.evidence,
        (item) =>
          supportedEvidence({ item, adapter })
            ? checkVersion({ claim, item })
            : Effect.succeed(
                Result.succeed<EvidenceIssue>({
                  code: "evidence_version_unsupported",
                  claimId: claim.id,
                  resource: item.resource,
                }),
              ),
        { concurrency: 1 },
      ),
    { concurrency: 1 },
  )
  return flatten(issuesByClaim)
})
