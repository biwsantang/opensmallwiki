import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, realpath } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { Context, Effect, Layer } from "effect"
import { parseJsonEffect } from "./json.js"
import { liveSaveFiles, saveEffect } from "./save.js"
import { validateSidecar } from "./sidecar.js"

type Evidence = { resource: string; version: string }
type Claim = { id: string; evidence: Evidence[] }
type StoredClaim = Claim & { statement: string }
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

const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (error) => error })
const isMissing = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT"
const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u
const digest = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

// Reject symlinks in existing components, not an atomic filesystem sandbox.
export const safePathEffect = Effect.fn("safePath")(function* (
  root: string,
  parts: string[],
  allowMissing = false,
) {
  const adapter = yield* EvidenceRepository
  let path = root,
    missing = false
  for (const part of parts) {
    path = join(path, part)
    if (missing) continue
    const info = yield* io(() => lstat(path)).pipe(
      Effect.catch((error) =>
        isMissing(error) && allowMissing
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    )
    if (!info) missing = true
    else if (info.isSymbolicLink())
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
  const evidence = yield* io(() =>
    adapter.resolve(root, resource, previousVersion),
  )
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
          message: (result.error as { message?: string })?.message,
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

const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.trim() === value &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Match the existing Claim validation.
  !/[\u0000-\u001f\u007f]/u.test(value)
const keys = (
  value: unknown,
  allowed: readonly string[],
): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key))

export function pageParts(page: string, adapter: EvidenceAdapter): string[] {
  if (
    typeof page !== "string" ||
    !page.startsWith("/openwiki/") ||
    !page.endsWith(".md")
  )
    throw adapter.error("Page must be an /openwiki/... .md path")
  const path = page.slice("/openwiki/".length)
  if (
    !text(path) ||
    path.includes("\\") ||
    path
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || part.startsWith("."),
      )
  )
    throw adapter.error("Invalid path")
  const parts = path.split("/")
  if (
    ["index.md", "log.md", "instructions.md"].includes(
      parts[parts.length - 1].toLowerCase(),
    )
  )
    throw adapter.error("Structural pages do not own Claims")
  return parts
}

export const locationEffect = Effect.fn("claimsLocation")(function* (
  rootInput: string,
  page: string,
) {
  const adapter = yield* EvidenceRepository
  const root = yield* io(() => realpath(resolve(rootInput)))
  const parts = yield* Effect.try({
    try: () => pageParts(page, adapter),
    catch: (error) => error,
  })
  const markdown = yield* safePathEffect(root, ["openwiki", ...parts])
  const info = yield* io(() => lstat(markdown))
  if (!info.isFile())
    return yield* Effect.fail(adapter.error("Page is not a regular file"))
  const sidecar = yield* safePathEffect(
    root,
    [
      "openwiki",
      ".claims",
      ...parts.slice(0, -1),
      `${parts[parts.length - 1].slice(0, -3)}.json`,
    ],
    true,
  )
  return { root, markdown, sidecar }
})

export const readSidecarEffect = Effect.fn("readClaimsSidecar")(function* (
  path: string,
) {
  const adapter = yield* EvidenceRepository
  const info = yield* io(() => lstat(path)).pipe(
    Effect.catch((error) =>
      isMissing(error)
        ? Effect.succeed(null)
        : Effect.fail(
            adapter.error(`Cannot read sidecar: ${(error as Error).message}`),
          ),
    ),
  )
  if (!info) return null
  if (!info.isFile())
    return yield* Effect.fail(adapter.error("Sidecar must be a regular file"))
  const bytes = yield* io(() => readFile(path)).pipe(
    Effect.catch((error) =>
      isMissing(error)
        ? Effect.succeed(null)
        : Effect.fail(
            adapter.error(`Cannot read sidecar: ${(error as Error).message}`),
          ),
    ),
  )
  if (!bytes) return null
  const decoded = yield* Effect.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: (error) =>
      adapter.error(`Cannot read sidecar: ${(error as Error).message}`),
  })
  const parsed = yield* parseJsonEffect(decoded).pipe(
    Effect.mapError((error) =>
      adapter.error(`Cannot read sidecar: ${(error as Error).message}`),
    ),
  )
  return yield* validateSidecar(parsed).pipe(
    Effect.mapError((error) => adapter.error(error.message)),
  )
})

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
  const pageBytes = yield* io(() => readFile(paths.markdown))
  if (digest(pageBytes) !== sidecar.pageVersion)
    issues.unshift({ code: "page_changed" })
  return { page, status: issues.length ? "issues" : "ok", issues }
})

// This validates decision shape separately so callers can reject bad input
// before looking up the page, preserving the CLI's error ordering.
export function validDecisions(
  input: unknown,
): input is Record<string, unknown[] | undefined> {
  return (
    keys(input, ["claims", "confirmedClaimIds", "retractedClaimIds"]) &&
    ["claims", "confirmedClaimIds", "retractedClaimIds"].every(
      (key) => input[key] === undefined || Array.isArray(input[key]),
    )
  )
}

