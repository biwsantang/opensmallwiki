import { layer as nodePath } from "@effect/platform-node/NodePath"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Path, PlatformError, String } from "effect"
import { expect } from "vitest"
import { scopedTestDirectory } from "../../../tests/support/effect-test-directory.js"
import { fileInfo } from "../../../tests/support/file-info.js"
import { nodeFiles } from "../../effect/node-files.js"
import { initEffect } from "../init.js"
import { replaceInstruction } from "../node-instructions.js"

const directoryOptions = { prefix: "effect-init-" }

it.effect("initializes once and preserves authored instructions on rerun", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const instructions = join(root, "CLAUDE.md")
      yield* fs.writeFileString(instructions, "Existing guidance\n")
      const first = yield* initEffect(root)
      assert.deepStrictEqual(first.created, [
        "openwiki/index.md",
        "openwiki/INSTRUCTIONS.md",
        "AGENTS.md",
      ])
      assert.deepStrictEqual(first.updated, ["CLAUDE.md"])
      assert.deepStrictEqual(first.preserved, [])
      const content = yield* fs.readFileString(instructions)
      assert.ok(String.startsWith(content, "Existing guidance\n"))
      assert.ok(String.includes(content, "@AGENTS.md"))
      const second = yield* initEffect(root)
      assert.deepStrictEqual(second.updated, [])
      assert.deepStrictEqual(second.created, [])
      assert.deepStrictEqual(second.preserved, [
        "openwiki/index.md",
        "openwiki/INSTRUCTIONS.md",
        "AGENTS.md",
        "CLAUDE.md",
      ])
      const value = yield* fs.readFileString(instructions)
      assert.strictEqual(value, content)
    }),
    nodeFiles,
  ),
)

it.effect.each([
  {
    scenario: "missing end marker",
    content: "<!-- OPENWIKI:START -->\n",
    detail: "malformed or duplicate Wiki markers",
  },
  {
    scenario: "duplicate current end marker",
    content:
      "<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENWIKI:END -->\n",
    detail: "malformed or duplicate Wiki markers",
  },
  {
    scenario: "reversed marker pair",
    content: "<!-- OPENWIKI:END -->\n<!-- OPENWIKI:START -->\n",
    detail: "malformed or duplicate Wiki markers",
  },
  {
    scenario: "valid current block followed by malformed legacy block",
    content:
      "<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENSMALLWIKI:START -->\n",
    detail: "malformed or duplicate Wiki markers",
  },
  {
    scenario: "valid current and legacy blocks",
    content:
      "<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENSMALLWIKI:START -->\n<!-- OPENSMALLWIKI:END -->\n",
    detail: "conflicting Wiki marker blocks",
  },
])("rejects $scenario before writing instructions", ({ content, detail }) =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const instructions = join(root, "CLAUDE.md")
      yield* fs.writeFileString(instructions, content)

      const failure = yield* Effect.flip(initEffect(root))
      assert.instanceOf(failure, Error)
      assert.strictEqual(failure.message, `CLAUDE.md has ${detail}`)
      const entries = yield* fs.readDirectory(root)
      assert.deepStrictEqual(entries, ["CLAUDE.md"])
      const unchanged = yield* fs.readFileString(instructions)
      assert.strictEqual(unchanged, content)
    }),
    nodeFiles,
  ),
)

it.effect("preserves both files when the temporary path already exists", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const targetPath = join(root, "AGENTS.md")
      const temporaryPath = join(root, "instruction.tmp")
      yield* fs.writeFileString(targetPath, "Existing guidance\n")
      yield* fs.writeFileString(temporaryPath, "Another writer's file\n")

      yield* Effect.promise(() =>
        expect(
          replaceInstruction({
            temporaryPath,
            targetPath,
            content: "New guidance\n",
            mode: 0o600,
          }),
        ).rejects.toMatchObject({ code: "EEXIST", path: temporaryPath }),
      )
      const temporary = yield* fs.readFileString(temporaryPath)
      const target = yield* fs.readFileString(targetPath)
      assert.strictEqual(temporary, "Another writer's file\n")
      assert.strictEqual(target, "Existing guidance\n")
    }),
    nodeFiles,
  ),
)

it.effect("cleans up the staged instruction after a failed rename", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions)
      const targetPath = join(root, "AGENTS.md")
      const temporaryPath = join(root, "instruction.tmp")
      yield* fs.makeDirectory(targetPath)

      yield* Effect.promise(() =>
        expect(
          replaceInstruction({
            temporaryPath,
            targetPath,
            content: "New guidance\n",
            mode: 0o600,
          }),
        ).rejects.toMatchObject({ syscall: "rename", path: temporaryPath }),
      )
      const entries = yield* fs.readDirectory(root)
      assert.deepStrictEqual(entries, ["AGENTS.md"])
      const target = yield* fs.lstat(targetPath)
      assert.strictEqual(target.type, "Directory")
    }),
    nodeFiles,
  ),
)

it.effect("initializes through the provided filesystem", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { join } = yield* Path.Path
      const root = "/virtual-repository"
      const wiki = join(root, "openwiki")
      const writes: Array<string> = []
      const existingIndex = join(wiki, "index.md")
      const alreadyExists = PlatformError.systemError({
        _tag: "AlreadyExists",
        module: "FileSystem",
        method: "writeFileString",
        pathOrDescriptor: existingIndex,
      })

      const fs = FileSystem.makeNoop({
        realPath: () => Effect.succeed(root),
        lstat: (path) =>
          path === wiki
            ? Effect.succeed(fileInfo("Directory"))
            : Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "lstat",
                  pathOrDescriptor: path,
                }),
              ),
        makeDirectory: () => Effect.void,
        writeFileString: (path) => {
          writes.push(path)
          return path === existingIndex
            ? Effect.fail(alreadyExists)
            : Effect.void
        },
      })

      const result = yield* initEffect(root).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
      )

      assert.deepStrictEqual(result.created, [
        "openwiki/INSTRUCTIONS.md",
        "AGENTS.md",
      ])
      assert.deepStrictEqual(result.preserved, ["openwiki/index.md"])
      assert.deepStrictEqual(writes, [
        existingIndex,
        join(wiki, "INSTRUCTIONS.md"),
        join(root, "AGENTS.md"),
      ])
    }),
    nodePath,
  ),
)
