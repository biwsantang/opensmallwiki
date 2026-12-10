import { resolve } from "node:path"
import { Data, Effect, FileSystem } from "effect"
import {
  type EvidenceAdapter,
  EvidenceRepository,
  safePathEffect,
} from "../evidence/evidence.js"
import { parseJsonEffect } from "../shared/json.js"
import { errorMessage } from "../shared/platform-error.js"
import { claimText, hasOnlyKeys } from "../shared/validation.js"

type Evidence = { resource: string; version: string }
type Claim = { id: string; statement: string; evidence: Evidence[] }
type Sidecar = {
  schemaVersion: 1
  pageVersion: string
  claims: Claim[]
  verification?: { by: string; at: string }
}

export class SidecarValidationError extends Data.TaggedError(
  "SidecarValidationError",
)<{ message: string }> {}

// Validation remains strict and preserves existing error categories.
export const validateSidecar = Effect.fn("validateSidecar")(function* (
  value: unknown,
): Effect.fn.Return<Sidecar, SidecarValidationError> {
  if (
    !hasOnlyKeys(value, [
      "schemaVersion",
      "pageVersion",
      "claims",
      "verification",
    ]) ||
    value.schemaVersion !== 1 ||
    typeof value.pageVersion !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(value.pageVersion) ||
    !Array.isArray(value.claims)
  )
    return yield* Effect.fail(
      new SidecarValidationError({ message: "Invalid sidecar" }),
    )
  if (
    value.verification !== undefined &&
    (!hasOnlyKeys(value.verification, ["by", "at"]) ||
      !claimText(value.verification.by) ||
      !claimText(value.verification.at))
  )
    return yield* Effect.fail(
      new SidecarValidationError({ message: "Invalid verification" }),
    )
  const ids = new Set<string>()
  for (const claim of value.claims) {
    if (
      !hasOnlyKeys(claim, ["id", "statement", "evidence"]) ||
      !claimText(claim.id) ||
      ids.has(claim.id) ||
      !claimText(claim.statement) ||
      !Array.isArray(claim.evidence) ||
      claim.evidence.length === 0
    )
      return yield* Effect.fail(
        new SidecarValidationError({ message: "Invalid or duplicate Claim" }),
      )
    ids.add(claim.id)
    const resources = new Set<string>()
    for (const item of claim.evidence) {
      if (
        !hasOnlyKeys(item, ["resource", "version"]) ||
        !claimText(item.resource) ||
        !claimText(item.version) ||
        resources.has(item.resource)
      )
        return yield* Effect.fail(
          new SidecarValidationError({
            message: "Invalid or duplicate evidence",
          }),
        )
      resources.add(item.resource)
    }
  }
  // All fields above have been validated; return the same object unchanged.
  return value as Sidecar
})

export function pageParts(page: string, adapter: EvidenceAdapter): string[] {
  if (
    typeof page !== "string" ||
    !page.startsWith("/openwiki/") ||
    !page.endsWith(".md")
  )
    throw adapter.error("Page must be an /openwiki/... .md path")
  const path = page.slice("/openwiki/".length)
  if (
    !claimText(path) ||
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
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(resolve(rootInput))
  const parts = yield* Effect.try({
    try: () => pageParts(page, adapter),
    catch: (error) => error,
  })
  const markdown = yield* safePathEffect(root, ["openwiki", ...parts])
  const info = yield* fs.lstat(markdown)
  if (info.type !== "File")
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
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs
    .lstat(path)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(
              adapter.error(`Cannot read sidecar: ${errorMessage(error)}`),
            ),
      ),
    )
  if (!info) return null
  if (info.type !== "File")
    return yield* Effect.fail(adapter.error("Sidecar must be a regular file"))
  const bytes = yield* fs
    .readFile(path)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(
              adapter.error(`Cannot read sidecar: ${errorMessage(error)}`),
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
