import { mkdtemp, readFile, rm, writeFile, lstat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { initEffect } from "../src/effect/init.js"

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
      const first = yield* initEffect(root)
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
      const second = yield* initEffect(root)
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
      const result = yield* Effect.result(initEffect(root))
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
