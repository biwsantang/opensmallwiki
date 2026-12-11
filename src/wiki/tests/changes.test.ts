import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, pipe, PlatformError } from "effect"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { vi } from "vitest"
import { scopedTestDirectory } from "../../../tests/support/effect-test-directory.js"
import { nodeFiles } from "../../effect/node-files.js"
import { changesEffect } from "../changes.js"
import type { WikiIgnore } from "../../types/wiki.types.js"

const execute = promisify(execFile)

it.effect("preserves the original ignore-loader failure", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root } = yield* scopedTestDirectory({ prefix: "changes-" })
      yield* Effect.promise(() => execute("git", ["init", "-q"], { cwd: root }))
      yield* Effect.promise(() =>
        execute(
          "git",
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "initial",
          ],
          { cwd: root },
        ),
      )
      const cause = { message: "ignore loader failed" }
      const failure = yield* Effect.flip(
        changesEffect({
          root,
          baseline: "HEAD",
          loadIgnore: () => Promise.reject(cause),
        }),
      )
      assert.strictEqual(failure, cause)
    }),
    nodeFiles,
  ),
)

it.effect.each([
  { name: "empty", revision: "" },
  { name: "dash-prefixed", revision: "-invalid" },
  { name: "multiline", revision: "HEAD\n" },
])("rejects a $name revision before reading the repository", ({ revision }) =>
  Effect.gen(function* () {
    const loadIgnore = vi.fn<() => Promise<WikiIgnore>>()
    const realPath = vi.fn<(path: string) => Effect.Effect<string>>(
      Effect.succeed,
    )
    const fs = FileSystem.makeNoop({ realPath })
    const failure = yield* pipe(
      changesEffect({ root: ".", baseline: revision, loadIgnore }),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.flip,
    )
    assert.propertyVal(failure, "_tag", "ChangesError")
    assert.propertyVal(
      failure,
      "message",
      "A valid --since revision is required",
    )

    assert.deepStrictEqual(realPath.mock.calls, [])
    assert.deepStrictEqual(loadIgnore.mock.calls, [])
  }),
)

it.effect(
  "resolves the root through the provided filesystem before starting Git",
  () =>
    Effect.gen(function* () {
      const loadIgnore = vi.fn<() => Promise<WikiIgnore>>()
      const notFound = PlatformError.systemError({
        _tag: "NotFound",
        module: "FileSystem",
        method: "realPath",
        pathOrDescriptor: "/missing",
      })
      const realPath = vi.fn<
        (path: string) => Effect.Effect<never, typeof notFound>
      >(() => Effect.fail(notFound))
      const fs = FileSystem.makeNoop({ realPath })
      const failure = yield* pipe(
        changesEffect({ root: "/missing", baseline: "HEAD", loadIgnore }),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.flip,
      )
      assert.strictEqual(failure, notFound)
      assert.deepStrictEqual(realPath.mock.calls, [["/missing"]])
      assert.deepStrictEqual(loadIgnore.mock.calls, [])
    }),
)
