import { assert, it } from "vitest"
import { validDecisions } from "../decisions.js"

it("preserves decision shape validation including unknown and inherited keys", () => {
  const unexpected = Object.defineProperty({ extra: true }, "claims", {
    enumerable: true,
    get() {
      throw new Error("read a Claim decision before checking its keys")
    },
  })

  const cases: Array<[unknown, boolean]> = [
    [null, false],
    [[], false],
    [{}, true],
    [{ claims: undefined }, true],
    [{ claims: [] }, true],
    [
      { claims: [null], confirmedClaimIds: ["one"], retractedClaimIds: [] },
      true,
    ],
    [{ claims: "not an array" }, false],
    [{ claims: null }, false],
    [{ extra: true }, false],
    [{ [Symbol("ignored")]: true }, true],
    [Object.create({ claims: [] }), true],
    [Object.create({ claims: "invalid" }), false],
    [unexpected, false],
  ]

  for (const [value, expected] of cases) {
    assert.equal(validDecisions(value), expected)
  }
})
