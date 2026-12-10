import { mkdtemp, readFile, rm, writeFile, lstat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, PlatformError } from "effect"
import { initEffect } from "./init.js"

const fixture = Effect.acquireRelease(
  Effect.promise(() =>
    mkdtemp(join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-init-")),
  ),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
)

it.effect("initializes once and preserves authored instructions on rerun", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() =>
        writeFile(join(root, "CLAUDE.md"), "Existing guidance\n"),
      )
      const first = yield* initEffect(root).pipe(
        Effect.provide(NodeFileSystem.layer),
      )
      assert.deepStrictEqual(first.created, [
        "openwiki/index.md",
        "openwiki/INSTRUCTIONS.md",
        "AGENTS.md",
      ])
      assert.deepStrictEqual(first.updated, ["CLAUDE.md"])
      const content = yield* Effect.promise(() =>
        readFile(join(root, "CLAUDE.md"), "utf8"),
      )
      assert.ok(content.startsWith("Existing guidance\n"))
      assert.ok(content.includes("@AGENTS.md"))
      const second = yield* initEffect(root).pipe(
        Effect.provide(NodeFileSystem.layer),
      )
      assert.deepStrictEqual(second.updated, [])
      assert.deepStrictEqual(second.created, [])
      assert.strictEqual(
        yield* Effect.promise(() => readFile(join(root, "CLAUDE.md"), "utf8")),
        content,
      )
    }),
  ),
)

it.effect("rejects malformed instruction markers before creating files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() =>
        writeFile(join(root, "CLAUDE.md"), "<!-- OPENWIKI:START -->\n"),
      )
      const result = yield* Effect.result(
        initEffect(root).pipe(Effect.provide(NodeFileSystem.layer)),
      )
      assert.strictEqual(result._tag, "Failure")
      const exists = yield* Effect.promise(() =>
        lstat(join(root, "openwiki")).then(
          () => true,
          () => false,
        ),
      )
      assert.isFalse(exists)
    }),
  ),
)

it.effect("initializes through the provided filesystem", () =>
  Effect.gen(function* () {
    const root = "/virtual-repository"
    const wiki = join(root, "openwiki")
    const writes: string[] = []
    const fs = FileSystem.makeNoop({
      realPath: () => Effect.succeed(root),
      lstat: (path) =>
        path === wiki
          ? Effect.succeed({ type: "Directory" } as FileSystem.File.Info)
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
        return Effect.void
      },
    })
    const result = yield* initEffect(root).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
    )
    assert.deepStrictEqual(result.created, [
      "openwiki/index.md",
      "openwiki/INSTRUCTIONS.md",
      "AGENTS.md",
    ])
    assert.deepStrictEqual(writes, [
      join(wiki, "index.md"),
      join(wiki, "INSTRUCTIONS.md"),
      join(root, "AGENTS.md"),
    ])
  }),
)
