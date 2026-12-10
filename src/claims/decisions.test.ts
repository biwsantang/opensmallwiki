import { assert, it } from "@effect/vitest"
import { validDecisions } from "./decisions.js"

it("preserves decision shape validation including unknown and inherited keys", () => {
  const fields = ["claims", "confirmedClaimIds", "retractedClaimIds"]
  const unexpected = Object.defineProperty({}, "unexpected", {
    enumerable: true,
    get() {
      throw new Error("unexpected property was read")
    },
  })
  const values: unknown[] = [
    null,
    [],
    {},
    { claims: undefined },
    { claims: [] },
    { claims: [null], confirmedClaimIds: ["one"], retractedClaimIds: [] },
    { claims: "not an array" },
    { claims: null },
    { extra: true },
    { [Symbol("ignored")]: true },
    Object.create({ claims: [] }),
    Object.create({ claims: "invalid" }),
    unexpected,
  ]
  for (const value of values) {
    const expected =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => fields.includes(key)) &&
      fields.every((key) => {
        const entry = (value as Record<string, unknown>)[key]
        return entry === undefined || Array.isArray(entry)
      })
    assert.equal(validDecisions(value), expected)
  }
})
