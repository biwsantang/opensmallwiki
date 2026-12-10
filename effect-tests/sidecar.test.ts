import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { validateSidecar } from "../src/effect/sidecar.js"

const valid = () => ({
  schemaVersion: 1,
  pageVersion: `sha256:${"a".repeat(64)}`,
  claims: [
    {
      id: "one",
      statement: "A claim",
      evidence: [{ resource: "other://old", version: "old-version" }],
    },
  ],
})

it.effect(
  "preserves structurally valid sidecars including unsupported evidence",
  () =>
    Effect.gen(function* () {
      const sidecar = valid()
      const result = yield* validateSidecar(sidecar)
      assert.strictEqual(result, sidecar)
    }),
)

it.effect("returns categorized failures for malformed sidecars", () =>
  Effect.gen(function* () {
    const claim = valid().claims[0]
    const cases = [
      [{ ...valid(), extra: true }, "Invalid sidecar"],
      [{ ...valid(), verification: { by: "human" } }, "Invalid verification"],
      [{ ...valid(), claims: [claim, claim] }, "Invalid or duplicate Claim"],
      [
        {
          ...valid(),
          claims: [
            { ...claim, evidence: [claim.evidence[0], claim.evidence[0]] },
          ],
        },
        "Invalid or duplicate evidence",
      ],
    ] as const
    for (const [sidecar, expected] of cases) {
      const result = yield* validateSidecar(sidecar).pipe(
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "",
        }),
      )
      assert.equal(result, expected)
    }
  }),
)
