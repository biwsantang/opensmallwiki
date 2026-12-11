import { it } from "@effect/vitest"
import { Effect } from "effect"
import { repeat } from "effect/String"
import { assert, test, vi } from "vitest"
import {
  JsonPropertyError,
  parseJsonEffect,
  parsePackageVersion,
  parseUniqueJson,
} from "../json.js"

test("allows repeated keys in different nested objects", () => {
  assert.deepStrictEqual(parseUniqueJson('{"id":0,"a":[{"id":1},{"id":2}]}'), {
    id: 0,
    a: [{ id: 1 }, { id: 2 }],
  })
})

test.each([
  { input: String.raw`{"a":1,"\u0061":2}` },
  { input: String.raw`{"nested":[{"a":1,"\u0061":2}]}` },
  { input: '{"a":[{"a":1}],"a" \t\r\n:2}' },
  { input: String.raw`{"\"":1,"\u0022":2}` },
  { input: String.raw`{"a":"\\\"[{},]","\u0061":2}` },
])("rejects escaped duplicate keys: $input", ({ input }) => {
  assert.throws(
    () => parseUniqueJson(input),
    JsonPropertyError,
    /Duplicate JSON property/u,
  )
})

test("retains the native syntax error for malformed JSON", () => {
  assert.throws(() => parseUniqueJson('{"a":1,}'), SyntaxError, /JSON/u)
  assert.throws(() => parseUniqueJson('{"a":1,"a":2,}'), SyntaxError, /JSON/u)
})

test("does not treat punctuation inside a long string as object syntax", () => {
  const padding = repeat("a", 5_500_000)
  assert.deepStrictEqual(
    parseUniqueJson(
      String.raw`{"text":"\" : [ { \"key\" : 1 } ] ${padding}","key":2}`,
    ),
    { text: `" : [ { "key" : 1 } ] ${padding}`, key: 2 },
  )
})

it.effect("retains the original parser failure", ({ onTestFinished }) => {
  const cause = new Error("parser failure")
  const parser = vi.spyOn(JSON, "parse").mockImplementation(() => {
    throw cause
  })
  onTestFinished(() => {
    parser.mockRestore()
  })

  return Effect.gen(function* () {
    const failure = yield* Effect.flip(parseJsonEffect("{}"))
    assert.strictEqual(failure, cause)
  })
})

test("reads the package version with ordinary property access", ({
  onTestFinished,
}) => {
  const manifest = new Proxy(
    {},
    {
      get: (_target, key) => {
        assert.strictEqual(key, "version")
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
  assert.strictEqual(parsePackageVersion("{}"), "1.2.3")
})
