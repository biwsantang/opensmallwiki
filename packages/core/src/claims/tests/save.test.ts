import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem"
import { layer as nodePath } from "@effect/platform-node/NodePath"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { increment } from "effect/Number"
import { systemError } from "effect/PlatformError"
import { vi } from "vitest"
import { scopedTestDirectory } from "../../../../../tests/support/effect-test-directory.js"
import { errorMessage } from "../../shared/platform-error.js"
import { isRecord } from "../../shared/validation.js"
import { unwrapSaveFailure } from "../claims.errors.js"
import { ClaimsError } from "../error.js"
import { saveEffect, SaveFiles } from "../save.js"
import type { SaveFileOperations, SaveInput } from "../../types/claims.types.js"
import type { FileSystem } from "effect/FileSystem"

const directoryOptions = { prefix: "effect-save-" }

const saveFilesForTest = ({
  fs,
  overrides,
}: {
  fs: FileSystem
  overrides: Partial<SaveFileOperations>
}) =>
  Layer.succeed(SaveFiles, {
    open: fs.open,
    rename: fs.rename,
    lstat: fs.lstat,
    remove: fs.remove,
    uuid: Effect.succeed("test"),
    ...overrides,
  })

function fileOperationError({
  method,
  cause,
}: {
  method: string
  cause: Error
}) {
  return systemError({ _tag: "Unknown", module: "FileSystem", method, cause })
}

const openWithFailures =
  ({
    fs,
    events,
    closeFailure,
    writeFailure,
  }: {
    fs: FileSystem
    events: Array<string>
    closeFailure: Error
    writeFailure: Error
  }): SaveFileOperations["open"] =>
  (path, options) =>
    Effect.gen(function* () {
      const close = Effect.suspend(() => {
        events.push("close")
        return Effect.die(closeFailure)
      })
      yield* Effect.addFinalizer(() => close)
      const file = yield* fs.open(path, options)
      return {
        ...file,
        writeAll: () => {
          events.push("write")
          return Effect.fail(
            fileOperationError({ method: "write", cause: writeFailure }),
          )
        },
      }
    })

it.effect(
  "writes the page in place and reports an uncertain sidecar rename without retry",
  () =>
    Effect.provide(
      Effect.gen(function* () {
        const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
        const markdown = join(root, "page.md")
        const sidecar = join(root, "page.json")
        yield* fs.writeFileString(markdown, "old page with trailing content")
        yield* fs.chmod(markdown, 0o640)
        const before = yield* fs.stat(markdown)
        yield* fs.writeFileString(sidecar, "old sidecar")
        const uuidCalls = yield* Ref.make(0)
        const uuid = uuidCalls.pipe(
          Ref.updateAndGet(increment),
          Effect.map(String),
        )
        // oxlint-disable-next-line arch/code-constructor -- Save diagnostics retain the native rename error formatting.
        const cause = new Error("injected")
        const renameFile = vi
          .fn<SaveFileOperations["rename"]>()
          .mockReturnValue(
            Effect.fail(fileOperationError({ method: "rename", cause })),
          )
        const layer = saveFilesForTest({
          fs,
          overrides: { uuid, rename: renameFile },
        })
        const failureProgram = saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page with trailing content"),
          nextPage: Buffer.from("new page"),
          sidecarContent: "new sidecar",
          uncertain: (error) =>
            ClaimsError.make({
              message: `uncertain: ${String(error)}`,
              code: "uncertain",
            }),
        })
        const failure = yield* failureProgram.pipe(
          Effect.provide(layer),
          Effect.flip,
        )
        assert.strictEqual(failure._tag, "SaveFailure")
        assert.strictEqual(unwrapSaveFailure(failure), failure.cause)
        const lookalike = { _tag: "SaveFailure", cause: "external" }
        assert.strictEqual(unwrapSaveFailure(lookalike), lookalike)
        assert.strictEqual(failure.operation, "commit")
        assert.strictEqual(
          errorMessage(failure.cause),
          "uncertain: Error: injected",
        )
        assert.deepStrictEqual(renameFile.mock.calls, [
          [join(root, ".page.json.1.tmp"), sidecar],
        ])
        const generated = yield* Ref.get(uuidCalls)
        assert.strictEqual(generated, 1)
        const after = yield* fs.stat(markdown)
        assert.deepStrictEqual(after.ino, before.ino)
        assert.strictEqual(after.mode, before.mode)
        const pageContent = yield* fs.readFileString(markdown)
        assert.strictEqual(pageContent, "new page")
        const sidecarContent = yield* fs.readFileString(sidecar)
        assert.strictEqual(sidecarContent, "old sidecar")
        const files = yield* fs.readDirectory(root)
        assert.deepStrictEqual(files.sort(), ["page.json", "page.md"])
      }),
      Layer.merge(nodeFileSystem, nodePath),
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
        const collision = join(root, ".page.json.collision.tmp")
        yield* fs.writeFileString(markdown, "old page")
        yield* fs.writeFileString(sidecar, "old sidecar")
        yield* fs.writeFileString(collision, "do not replace")
        const layer = saveFilesForTest({
          fs,
          overrides: {
            uuid: Effect.succeed("collision"),
          },
        })
        const nextPage = Buffer.from("new page")
        const comparePage = vi.spyOn(nextPage, "equals")
        const failureProgram = saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page"),
          nextPage,
          sidecarContent: "new sidecar",
          uncertain: () => assert.fail("Stage failure must not be uncertain"),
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
      Layer.merge(nodeFileSystem, nodePath),
    ),
)

