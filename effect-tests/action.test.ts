import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { actionEffect } from "../src/effect/action.js"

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
        checkWiki: async () => ({ status: "ok", pagesChecked: 1, issues: [] }),
        log: (value) => logs.push(value),
        error: (value) => errors.push(value),
      },
    )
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
