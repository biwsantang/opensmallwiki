import { createHash } from "node:crypto"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, FileSystem } from "effect"
import {
  type Evidence,
  evidenceIssuesEffect,
  EvidenceRepository,
  safePathEffect,
} from "../evidence/evidence.js"
import { createEvidenceAdapter } from "../evidence/resolver.js"
import { applyDecisionsEffect, validDecisions } from "./decisions.js"
import { ClaimsError } from "./error.js"
import { liveSaveFiles, saveEffect } from "./save.js"
import { locationEffect, pageParts, readSidecarEffect } from "./sidecar.js"

export const evidenceAdapter = createEvidenceAdapter(
  (message) => new ClaimsError(message),
)

type Claim = { id: string; evidence: Evidence[] }
type StoredClaim = Claim & { statement: string }

const digest = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

export const showEffect = Effect.fn("showClaims")(function* (
  root: string,
  page: string,
) {
  const paths = yield* locationEffect(root, page)
  return { page, sidecar: yield* readSidecarEffect(paths.sidecar) }
})

export const checkEffect = Effect.fn("checkClaims")(function* (
  root: string,
  page: string,
) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* locationEffect(root, page)
  const sidecar = yield* readSidecarEffect(paths.sidecar)
  if (!sidecar)
    return { page, status: "issues", issues: [{ code: "sidecar_missing" }] }
  const issues: Array<{
    code: string
    claimId?: string
    resource?: string
    message?: string
  }> = yield* evidenceIssuesEffect(paths.root, sidecar.claims)
  const pageBytes = yield* fs.readFile(paths.markdown)
  if (digest(pageBytes) !== sidecar.pageVersion)
    issues.unshift({ code: "page_changed" })
  return { page, status: issues.length ? "issues" : "ok", issues }
})

export type UpdateAdapter = {
  packageJsonUrl: URL
  projectMetadata(
    currentPage: Buffer,
    page: string,
    claims: StoredClaim[],
    verification: { by: string; at: string } | undefined,
  ): Effect.Effect<Buffer, unknown>
  uncertain(error: unknown): Error
}

export const updateEffect = Effect.fn("updateClaims")(function* (
  root: string,
  page: string,
  decisions: unknown,
  update: UpdateAdapter,
) {
  const adapter = yield* EvidenceRepository
  if (!validDecisions(decisions))
    return yield* Effect.fail(
      adapter.error(
        "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
      ),
    )
  const fs = yield* FileSystem.FileSystem
  const paths = yield* locationEffect(root, page)
  const old = yield* readSidecarEffect(paths.sidecar)
  const { claims, summary } = yield* applyDecisionsEffect(
    paths.root,
    old?.claims ?? [],
    decisions,
  )
  const packagePath = yield* Effect.try({
    try: () => fileURLToPath(update.packageJsonUrl),
    catch: (error) => error,
  })
  const packageJson = yield* fs.readFileString(packagePath)
  const packageVersion = yield* Effect.try({
    try: () => JSON.parse(packageJson).version,
    catch: (error) => error,
  })
  const verification = claims.length
    ? { by: `opensmallwiki/${packageVersion}`, at: new Date().toISOString() }
    : undefined
  const currentPage = Buffer.from(yield* fs.readFile(paths.markdown))
  const nextPage = yield* update.projectMetadata(
    currentPage,
    page,
    claims,
    verification,
  )
  const sidecar = {
    schemaVersion: 1,
    pageVersion: digest(nextPage),
    claims,
    ...(verification ? { verification } : {}),
  }
  yield* fs.makeDirectory(dirname(paths.sidecar), { recursive: true })
  yield* safePathEffect(paths.root, [
    "openwiki",
    ".claims",
    ...pageParts(page, adapter).slice(0, -1),
  ])
  yield* saveEffect({
    markdown: paths.markdown,
    sidecar: paths.sidecar,
    currentPage,
    nextPage,
    sidecarContent: `${JSON.stringify(sidecar, null, 2)}\n`,
    uncertain: update.uncertain,
  }).pipe(Effect.provide(liveSaveFiles))
  return { result: { page, sidecar }, summary }
})