it.effect("cleans the staged sidecar when inspecting the page fails", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      yield* fs.writeFileString(markdown, "old page")
      yield* fs.writeFileString(sidecar, "old sidecar")
      // oxlint-disable-next-line arch/code-constructor -- The native stat error and its OS code must survive by identity.
      const cause = Object.assign(new Error("injected stat failure"), {
        code: "EACCES",
      })
      const failStat = vi
        .fn<SaveFileOperations["lstat"]>()
        .mockImplementation((path) =>
          path === markdown
            ? Effect.fail(fileOperationError({ method: "lstat", cause }))
            : fs.lstat(path),
        )
      const reportUncertain = vi
        .fn<SaveInput["uncertain"]>()
        .mockImplementation(() =>
          assert.fail("Stat failure must not be uncertain"),
        )
      const layer = saveFilesForTest({
        fs,
        overrides: {
          lstat: failStat,
          uuid: Effect.succeed("stat-test"),
        },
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
    Layer.merge(nodeFileSystem, nodePath),
  ),
)

it.effect(
  "does not truncate a different file opened after inspecting the page",
  () =>
    Effect.provide(
      Effect.gen(function* () {
        const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
        const markdown = join(root, "page.md")
        const sidecar = join(root, "page.json")
        const other = join(root, "other.md")
        yield* fs.writeFileString(markdown, "old page")
        yield* fs.writeFileString(sidecar, "old sidecar")
        yield* fs.writeFileString(other, "do not overwrite")
        const layer = saveFilesForTest({
          fs,
          overrides: {
            open: (path, options) =>
              fs.open(path === markdown ? other : path, options),
          },
        })
        const save = saveEffect({
          markdown,
          sidecar,
          currentPage: Buffer.from("old page"),
          nextPage: Buffer.from("new page"),
          sidecarContent: "new sidecar",
          uncertain: () => assert.fail("No write was attempted"),
        })
        const failure = yield* save.pipe(Effect.provide(layer), Effect.flip)
        assert.strictEqual(failure.operation, "stat")
        const otherContent = yield* fs.readFileString(other)
        assert.strictEqual(otherContent, "do not overwrite")
        const sidecarContent = yield* fs.readFileString(sidecar)
        assert.strictEqual(sidecarContent, "old sidecar")
        const files = yield* fs.readDirectory(root)
        assert.deepStrictEqual(files.sort(), [
          "other.md",
          "page.json",
          "page.md",
        ])
      }),
      Layer.merge(nodeFileSystem, nodePath),
    ),
)

it.effect("closes and removes a failed stage, keeping the close error", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const markdown = join(root, "page.md")
      const sidecar = join(root, "page.json")
      // oxlint-disable-next-line arch/code-constructor -- Keep the exact untagged host close failure.
      const closeFailure = new Error("close failed")
      // oxlint-disable-next-line arch/code-constructor -- Simulate a native write error competing with the close failure.
      const writeFailure = new Error("write failed")
      const events: Array<string> = []
      const layer = saveFilesForTest({
        fs,
        overrides: {
          uuid: Effect.succeed("stage-failure"),
          open: openWithFailures({ fs, events, closeFailure, writeFailure }),
          rename: () => {
            events.push("rename")
            return assert.fail("A failed stage must not be renamed")
          },
          remove: (path, options) => {
            events.push("remove")
            return fs.remove(path, options)
          },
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
      assert.deepStrictEqual(events, ["write", "close", "remove"])
      const files = yield* fs.readDirectory(root)
      assert.deepStrictEqual(files, [])
    }),
    Layer.merge(nodeFileSystem, nodePath),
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
      // oxlint-disable-next-line arch/code-constructor -- The uncertain-save callback receives the original host rename failure.
      const cause = new Error("sidecar rename failed")
      const uncertain = ClaimsError.make({
        message: "save uncertain",
        code: "uncertain",
      })
      const statPage = vi.fn<SaveFileOperations["lstat"]>(fs.lstat)
      const renameFile = vi
        .fn<SaveFileOperations["rename"]>()
        .mockReturnValue(
          Effect.fail(fileOperationError({ method: "rename", cause })),
        )
      const reportUncertain = vi
        .fn<SaveInput["uncertain"]>()
        .mockReturnValue(uncertain)
      const layer = saveFilesForTest({
        fs,
        overrides: {
          lstat: statPage,
          uuid: Effect.succeed("unchanged"),
          rename: renameFile,
        },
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
        [join(root, ".page.json.unchanged.tmp"), sidecar],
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
    Layer.merge(nodeFileSystem, nodePath),
  ),
)
