import { isAbsolute, relative, resolve, sep } from "node:path"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Data, Effect, FileSystem, Option } from "effect"
import { originalPlatformError } from "../shared/platform-error.js"
import { commentEffect, counts, marker, render } from "./report.js"

type Report = {
  status: "ok" | "empty" | "issues" | "error"
  pagesChecked: number
  issues: {
    code: string
    page?: string
    path?: string
    resource?: string
    message?: string
  }[]
}
type Environment = NodeJS.ProcessEnv
type Dependencies = {
  checkWiki(root: string): Effect.Effect<Report, unknown>
  log(value: string): void
  error(value: string): void
}
class ActionInputError extends Data.TaggedError("ActionInputError")<{
  message: string
  cause?: unknown
}> {}

const message = (error: unknown) => {
  const original = originalPlatformError(error)
  return original instanceof Error ? original.message : String(original)
}
const inputError = (cause: unknown) =>
  new ActionInputError({ message: message(cause), cause })
const inside = (parent: string, path: string) => {
  const rel = relative(parent, path)
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}

export const actionEffect = Effect.fn("runWikiAction")(function* (
  env: Environment,
  deps: Dependencies,
) {
  const fs = yield* FileSystem.FileSystem
  let output: string | undefined
  let summary: string | undefined
  let workspace: string | undefined
  let selected: string | undefined
  const safeOutput = Effect.fn("safeActionOutput")(function* (
    path: string,
    label: string,
    root: string,
  ) {
    if (!isAbsolute(path))
      return yield* new ActionInputError({
        message: `${label} must be an absolute path outside the workspace`,
      })
    const candidate = yield* fs.realPath(path)
    if (inside(root, candidate))
      return yield* new ActionInputError({
        message: `${label} must be outside the workspace`,
      })
    const info = yield* fs.stat(candidate)
    if (info.type !== "File")
      return yield* new ActionInputError({
        message: `${label} must be a regular file`,
      })
    if (Option.isNone(info.nlink) || info.nlink.value !== 1n)
      return yield* new ActionInputError({
        message: `${label} must not have hard links`,
      })
    return candidate
  })
  const report: Report = yield* Effect.gen(function* () {
    workspace = yield* fs.realPath(env.GITHUB_WORKSPACE as string)
    if (env.GITHUB_OUTPUT)
      output = yield* safeOutput(env.GITHUB_OUTPUT, "output", workspace)
    if (env.GITHUB_STEP_SUMMARY)
      summary = yield* safeOutput(env.GITHUB_STEP_SUMMARY, "summary", workspace)
    if (!["warning", "error", "none"].includes(env.INPUT_FAIL_ON || "warning"))
      return yield* new ActionInputError({
        message: "fail-on must be warning, error, or none",
      })
    if (!["true", "false"].includes(env.INPUT_COMMENT || "false"))
      return yield* new ActionInputError({
        message: "comment must be true or false",
      })
    if (!["issues", "always"].includes(env.INPUT_COMMENT_ON || "issues"))
      return yield* new ActionInputError({
        message: "comment-on must be issues or always",
      })
    selected = yield* fs.realPath(
      resolve(workspace as string, env.INPUT_ROOT || "."),
    )
    if (!inside(workspace, selected))
      return yield* new ActionInputError({
        message: "root must be inside the GitHub workspace",
      })
    return yield* deps.checkWiki(selected as string)
  }).pipe(
    Effect.catch((error) => {
      deps.error(`Wiki check error: ${message(error)}`)
      return Effect.succeed({
        status: "error" as const,
        pagesChecked: 0,
        issues: [],
      })
    }),
  )
  const rootKey =
    selected && workspace
      ? relative(workspace, selected) || "."
      : env.INPUT_ROOT || "."
  const runUrl =
    /^https:\/\/github\.com$/u.test(env.GITHUB_SERVER_URL || "") &&
    /^[\w.-]+\/[\w.-]+$/u.test(env.GITHUB_REPOSITORY || "") &&
    /^\d+$/u.test(env.GITHUB_RUN_ID || "")
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : ""
  const body = render(report, rootKey, runUrl)
  let commentStatus = "skipped"
  if (summary) {
    yield* fs.writeFileString(summary, `${body}\n`, { flag: "a" }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          deps.error(`Cannot write job summary: ${message(error)}`)
        }),
      ),
    )
  }
  if (
    env.INPUT_COMMENT === "true" &&
    env.GITHUB_EVENT_NAME === "pull_request"
  ) {
    commentStatus = yield* Effect.gen(function* () {
      const eventBytes = yield* fs.readFile(env.GITHUB_EVENT_PATH as string)
      const eventText = Buffer.from(eventBytes).toString("utf8")
      const event = yield* Effect.try({
        try: () => JSON.parse(eventText),
        catch: inputError,
      })
      const number = event?.pull_request?.number ?? event?.number
      const repository = env.GITHUB_REPOSITORY
      const api = env.GITHUB_API_URL || "https://api.github.com"
      const parsed = yield* Effect.try({
        try: () => new URL(api),
        catch: inputError,
      })
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      )
        return yield* new ActionInputError({
          message: "invalid GitHub API URL",
        })
      if (
        !Number.isSafeInteger(number) ||
        number < 1 ||
        !/^[\w.-]+\/[\w.-]+$/u.test(repository || "")
      )
        return yield* new ActionInputError({
          message: "invalid pull request context",
        })
      if (!env.INPUT_GITHUB_TOKEN)
        return yield* new ActionInputError({
          message: "GitHub token is missing",
        })
      return yield* commentEffect({
        api: api.replace(/\/$/u, ""),
        repository: repository as string,
        number,
        token: env.INPUT_GITHUB_TOKEN,
        body,
        markerText: marker(rootKey),
        create:
          env.INPUT_COMMENT_ON === "always" ||
          ["issues", "error"].includes(report.status),
      })
    }).pipe(
      Effect.catch((error) => {
        deps.error(
          `::warning::OpenSmallWiki could not post the PR comment: ${message(error).replace(/[\r\n]/gu, " ")}`,
        )
        return Effect.succeed("failed")
      }),
    )
  }
  deps.log(JSON.stringify(report))
  const totals = counts(report)
  const outputFailed = output
    ? yield* fs
        .writeFileString(
          output,
          `status=${report.status}\npages-checked=${report.pagesChecked}\nerror-count=${totals.error}\nwarning-count=${totals.warning}\ncomment-status=${commentStatus}\n`,
          { flag: "a" },
        )
        .pipe(
          Effect.as(false),
          Effect.catch((error) =>
            Effect.sync(() => {
              deps.error(`Cannot write Action output: ${message(error)}`)
              return true
            }),
          ),
        )
    : false
  return outputFailed ||
    report.status === "error" ||
    ((env.INPUT_FAIL_ON || "warning") === "warning" &&
      report.issues.length > 0) ||
    ((env.INPUT_FAIL_ON || "warning") === "error" && totals.error > 0)
    ? 1
    : 0
})

export const runAction = (env: Environment, deps: Dependencies) =>
  Effect.runPromise(
    actionEffect(env, deps).pipe(Effect.provide(NodeFileSystem.layer)),
  )
