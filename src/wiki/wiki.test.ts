import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, PlatformError } from "effect"
import { listWikiProgram } from "./operations.js"
import { checkWikiEffect, listWikiEffect, WikiPages } from "./wiki.js"

const fixture = Effect.acquireRelease(
  Effect.promise(() =>
    mkdtemp(join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-wiki-")),
  ),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
)

it.effect(
  "discovers through an injected filesystem without following links",
  () =>
    Effect.gen(function* () {
      const root = "/virtual-repository"
      const wiki = join(root, "openwiki")
      const visited: string[] = []
      const fs = FileSystem.makeNoop({
        realPath: (path) => Effect.succeed(path),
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
        readDirectoryEntries: (path) => {
          visited.push(path)
          return Effect.succeed(
            path === wiki
              ? [
                  { name: "guide", type: "Directory" as const },
                  { name: "linked.md", type: "SymbolicLink" as const },
                  { name: "device.md", type: "FIFO" as const },
                  { name: ".hidden.md", type: "File" as const },
                ]
              : [
                  { name: "index.md", type: "File" as const },
                  { name: "setup.md", type: "File" as const },
                ],
          )
        },
      })
      const reader = Layer.succeed(
        WikiPages,
        WikiPages.of({
          show: () => Effect.succeed({ sidecar: null }),
          check: () => Effect.succeed({ issues: [] }),
        }),
      )
      const report = yield* checkWikiEffect(root).pipe(
        Effect.provide(reader),
        Effect.provideService(FileSystem.FileSystem, fs),
      )
      assert.deepStrictEqual(visited, [wiki, join(wiki, "guide")])
      assert.strictEqual(report.pagesChecked, 1)
      assert.deepStrictEqual(report.issues, [
        { code: "symlink_skipped", path: "linked.md" },
        { code: "unsupported_file_type", path: "device.md" },
      ])
    }),
)

it.effect("preserves underlying Node errors at the delivery boundary", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      const error = yield* Effect.flip(listWikiProgram(root))
      assert.ok(error instanceof Error)
      assert.strictEqual((error as NodeJS.ErrnoException).code, "ENOENT")
      assert.match(error.message, /ENOENT.*openwiki/u)
    }),
  ),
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
      const list = yield* listWikiEffect(root).pipe(
        Effect.provide(Layer.merge(reader, NodeFileSystem.layer)),
      )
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
      const report = yield* checkWikiEffect(root).pipe(
        Effect.provide(Layer.merge(reader, NodeFileSystem.layer)),
      )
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
