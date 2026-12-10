import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, PlatformError } from "effect"
import { changesEffect } from "./changes.js"

it.effect("rejects invalid revisions before loading ignore rules", () =>
  Effect.gen(function* () {
    let loaded = false
    const result = yield* changesEffect(".", "-invalid", async () => {
      loaded = true
      return { ignores: () => false }
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
      Effect.map(() => "unexpected success"),
      Effect.catch((error) => {
        assert.propertyVal(error, "_tag", "ChangesError")
        return Effect.succeed(
          error instanceof Error ? error.message : String(error),
        )
      }),
    )
    assert.strictEqual(result, "A valid --since revision is required")
    assert.isFalse(loaded)
  }),
)

it.effect(
  "resolves the root through the provided filesystem before starting Git",
  () =>
    Effect.gen(function* () {
      const paths: string[] = []
      let loaded = false
      const fs = FileSystem.makeNoop({
        realPath: (path) => {
          paths.push(path)
          return Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "realPath",
              pathOrDescriptor: path,
            }),
          )
        },
      })
      const result = yield* changesEffect("/missing", "HEAD", async () => {
        loaded = true
        return { ignores: () => false }
      }).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.result)
      assert.strictEqual(result._tag, "Failure")
      assert.deepStrictEqual(paths, ["/missing"])
      assert.isFalse(loaded)
    }),
)
