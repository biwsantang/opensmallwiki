import { assert, it } from "@effect/vitest"
import { claimText, hasOnlyKeys, isRecord, nonemptyText } from "./validation.js"

it("preserves the distinct Claim and metadata text rules", () => {
  const cases: unknown[] = [
    undefined,
    null,
    0,
    "",
    " ",
    "a",
    " a ",
    "a\nb",
    "a\u007fb",
    "é",
    "🚀",
  ]
  for (const value of cases) {
    const oldClaim =
      typeof value === "string" &&
      value.length > 0 &&
      value.trim() === value &&
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Verify the existing validation contract.
      !/[\u0000-\u001f\u007f]/u.test(value)
    const oldNonempty = typeof value === "string" && value.trim().length > 0
    assert.equal(claimText(value), oldClaim)
    assert.equal(nonemptyText(value), oldNonempty)
  }
})

it("checks allowed keys without reading unexpected values", () => {
  const unexpected = Object.defineProperty({}, "unexpected", {
    enumerable: true,
    get() {
      throw new Error("unexpected property was read")
    },
  })
  const values: unknown[] = [
    null,
    [],
    () => {},
    {},
    { id: "one" },
    { extra: true },
    new Date(),
    Object.create(null),
    { [Symbol("ignored")]: true },
    unexpected,
  ]
  for (const value of values) {
    const expectedRecord =
      value !== null && typeof value === "object" && !Array.isArray(value)
    const expectedKeys =
      expectedRecord && Object.keys(value).every((key) => key === "id")
    assert.equal(isRecord(value), expectedRecord)
    assert.equal(hasOnlyKeys(value, ["id"]), expectedKeys)
  }
})
