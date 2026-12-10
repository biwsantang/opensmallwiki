import { Data, Effect } from "effect"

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

const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.trim() === value &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Match existing sidecar validation.
  !/[\u0000-\u001f\u007f]/u.test(value)

const keys = (
  value: unknown,
  allowed: readonly string[],
): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key))

const invalid = (message: string) =>
  Effect.fail(new SidecarValidationError({ message }))

// Validation remains strict and preserves existing error categories.
export const validateSidecar = Effect.fn("validateSidecar")(function* (
  value: unknown,
): Effect.fn.Return<Sidecar, SidecarValidationError> {
  if (
    !keys(value, ["schemaVersion", "pageVersion", "claims", "verification"]) ||
    value.schemaVersion !== 1 ||
    typeof value.pageVersion !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(value.pageVersion) ||
    !Array.isArray(value.claims)
  )
    return yield* invalid("Invalid sidecar")
  if (
    value.verification !== undefined &&
    (!keys(value.verification, ["by", "at"]) ||
      !text(value.verification.by) ||
      !text(value.verification.at))
  )
    return yield* invalid("Invalid verification")
  const ids = new Set<string>()
  for (const claim of value.claims) {
    if (
      !keys(claim, ["id", "statement", "evidence"]) ||
      !text(claim.id) ||
      ids.has(claim.id) ||
      !text(claim.statement) ||
      !Array.isArray(claim.evidence) ||
      claim.evidence.length === 0
    )
      return yield* invalid("Invalid or duplicate Claim")
    ids.add(claim.id)
    const resources = new Set<string>()
    for (const item of claim.evidence) {
      if (
        !keys(item, ["resource", "version"]) ||
        !text(item.resource) ||
        !text(item.version) ||
        resources.has(item.resource)
      )
        return yield* invalid("Invalid or duplicate evidence")
      resources.add(item.resource)
    }
  }
  // All fields above have been validated; return the same object unchanged.
  return value as Sidecar
})
