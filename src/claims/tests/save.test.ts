import { assert, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { vi } from "vitest"
import { scopedTestDirectory } from "../../../tests/support/effect-test-directory.js"
import { nodeFiles } from "../../effect/node-files.js"
import { errorMessage } from "../../shared/platform-error.js"
import { isRecord } from "../../shared/validation.js"
import { nodeSaveFiles } from "../node-save-files.js"
import { isSaveFailure, saveEffect, SaveFiles } from "../save.js"
import type { SaveFileOperations, SaveInput } from "../../types/claims.types.js"

const directoryOptions = { prefix: "effect-save-" }

const saveFilesForTest = (overrides: Partial<SaveFileOperations>) =>
  Layer.succeed(SaveFiles, { ...nodeSaveFiles, ...overrides })

it.effect(
  "cleans staged files and reports an uncertain second rename without retry",
  () =>
    Effect.provide(
      Effect.gen(function* () {
        const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
        const markdown = join(root, "page.md")
        const sidecar = join(root, "page.json")
        yield* fs.writeFileString(markdown, "old page")
        yield* fs.writeFileString(sidecar, "old sidecar")
        const uuid = vi
          .fn<SaveFileOperations["uuid"]>()
          .mockReturnValueOnce("1")
          .mockReturnValueOnce("2")
        const renameFile = vi
          .fn<SaveFileOperations["rename"]>()
          .mockImplementationOnce(nodeSaveFiles.rename)
          .mockRejectedValue(new Error("injected"))
        const layer = saveFilesForTest({ uuid, rename: renameFile })
        const failureProgram = saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page"),
          nextPage: Buffer.from("new page"),
          sidecarContent: "new sidecar",
          uncertain: (error) => new Error(`uncertain: ${String(error)}`),
        })
        const failure = yield* failureProgram.pipe(
          Effect.provide(layer),
          Effect.flip,
        )
        assert.strictEqual(failure._tag, "SaveFailure")
        assert.isTrue(isSaveFailure(failure))
        assert.isFalse(
          isSaveFailure({ _tag: "SaveFailure", cause: "external" }),
        )
        assert.strictEqual(failure.operation, "commit")
        assert.strictEqual(
          errorMessage(failure.cause),
          "uncertain: Error: injected",
        )
        assert.deepStrictEqual(renameFile.mock.calls, [
          [`${markdown}.2.tmp`, markdown],
          [`${sidecar}.1.tmp`, sidecar],
        ])
        assert.lengthOf(uuid.mock.calls, 2)
        const pageContent = yield* fs.readFileString(markdown)
        assert.strictEqual(pageContent, "new page")
        const sidecarContent = yield* fs.readFileString(sidecar)
        assert.strictEqual(sidecarContent, "old sidecar")
        const files = yield* fs.readDirectory(root)
        assert.deepStrictEqual(files.sort(), ["page.json", "page.md"])
      }),
      nodeFiles,
    ),
)

it.effect(
  "preserves an existing temporary file and the original stage error",
  () =>
    Effect.provide(
      Effect.gen(function* () {
        const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
        const markdown = join(root, "page.md")
        const sidecar = join(root, "page.json")
        const collision = `${sidecar}.collision.tmp`
        yield* fs.writeFileString(markdown, "old page")
        yield* fs.writeFileString(sidecar, "old sidecar")
        yield* fs.writeFileString(collision, "do not replace")
        const layer = saveFilesForTest({ uuid: () => "collision" })
        const nextPage = Buffer.from("new page")
        const comparePage = vi.spyOn(nextPage, "equals")
        const failureProgram = saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page"),
          nextPage,
          sidecarContent: "new sidecar",
          uncertain: (error) => new Error(`uncertain: ${String(error)}`),
        })
        const failure = yield* failureProgram.pipe(
          Effect.provide(layer),
          Effect.flip,
        )
        assert.strictEqual(failure._tag, "SaveFailure")
        assert.strictEqual(failure.operation, "stage")
        assert.deepStrictEqual(comparePage.mock.calls, [])
        const original = failure.cause
        assert.isTrue(isRecord(original))
        assert.strictEqual(
          isRecord(original) ? original.code : undefined,
          "EEXIST",
        )
        const collisionContent = yield* fs.readFileString(collision)
        assert.strictEqual(collisionContent, "do not replace")
        const pageContent = yield* fs.readFileString(markdown)
        assert.strictEqual(pageContent, "old page")
        const sidecarContent = yield* fs.readFileString(sidecar)
        assert.strictEqual(sidecarContent, "old sidecar")
      }),
      nodeFiles,
    ),
)

