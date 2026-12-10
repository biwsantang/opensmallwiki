import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { changesEffect } from "../src/effect/changes.js"

it.effect("rejects invalid revisions before loading ignore rules", () =>
  Effect.gen(function* () {
    let loaded = false
    const result = yield* changesEffect(".", "-invalid", async () => {
      loaded = true
      return { ignores: () => false }
    }).pipe(
      Effect.map(() => "unexpected success"),
      Effect.catch((error) =>
        Effect.succeed(error instanceof Error ? error.message : String(error)),
      ),
    )
    assert.strictEqual(result, "A valid --since revision is required")
    assert.isFalse(loaded)
  }),
)
