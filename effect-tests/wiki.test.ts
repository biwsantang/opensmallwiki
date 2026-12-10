import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  checkWikiEffect,
  listWikiEffect,
  WikiPages,
} from "../src/effect/wiki.js"

const fixture = Effect.acquireRelease(
  Effect.promise(() =>
    mkdtemp(join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-wiki-")),
  ),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
)

it.effect("uses an injected page service and retains per-page errors", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() => mkdir(join(root, "openwiki")))
      yield* Effect.promise(() =>
        writeFile(join(root, "openwiki", "a.md"), "# A\n"),
      )
      yield* Effect.promise(() =>
        writeFile(join(root, "openwiki", "b.md"), "# B\n"),
      )
      yield* Effect.promise(() =>
        writeFile(join(root, "openwiki", "index.md"), "# Index\n"),
      )
      const reader = Layer.succeed(
        WikiPages,
        WikiPages.of({
          show: (_root, page) =>
            page.endsWith("a.md")
              ? Effect.succeed({ sidecar: { claims: ["one"] } })
              : Effect.fail(new Error("invalid sidecar")),
          check: (_root, page) =>
            page.endsWith("a.md")
              ? Effect.succeed({
                  issues: [{ code: "evidence_changed", claimId: "one" }],
                })
              : Effect.fail(new Error("cannot check")),
        }),
      )
      const list = yield* listWikiEffect(root).pipe(Effect.provide(reader))
      assert.deepStrictEqual(list.pages, [
        { page: "/openwiki/a.md", sidecar: "present", claims: 1 },
        { page: "/openwiki/b.md", sidecar: "invalid", claims: null },
      ])
      assert.deepStrictEqual(list.issues, [
        {
          code: "page_read_error",
          page: "/openwiki/b.md",
          message: "invalid sidecar",
        },
      ])
      const report = yield* checkWikiEffect(root).pipe(Effect.provide(reader))
      assert.strictEqual(report.status, "issues")
      assert.strictEqual(report.pagesChecked, 2)
      assert.deepStrictEqual(report.issues, [
        { page: "/openwiki/a.md", code: "evidence_changed", claimId: "one" },
        {
          code: "page_check_error",
          page: "/openwiki/b.md",
          message: "cannot check",
        },
      ])
    }),
  ),
)