it.effect("cleans the staged sidecar when reading page permissions fails", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      yield* fs.writeFileString(markdown, "old page")
      yield* fs.writeFileString(sidecar, "old sidecar")
      const cause = Object.assign(new Error("injected stat failure"), {
        code: "EACCES",
      })
      const failStat = vi
        .fn<SaveFileOperations["lstat"]>()
        .mockRejectedValue(cause)
      const reportUncertain = vi
        .fn<SaveInput["uncertain"]>()
        .mockImplementation(() =>
          assert.fail("Stat failure must not be uncertain"),
        )
      const layer = saveFilesForTest({
        lstat: failStat,
        uuid: () => "stat-test",
      })
      const failureProgram = saveEffect({
        markdown,
        sidecar,
        currentPage: Buffer.from("old page"),
        nextPage: Buffer.from("new page"),
        sidecarContent: "new sidecar",
        uncertain: reportUncertain,
      })
      const failure = yield* failureProgram.pipe(
        Effect.provide(layer),
        Effect.flip,
      )
      assert.strictEqual(failure.operation, "stat")
      assert.strictEqual(failure.cause, cause)
      assert.deepStrictEqual(failStat.mock.calls, [[markdown]])
      assert.deepStrictEqual(reportUncertain.mock.calls, [])
      const files = yield* fs.readDirectory(root)
      assert.deepStrictEqual(files.sort(), ["page.json", "page.md"])
      const pageContent = yield* fs.readFileString(markdown)
      assert.strictEqual(pageContent, "old page")
      const sidecarContent = yield* fs.readFileString(sidecar)
      assert.strictEqual(sidecarContent, "old sidecar")
    }),
    nodeFiles,
  ),
)

it.effect("closes and removes a failed stage, keeping the close error", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      const closeFailure = new Error("close failed")
      const events: Array<string> = []
      const layer = saveFilesForTest({
        uuid: () => "stage-failure",
        open: async (...args) => {
          const handle = await nodeSaveFiles.open(...args)
          return {
            writeFile: () => {
              events.push("write")
              return Promise.reject(new Error("write failed"))
            },
            close: async () => {
              events.push("close")
              await handle.close()
              throw closeFailure
            },
          }
        },
        rename: () => {
          events.push("rename")
          return assert.fail("A failed stage must not be renamed")
        },
        unlink: (path) => {
          events.push("unlink")
          return nodeSaveFiles.unlink(path)
        },
      })
      const failureProgram = saveEffect({
        markdown,
        sidecar,
        currentPage: Buffer.from("old page"),
        nextPage: Buffer.from("new page"),
        sidecarContent: "new sidecar",
        uncertain: () => assert.fail("Stage failure must not be uncertain"),
      })
      const failure = yield* failureProgram.pipe(
        Effect.provide(layer),
        Effect.flip,
      )

      assert.strictEqual(failure.operation, "stage")
      assert.strictEqual(failure.cause, closeFailure)
      assert.deepStrictEqual(events, ["write", "close", "unlink"])
      const files = yield* fs.readDirectory(root)
      assert.deepStrictEqual(files, [])
    }),
    nodeFiles,
  ),
)

it.effect("does not rewrite an unchanged page or retry a sidecar rename", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      yield* fs.writeFileString(markdown, "same page")
      yield* fs.writeFileString(sidecar, "old sidecar")
      const cause = new Error("sidecar rename failed")
      const uncertain = new Error("save uncertain")
      const statPage = vi.fn<SaveFileOperations["lstat"]>()
      const renameFile = vi
        .fn<SaveFileOperations["rename"]>()
        .mockRejectedValue(cause)
      const reportUncertain = vi
        .fn<SaveInput["uncertain"]>()
        .mockReturnValue(uncertain)
      const layer = saveFilesForTest({
        lstat: statPage,
        uuid: () => "unchanged",
        rename: renameFile,
      })
      const failureProgram = saveEffect({
        markdown,
        sidecar,
        currentPage: Buffer.from("same page"),
        nextPage: Buffer.from("same page"),
        sidecarContent: "new sidecar",
        uncertain: reportUncertain,
      })
      const failure = yield* failureProgram.pipe(
        Effect.provide(layer),
        Effect.flip,
      )
      assert.strictEqual(failure.operation, "commit")
      assert.strictEqual(failure.cause, uncertain)
      assert.deepStrictEqual(statPage.mock.calls, [])
      assert.deepStrictEqual(renameFile.mock.calls, [
        [`${sidecar}.unchanged.tmp`, sidecar],
      ])
      assert.lengthOf(reportUncertain.mock.calls, 1)
      assert.strictEqual(reportUncertain.mock.calls[0][0], cause)
      const pageContent = yield* fs.readFileString(markdown)
      assert.strictEqual(pageContent, "same page")
      const sidecarContent = yield* fs.readFileString(sidecar)
      assert.strictEqual(sidecarContent, "old sidecar")
      const files = yield* fs.readDirectory(root)
      assert.deepStrictEqual(files.sort(), ["page.json", "page.md"])
    }),
    nodeFiles,
  ),
)