export const applyDecisionsEffect = Effect.fn("applyClaimDecisions")(function* (
  root: string,
  oldClaims: StoredClaim[],
  decisions: unknown,
) {
  const adapter = yield* EvidenceRepository
  if (!validDecisions(decisions))
    return yield* Effect.fail(
      adapter.error(
        "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
      ),
    )
  const claims = new Map(oldClaims.map((claim) => [claim.id, claim]))
  const touched = new Set<string>()
  const summary: Record<
    "added" | "revised" | "confirmed" | "retracted",
    string[]
  > = {
    added: [],
    revised: [],
    confirmed: [],
    retracted: [],
  }
  for (const input of decisions.claims ?? []) {
    if (
      !keys(input, ["id", "statement", "evidence"]) ||
      (input.id !== undefined && !text(input.id)) ||
      !text(input.statement) ||
      !Array.isArray(input.evidence) ||
      input.evidence.length === 0
    )
      return yield* Effect.fail(adapter.error("Invalid Claim decision"))
    const isAdd = input.id === undefined
    const id = isAdd ? randomUUID() : (input.id as string)
    if (touched.has(id) || (isAdd ? claims.has(id) : !claims.has(id)))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    const seen = new Set<string>()
    const evidence: Evidence[] = []
    for (const item of input.evidence) {
      if (!keys(item, ["resource"]))
        return yield* Effect.fail(adapter.error("Invalid evidence"))
      const { resource } = item
      if (!text(resource) || seen.has(resource))
        return yield* Effect.fail(
          adapter.error("Invalid or duplicate evidence resource"),
        )
      const resolved = yield* resolveEvidenceEffect(root, resource)
      if (seen.has(resolved.resource))
        return yield* Effect.fail(
          adapter.error("Invalid or duplicate evidence resource"),
        )
      seen.add(resolved.resource)
      evidence.push(resolved)
    }
    claims.set(id, { id, statement: input.statement, evidence })
    summary[isAdd ? "added" : "revised"].push(id)
  }
  for (const id of decisions.confirmedClaimIds ?? []) {
    if (!text(id) || touched.has(id))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    const claim = claims.get(id)
    if (!claim)
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    const evidence: Evidence[] = []
    for (const item of claim.evidence) {
      if (!supportedEvidence(item, adapter))
        return yield* Effect.fail(adapter.error("Unsupported evidence version"))
      evidence.push(
        yield* resolveEvidenceEffect(root, item.resource, item.version),
      )
    }
    claims.set(id, { ...claim, evidence })
    summary.confirmed.push(id)
  }
  for (const id of decisions.retractedClaimIds ?? []) {
    if (!text(id) || touched.has(id) || !claims.has(id))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    claims.delete(id)
    summary.retracted.push(id)
  }
  const resultClaims = [...claims.values()]
  const issues = yield* evidenceIssuesEffect(root, resultClaims)
  if (issues.length) {
    const detail = issues
      .map((issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`)
      .join("; ")
    return yield* Effect.fail(
      adapter.error(
        `Cannot update: resulting Claims have evidence issues: ${detail}`,
      ),
    )
  }
  return { claims: resultClaims, summary }
})

export type UpdateAdapter = {
  packageJsonUrl: URL
  projectMetadata(
    currentPage: Buffer,
    page: string,
    claims: StoredClaim[],
    verification: { by: string; at: string } | undefined,
  ): Promise<Buffer>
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
  const paths = yield* locationEffect(root, page)
  const old = yield* readSidecarEffect(paths.sidecar)
  const { claims, summary } = yield* applyDecisionsEffect(
    paths.root,
    old?.claims ?? [],
    decisions,
  )
  const packageJson = yield* io(() => readFile(update.packageJsonUrl, "utf8"))
  const packageVersion = yield* Effect.try({
    try: () => JSON.parse(packageJson).version,
    catch: (error) => error,
  })
  const verification = claims.length
    ? { by: `opensmallwiki/${packageVersion}`, at: new Date().toISOString() }
    : undefined
  const currentPage = yield* io(() => readFile(paths.markdown))
  const nextPage = yield* io(() =>
    update.projectMetadata(currentPage, page, claims, verification),
  )
  const sidecar = {
    schemaVersion: 1,
    pageVersion: digest(nextPage),
    claims,
    ...(verification ? { verification } : {}),
  }
  yield* io(() => mkdir(dirname(paths.sidecar), { recursive: true }))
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

// Temporary Promise boundary while the calling Claims module is JavaScript.
const run = async <A>(
  effect: Effect.Effect<A, unknown, EvidenceRepository>,
  adapter: EvidenceAdapter,
) => {
  const result = await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Layer.succeed(EvidenceRepository, EvidenceRepository.of(adapter)),
      ),
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  )
  if (!result.ok) throw result.error
  return result.value
}
export const runShow = (root: string, page: string, adapter: EvidenceAdapter) =>
  run(showEffect(root, page), adapter)
export const runCheck = (
  root: string,
  page: string,
  adapter: EvidenceAdapter,
) => run(checkEffect(root, page), adapter)
export const runUpdate = (
  root: string,
  page: string,
  decisions: unknown,
  adapter: EvidenceAdapter,
  update: UpdateAdapter,
) => run(updateEffect(root, page, decisions, update), adapter)
