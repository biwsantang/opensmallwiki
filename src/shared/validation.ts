import { Schema } from "effect"

// Claim text is intentionally stricter than general OKF metadata text.
export const claimText = Schema.is(
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.length > 0 &&
        value.trim() === value &&
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Preserve the Claim text contract.
        !/[\u0000-\u001f\u007f]/u.test(value),
    ),
  ),
)

export const nonemptyText = Schema.is(
  Schema.String.check(Schema.makeFilter((value) => value.trim().length > 0)),
)

// ObjectKeyword also accepts functions, so filter them out. Unlike a Record
// decoder, this does not evaluate unexpected property values or getters.
export const isRecord = Schema.is(
  Schema.ObjectKeyword.check(
    Schema.makeFilter(
      (value) => typeof value === "object" && !Array.isArray(value),
    ),
  ),
) as (value: unknown) => value is Record<string, unknown>

export const hasOnlyKeys = (
  value: unknown,
  allowed: readonly string[],
  // biome-ignore lint/plugin/no-manual-data-guard: Check own enumerable keys without reading values, preserving validation and error order.
): value is Record<string, unknown> =>
  isRecord(value) && Object.keys(value).every((key) => allowed.includes(key))
