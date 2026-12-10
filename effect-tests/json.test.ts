import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { parseJsonEffect } from "../src/effect/json.js"

it.effect("allows repeated keys in different nested objects", () =>
  Effect.gen(function* () {
    const parsed = yield* parseJsonEffect('{"a":[{"id":1},{"id":2}]}')
    assert.deepStrictEqual(parsed, { a: [{ id: 1 }, { id: 2 }] })
  }),
)

it.effect("rejects escaped duplicate keys and malformed JSON", () =>
  Effect.gen(function* () {
    for (const [input, message] of [
      ['{"a":1,"\\u0061":2}', /Duplicate JSON property/u],
      ['{"a":1,}', /JSON/u],
    ] as const) {
      const error = yield* parseJsonEffect(input).pipe(
        Effect.match({
          onFailure: (failure) => failure,
          onSuccess: () => null,
        }),
      )
      assert.ok(error instanceof Error)
      assert.match(error.message, message)
    }
  }),
)
