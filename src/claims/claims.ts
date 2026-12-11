import { DateTime, Effect, FileSystem, Path } from "effect"
import { initNonEmpty, prepend } from "effect/Array"
import {
  evidenceIssuesEffect,
  EvidenceRepository,
  safePathEffect,
} from "../evidence/evidence.js"
import { createEvidenceAdapter } from "../evidence/resolver.js"
import { parsePackageVersion } from "../shared/json.js"
import { sha256Hex } from "../shared/sha256.js"
import { PackageVersionError } from "./claims.errors.js"
import { applyDecisionsEffect, validateDecisionsEffect } from "./decisions.js"
import { ClaimsError } from "./error.js"
import { saveEffect } from "./save.js"
import { locationEffect, readSidecarEffect } from "./sidecar.js"
import type {
  ClaimsIssue,
  ClaimsPageTarget,
  Sidecar,
  UpdateAdapter,
} from "../types/claims.types.js"

export type { UpdateAdapter } from "../types/claims.types.js"
export { isPackageVersionError } from "./claims.errors.js"

export const evidenceAdapter = createEvidenceAdapter(
  (message) => new ClaimsError(message),
)

const pageVersionOf = (bytes: Uint8Array) => `sha256:${sha256Hex(bytes)}`

export const showEffect = Effect.fn("showClaims")(function* (
  target: ClaimsPageTarget,
) {
  const paths = yield* locationEffect(target)
  return { page: target.page, sidecar: yield* readSidecarEffect(paths.sidecar) }
})

export const checkEffect = Effect.fn("checkClaims")(function* (
  target: ClaimsPageTarget,
) {
  const { page } = target
  const fs = yield* FileSystem.FileSystem
  const paths = yield* locationEffect(target)
  const sidecar = yield* readSidecarEffect(paths.sidecar)

  if (sidecar === null) {
    const issues: Array<ClaimsIssue> = [{ code: "sidecar_missing" }]
    return { page, status: "issues", issues }
  }

  const evidenceIssues = yield* evidenceIssuesEffect({
    root: paths.root,
    claims: sidecar.claims,
  })
  const pageBytes = yield* fs.readFile(paths.markdown)
  const issues: Array<ClaimsIssue> =
    pageVersionOf(pageBytes) === sidecar.pageVersion
      ? evidenceIssues
      : prepend(evidenceIssues, { code: "page_changed" })

  return { page, status: issues.length === 0 ? "ok" : "issues", issues }
})

export const updateEffect = Effect.fn("updateClaims")(function* <
  ProjectionError,
>({
  root,
  page,
  decisions,
  adapter: update,
}: ClaimsPageTarget & {
  decisions: unknown
  adapter: UpdateAdapter<ProjectionError>
}) {
  const adapter = yield* EvidenceRepository

  yield* validateDecisionsEffect({ input: decisions, adapter })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const paths = yield* locationEffect({ root, page })
  const old = yield* readSidecarEffect(paths.sidecar)

  const { claims, summary } = yield* applyDecisionsEffect({
    root: paths.root,
    oldClaims: old?.claims ?? [],
    input: decisions,
  })

  const packagePath = yield* Effect.mapError(
    path.fromFileUrl(update.packageJsonUrl),
    (error) => PackageVersionError.make({ cause: error.cause }),
  )

  const packageJson = yield* fs.readFileString(packagePath)

  const packageVersion = yield* Effect.try({
    try: () => parsePackageVersion(packageJson),
    catch: (cause) => PackageVersionError.make({ cause }),
  })

  const verification =
    claims.length > 0
      ? {
          by: `opensmallwiki/${String(packageVersion)}`,
          at: yield* Effect.map(DateTime.now, DateTime.formatIso),
        }
      : undefined

  const value = yield* fs.readFile(paths.markdown)
  const currentPage = Buffer.from(value)

  const nextPage = yield* update.projectMetadata(
    currentPage,
    page,
    claims,
    verification,
  )

  const fields: Sidecar = {
    schemaVersion: 1,
    pageVersion: pageVersionOf(nextPage),
    claims,
  }

  const sidecar =
    verification === undefined ? fields : { ...fields, verification }

  yield* fs.makeDirectory(path.dirname(paths.sidecar), { recursive: true })
  yield* safePathEffect({
    root: paths.root,
    parts: ["openwiki", ".claims", ...initNonEmpty(paths.parts)],
  })
  yield* saveEffect({
    markdown: paths.markdown,
    sidecar: paths.sidecar,
    currentPage,
    nextPage,
    sidecarContent: `${JSON.stringify(sidecar, null, 2)}\n`,
    uncertain: update.uncertain,
  })

  return { result: { page, sidecar }, summary }
})
