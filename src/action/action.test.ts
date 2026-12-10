import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Option } from "effect"
import { actionEffect } from "./action.js"

it.effect("reports a malformed PR event without failing the wiki check", () =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() =>
      mkdtemp(
        join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-action-"),
      ),
    )
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => rm(root, { recursive: true, force: true })),
    )
    const event = join(root, "event.json")
    const output = join(root, "output")
    const workspace = join(root, "workspace")
    yield* Effect.promise(() => mkdir(workspace))
    yield* Effect.promise(() => writeFile(event, "{"))
    yield* Effect.promise(() => writeFile(output, ""))
    const errors: string[] = []
    const logs: string[] = []
    const code = yield* actionEffect(
      {
        GITHUB_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        GITHUB_EVENT_PATH: event,
        GITHUB_EVENT_NAME: "pull_request",
        INPUT_COMMENT: "true",
      },
      {
        checkWiki: () =>
          Effect.succeed({ status: "ok", pagesChecked: 1, issues: [] }),
        log: (value) => logs.push(value),
        error: (value) => errors.push(value),
      },
    ).pipe(Effect.provide(NodeFileSystem.layer))
    assert.strictEqual(code, 0)
    assert.strictEqual(JSON.parse(logs[0]).status, "ok")
    assert.include(
      errors[0],
      "::warning::OpenSmallWiki could not post the PR comment",
    )
    assert.include(
      yield* Effect.promise(() => readFile(output, "utf8")),
      "comment-status=failed",
    )
  }),
)

it.effect("keeps comment delivery failures nonfatal and reports them", () =>
  Effect.gen(function* () {
    const calls: string[] = []
    const errors: string[] = []
    const writes: string[] = []
    const logs: string[] = []
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const original = globalThis.fetch
        globalThis.fetch = async (input) => {
          calls.push(String(input))
          return new Response("", { status: 403 })
        }
        return original
      }),
      (original) =>
        Effect.sync(() => {
          globalThis.fetch = original
        }),
    )
    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      stat: () =>
        Effect.succeed({
          type: "File",
          nlink: Option.some(1n),
        } as FileSystem.File.Info),
      readFile: () => Effect.succeed(Buffer.from('{"number":1}')),
      writeFileString: (_path, text) =>
        Effect.sync(() => {
          writes.push(text)
        }),
    })
    const code = yield* actionEffect(
      {
        GITHUB_WORKSPACE: "/workspace",
        GITHUB_OUTPUT: "/runner/output",
        GITHUB_EVENT_PATH: "/runner/event",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REPOSITORY: "a/b",
        INPUT_COMMENT: "true",
        INPUT_COMMENT_ON: "always",
        INPUT_GITHUB_TOKEN: "token",
      },
      {
        checkWiki: () =>
          Effect.succeed({ status: "ok", pagesChecked: 1, issues: [] }),
        log: (value) => logs.push(value),
        error: (value) => errors.push(value),
      },
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs))
    assert.strictEqual(code, 0)
    assert.deepStrictEqual(calls, [
      "https://api.github.com/user",
      "https://api.github.com/repos/a/b/issues/1/comments?per_page=100&page=1",
    ])
    assert.deepStrictEqual(errors, [
      "::warning::OpenSmallWiki could not post the PR comment: comment lookup failed (HTTP 403)",
    ])
    assert.strictEqual(JSON.parse(logs[0]).status, "ok")
    assert.include(writes[0], "status=ok\n")
    assert.include(writes[0], "comment-status=failed\n")
  }),
)

it.effect("uses the provided filesystem for scoped Action output", () =>
  Effect.gen(function* () {
    const writes: { path: string; text: string; flag: unknown }[] = []
    const errors: string[] = []
    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      stat: () =>
        Effect.succeed({
          type: "File",
          nlink: Option.some(1n),
        } as FileSystem.File.Info),
      writeFileString: (path, text, options) =>
        Effect.sync(() => {
          writes.push({ path, text, flag: options?.flag })
        }),
    })
    const code = yield* actionEffect(
      {
        GITHUB_WORKSPACE: "/workspace",
        GITHUB_OUTPUT: "/runner/output",
      },
      {
        checkWiki: () =>
          Effect.succeed({ status: "ok", pagesChecked: 1, issues: [] }),
        log: () => {},
        error: (value) => errors.push(value),
      },
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs))
    assert.strictEqual(code, 0)
    assert.deepStrictEqual(errors, [])
    assert.deepStrictEqual(writes, [
      {
        path: "/runner/output",
        text: "status=ok\npages-checked=1\nerror-count=0\nwarning-count=0\ncomment-status=skipped\n",
        flag: "a",
      },
    ])
  }),
)

it.effect("keeps invalid input errors and output status unchanged", () =>
  Effect.gen(function* () {
    const errors: string[] = []
    const writes: string[] = []
    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      stat: () =>
        Effect.succeed({
          type: "File",
          nlink: Option.some(1n),
        } as FileSystem.File.Info),
      writeFileString: (_path, text) =>
        Effect.sync(() => {
          writes.push(text)
        }),
    })
    const code = yield* actionEffect(
      {
        GITHUB_WORKSPACE: "/workspace",
        GITHUB_OUTPUT: "/runner/output",
        INPUT_FAIL_ON: "invalid",
      },
      {
        checkWiki: () => Effect.die("unexpected check"),
        log: () => {},
        error: (value) => errors.push(value),
      },
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs))
    assert.strictEqual(code, 1)
    assert.deepStrictEqual(errors, [
      "Wiki check error: fail-on must be warning, error, or none",
    ])
    assert.include(writes[0], "status=error\n")
    assert.include(writes[0], "comment-status=skipped\n")
  }),
)
