import {
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { originalSaveError, saveEffect, SaveFiles } from "./save.js"

const fixture = Effect.acquireRelease(
  Effect.promise(() =>
    mkdtemp(join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-save-")),
  ),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
)

it.effect(
  "cleans staged files and reports an uncertain second rename without retry",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture
        const markdown = join(root, "page.md"),
          sidecar = join(root, "page.json")
        yield* Effect.promise(() =>
          Promise.all([
            writeFile(markdown, "old page"),
            writeFile(sidecar, "old sidecar"),
          ]),
        )
        let count = 0,
          ids = 0
        const layer = Layer.succeed(
          SaveFiles,
          SaveFiles.of({
            open,
            lstat,
            unlink,
            uuid: () => String(++ids),
            rename: async (from, to) => {
              if (++count === 2) throw new Error("injected")
              return rename(from, to)
            },
          }),
        )
        const failure = yield* Effect.flip(
          saveEffect({
            markdown,
            sidecar,
            currentPage: Buffer.from("old page"),
            nextPage: Buffer.from("new page"),
            sidecarContent: "new sidecar",
            uncertain: (error) => new Error(`uncertain: ${String(error)}`),
          }).pipe(Effect.provide(layer)),
        )
        assert.strictEqual(failure._tag, "SaveFailure")
        assert.strictEqual(failure.operation, "commit")
        assert.strictEqual(
          (originalSaveError(failure) as Error).message,
          "uncertain: Error: injected",
        )
        assert.strictEqual(count, 2)
        assert.strictEqual(
          yield* Effect.promise(() => readFile(markdown, "utf8")),
          "new page",
        )
        assert.strictEqual(
          yield* Effect.promise(() => readFile(sidecar, "utf8")),
          "old sidecar",
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readdir(root))).sort(),
          ["page.json", "page.md"],
        )
      }),
    ),
)

it.effect(
  "preserves an existing temporary file and the original stage error",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture
        const markdown = join(root, "page.md")
        const sidecar = join(root, "page.json")
        const collision = `${sidecar}.collision.tmp`
        yield* Effect.promise(() =>
          Promise.all([
            writeFile(markdown, "old page"),
            writeFile(sidecar, "old sidecar"),
            writeFile(collision, "do not replace"),
          ]),
        )
        const layer = Layer.succeed(
          SaveFiles,
          SaveFiles.of({
            open,
            lstat,
            rename,
            unlink,
            uuid: () => "collision",
          }),
        )
        const failure = yield* Effect.flip(
          saveEffect({
            markdown,
            sidecar,
            currentPage: Buffer.from("old page"),
            nextPage: Buffer.from("new page"),
            sidecarContent: "new sidecar",
            uncertain: (error) => new Error(`uncertain: ${String(error)}`),
          }).pipe(Effect.provide(layer)),
        )
        assert.strictEqual(failure._tag, "SaveFailure")
        assert.strictEqual(failure.operation, "stage")
        assert.strictEqual(
          (originalSaveError(failure) as NodeJS.ErrnoException).code,
          "EEXIST",
        )
        assert.strictEqual(
          yield* Effect.promise(() => readFile(collision, "utf8")),
          "do not replace",
        )
        assert.strictEqual(
          yield* Effect.promise(() => readFile(markdown, "utf8")),
          "old page",
        )
        assert.strictEqual(
          yield* Effect.promise(() => readFile(sidecar, "utf8")),
          "old sidecar",
        )
      }),
    ),
)

it.effect("cleans the staged sidecar when reading page permissions fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      yield* Effect.promise(() =>
        Promise.all([
          writeFile(markdown, "old page"),
          writeFile(sidecar, "old sidecar"),
        ]),
      )
      const cause = Object.assign(new Error("injected stat failure"), {
        code: "EACCES",
      })
      const failStat = (() => Promise.reject(cause)) as typeof lstat
      let uncertainCalls = 0
      const layer = Layer.succeed(
        SaveFiles,
        SaveFiles.of({
          open,
          lstat: failStat,
          rename,
          unlink,
          uuid: () => "stat-test",
        }),
      )
      const failure = yield* Effect.flip(
        saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page"),
          nextPage: Buffer.from("new page"),
          sidecarContent: "new sidecar",
          uncertain: (error) => {
            uncertainCalls++
            return new Error(`uncertain: ${String(error)}`)
          },
        }).pipe(Effect.provide(layer)),
      )
      assert.strictEqual(failure.operation, "stat")
      assert.strictEqual(originalSaveError(failure), cause)
      assert.strictEqual(uncertainCalls, 0)
      assert.deepStrictEqual(
        (yield* Effect.promise(() => readdir(root))).sort(),
        ["page.json", "page.md"],
      )
      assert.strictEqual(
        yield* Effect.promise(() => readFile(markdown, "utf8")),
        "old page",
      )
      assert.strictEqual(
        yield* Effect.promise(() => readFile(sidecar, "utf8")),
        "old sidecar",
      )
    }),
  ),
)
