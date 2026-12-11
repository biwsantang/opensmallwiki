import { Effect, FileSystem, Path } from "effect"
import { initNonEmpty, isArray, lastNonEmpty, some } from "effect/Array"
import { isString } from "effect/Predicate"
import { endsWith, includes, slice, split, startsWith } from "effect/String"
import { EvidenceRepository, safePathEffect } from "../evidence/evidence.js"
import { parseUniqueJson } from "../shared/json.js"
import { errorMessage, nullIfNotFound } from "../shared/platform-error.js"
import { decodeUtf8 } from "../shared/utf8.js"
import {
  claimText,
  hasOnlyKeys,
  isStructuralPage,
} from "../shared/validation.js"
import { SidecarValidationError } from "./claims.errors.js"
import type { ClaimsPageTarget, Sidecar } from "../types/claims.types.js"
import type { NonEmptyArray } from "effect/Array"
import type { PlatformError } from "effect/PlatformError"

export { SidecarValidationError } from "./claims.errors.js"

const isValidSidecar = (
  value: unknown,
  failure: { message: string },
): value is Sidecar => {
  if (
    !hasOnlyKeys(value, [
      "schemaVersion",
      "pageVersion",
      "claims",
      "verification",
    ]) ||
    value.schemaVersion !== 1 ||
    !isString(value.pageVersion) ||
    !/^sha256:[a-f0-9]{64}$/u.test(value.pageVersion) ||
    !isArray(value.claims)
  ) {
    failure.message = "Invalid sidecar"
    return false
  }

  if (
    value.verification !== undefined &&
    (!hasOnlyKeys(value.verification, ["by", "at"]) ||
      !claimText(value.verification.by) ||
      !claimText(value.verification.at))
  ) {
    failure.message = "Invalid verification"
    return false
  }

  const ids = new Set<string>()

  for (const claim of value.claims) {
    if (
      !hasOnlyKeys(claim, ["id", "statement", "evidence"]) ||
      !claimText(claim.id) ||
      ids.has(claim.id) ||
      !claimText(claim.statement) ||
      !isArray(claim.evidence) ||
      claim.evidence.length === 0
    ) {
      failure.message = "Invalid or duplicate Claim"
      return false
    }
    ids.add(claim.id)
    const resources = new Set<string>()

    for (const item of claim.evidence) {
      if (
        !hasOnlyKeys(item, ["resource", "version"]) ||
        !claimText(item.resource) ||
        !claimText(item.version) ||
        resources.has(item.resource)
      ) {
        failure.message = "Invalid or duplicate evidence"
        return false
      }
      resources.add(item.resource)
    }
  }

  return true
}

export const validateSidecar = Effect.fn("validateSidecar")(function* (
  value: unknown,
) {
  const failure = { message: "" }

  return yield* Effect.filterOrFail(
    Effect.succeed(value),
    (candidate) => isValidSidecar(candidate, failure),
    () => SidecarValidationError.make(failure),
  )
})

export const pagePartsEffect = Effect.fn("pageParts")(function* (
  page: string,
): Effect.fn.Return<NonEmptyArray<string>, Error, EvidenceRepository> {
  const adapter = yield* EvidenceRepository
  const validPage = yield* Effect.succeed(page).pipe(
    Effect.filterOrFail(
      (value) =>
        isString(value) &&
        startsWith(value, "/openwiki/") &&
        endsWith(value, ".md"),
      () => adapter.error("Page must be an /openwiki/... .md path"),
    ),
  )

  const invalidPath = () => adapter.error("Invalid path")
  return yield* Effect.succeed(slice(validPage, "/openwiki/".length)).pipe(
    Effect.filterOrFail(
      (path) => claimText(path) && !includes(path, "\\"),
      invalidPath,
    ),
    Effect.map(split("/")),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) =>
        !some(segments, (part) => part.length === 0 || startsWith(part, ".")),
      invalidPath,
    ),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) =>
        !isStructuralPage(lastNonEmpty(segments)),
      () => adapter.error("Structural pages do not own Claims"),
    ),
  )
})

export const locationEffect = Effect.fn("claimsLocation")(function* ({
  root: rootInput,
  page,
}: ClaimsPageTarget) {
  const adapter = yield* EvidenceRepository
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const root = yield* fs.realPath(paths.resolve(rootInput))
  const parts = yield* pagePartsEffect(page)
  const filename = lastNonEmpty(parts)
  const markdown = yield* safePathEffect({
    root,
    parts: ["openwiki", ...parts],
  })
  yield* Effect.filterOrFail(
    fs.lstat(markdown),
    (info) => info.type === "File",
    () => adapter.error("Page is not a regular file"),
  )

  const sidecar = yield* safePathEffect({
    root,
    parts: [
      "openwiki",
      ".claims",
      ...initNonEmpty(parts),
      `${slice(filename, 0, -3)}.json`,
    ],
    allowMissing: true,
  })

  return { root, markdown, sidecar, parts }
})

export const readSidecarEffect = Effect.fn("readClaimsSidecar")(function* (
  path: string,
) {
  const adapter = yield* EvidenceRepository
  const fs = yield* FileSystem.FileSystem
  const cannotRead = (error: unknown) =>
    adapter.error(`Cannot read sidecar: ${errorMessage(error)}`)

  const readIfPresent = <A>(operation: Effect.Effect<A, PlatformError>) =>
    operation.pipe(nullIfNotFound, Effect.mapError(cannotRead))

  const decode = Effect.fnUntraced(function* (bytes: Uint8Array) {
    const parsed = yield* Effect.try({
      try: () => parseUniqueJson(decodeUtf8({ bytes, bom: "preserve" })),
      catch: cannotRead,
    })
    return yield* validateSidecar(parsed).pipe(
      Effect.mapError((error) => adapter.error(error.message)),
    )
  })

  return yield* readIfPresent(fs.lstat(path)).pipe(
    Effect.filterOrFail(
      (entry) => entry === null || entry.type === "File",
      () => adapter.error("Sidecar must be a regular file"),
    ),
    Effect.flatMap((entry) =>
      entry === null ? Effect.succeed(null) : readIfPresent(fs.readFile(path)),
    ),
    Effect.flatMap((bytes) =>
      bytes === null ? Effect.succeed(null) : decode(bytes),
    ),
  )
})
