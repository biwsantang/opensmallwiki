import { it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { SchemaError } from "effect/Schema"
import { repeat } from "effect/String"
import { assert, test, vi } from "vitest"
import {
  JsonPropertyError,
  parseJsonEffect,
  parsePackageVersion,
  parseUniqueJson,
  serializeIndentedJsonText,
  serializeJsonText,
} from "../json.js"

it.effect("allows repeated keys in different nested objects", () =>
  Effect.gen(function* () {
    const value = yield* parseUniqueJson({
      text: '{"id":0,"a":[{"id":1},{"id":2}]}',
    })
    assert.deepStrictEqual(value, {
      id: 0,
      a: [{ id: 1 }, { id: 2 }],
    })
  }),
)

it.effect("retains native numeric overflow when decoding JSON", () =>
  Effect.gen(function* () {
    const value = yield* parseUniqueJson({ text: '{"number":1e400}' })
    assert.deepStrictEqual(value, { number: Number.POSITIVE_INFINITY })
  }),
)

test.each([
  { input: String.raw`{"a":1,"\u0061":2}` },
  { input: String.raw`{"nested":[{"a":1,"\u0061":2}]}` },
  { input: '{"a":[{"a":1}],"a" \t\r\n:2}' },
  { input: String.raw`{"\"":1,"\u0022":2}` },
  { input: String.raw`{"a":"\\\"[{},]","\u0061":2}` },
])("rejects escaped duplicate keys: $input", ({ input }) => {
  assert.throws(
    () => Effect.runSync(parseUniqueJson({ text: input })),
    JsonPropertyError,
    /Duplicate JSON property/u,
  )
})

test("reports malformed JSON before checking for duplicate keys", () => {
  assert.throws(
    () => Effect.runSync(parseUniqueJson({ text: '{"a":1,}' })),
    SchemaError,
    /Expected a valid JSON string/u,
  )
  assert.throws(
    () => Effect.runSync(parseUniqueJson({ text: '{"a":1,"a":2,}' })),
    SchemaError,
    /Expected a valid JSON string/u,
  )
})

it.effect(
  "does not treat punctuation inside a long string as object syntax",
  () =>
    Effect.gen(function* () {
      const padding = repeat("a", 5_500_000)
      const value = yield* parseUniqueJson({
        text: String.raw`{"text":"\" : [ { \"key\" : 1 } ] ${padding}","key":2}`,
      })
      assert.deepStrictEqual(value, {
        text: `" : [ { "key" : 1 } ] ${padding}`,
        key: 2,
      })
    }),
)

it.effect("wraps the schema failure for malformed JSON", () =>
  Effect.gen(function* () {
    const result = yield* Effect.result(parseJsonEffect({ text: "{" }))
    assert.ok(Result.isFailure(result))
    assert.strictEqual(result.failure._tag, "JsonParseFailure")
    assert.instanceOf(result.failure.cause, SchemaError)
  }),
)

it.effect("retains JSON formatting and rejects unencodable values", () =>
  Effect.gen(function* () {
    const compact = yield* serializeJsonText({ a: 1 })
    const indented = yield* serializeIndentedJsonText({ a: 1 })
    assert.strictEqual(compact, '{"a":1}')
    assert.strictEqual(indented, '{\n  "a": 1\n}')
    const error = yield* Effect.flip(serializeJsonText(1n))
    assert.instanceOf(error, SchemaError)
    assert.match(error.message, /Expected a JSON-serializable value/u)
  }),
)

it.effect(
  "reads the package version with ordinary property access",
  ({ onTestFinished }) => {
    const manifest = new Proxy(
      {},
      {
        get: (_target, key, receiver) => {
          assert.strictEqual(key, "version")
          assert.strictEqual(receiver, manifest)
          return "1.2.3"
        },
        has: () => {
          assert.fail("Reading a property must not probe for membership")
        },
      },
    )
    const parser = vi.spyOn(JSON, "parse").mockReturnValue(manifest)
    onTestFinished(() => {
      parser.mockRestore()
    })
    return Effect.gen(function* () {
      const version = yield* parsePackageVersion({ text: "{}" })
      assert.strictEqual(version, "1.2.3")
    })
  },
)
