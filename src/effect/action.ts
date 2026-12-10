import { appendFile, readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { Effect } from "effect"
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
  checkWiki(root: string): Promise<Report>
  log(value: string): void
  error(value: string): void
}
const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (error) => error })
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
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
  let output: string | undefined
  let summary: string | undefined
  let workspace: string | undefined
  let selected: string | undefined
  const safeOutput = (path: string, label: string, root: string) =>
    Effect.gen(function* () {
      if (!isAbsolute(path))
        return yield* Effect.fail(
          new Error(`${label} must be an absolute path outside the workspace`),
        )
      const candidate = yield* io(() => realpath(path))
      if (inside(root, candidate))
        return yield* Effect.fail(
          new Error(`${label} must be outside the workspace`),
        )
      const info = yield* io(() => stat(candidate))
      if (!info.isFile())
        return yield* Effect.fail(new Error(`${label} must be a regular file`))
      if (info.nlink !== 1)
        return yield* Effect.fail(
          new Error(`${label} must not have hard links`),
        )
      return candidate
    })
  const report: Report = yield* Effect.gen(function* () {
    workspace = yield* io(() => realpath(env.GITHUB_WORKSPACE as string))
    if (env.GITHUB_OUTPUT)
      output = yield* safeOutput(env.GITHUB_OUTPUT, "output", workspace)
    if (env.GITHUB_STEP_SUMMARY)
      summary = yield* safeOutput(env.GITHUB_STEP_SUMMARY, "summary", workspace)
    if (!["warning", "error", "none"].includes(env.INPUT_FAIL_ON || "warning"))
      return yield* Effect.fail(
        new Error("fail-on must be warning, error, or none"),
      )
    if (!["true", "false"].includes(env.INPUT_COMMENT || "false"))
      return yield* Effect.fail(new Error("comment must be true or false"))
    if (!["issues", "always"].includes(env.INPUT_COMMENT_ON || "issues"))
      return yield* Effect.fail(
        new Error("comment-on must be issues or always"),
      )
    selected = yield* io(() =>
      realpath(resolve(workspace as string, env.INPUT_ROOT || ".")),
    )
    if (!inside(workspace, selected))
      return yield* Effect.fail(
        new Error("root must be inside the GitHub workspace"),
      )
    return yield* io(() => deps.checkWiki(selected as string))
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
    yield* io(() => appendFile(summary as string, `${body}\n`)).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          deps.error(`Cannot write job summary: ${message(error)}`),
        ),
      ),
    )
  }
  if (
    env.INPUT_COMMENT === "true" &&
    env.GITHUB_EVENT_NAME === "pull_request"
  ) {
    commentStatus = yield* Effect.gen(function* () {
      const eventText = yield* io(() =>
        readFile(env.GITHUB_EVENT_PATH as string, "utf8"),
      )
      const event = yield* Effect.try({
        try: () => JSON.parse(eventText),
        catch: (error) => error,
      })
      const number = event?.pull_request?.number ?? event?.number
      const repository = env.GITHUB_REPOSITORY
      const api = env.GITHUB_API_URL || "https://api.github.com"
      const parsed = yield* Effect.try({
        try: () => new URL(api),
        catch: (error) => error,
      })
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      )
        return yield* Effect.fail(new Error("invalid GitHub API URL"))
      if (
        !Number.isSafeInteger(number) ||
        number < 1 ||
        !/^[\w.-]+\/[\w.-]+$/u.test(repository || "")
      )
        return yield* Effect.fail(new Error("invalid pull request context"))
      if (!env.INPUT_GITHUB_TOKEN)
        return yield* Effect.fail(new Error("GitHub token is missing"))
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
  let outputFailed = false
  if (output) {
    yield* io(() =>
      appendFile(
        output as string,
        `status=${report.status}\npages-checked=${report.pagesChecked}\nerror-count=${totals.error}\nwarning-count=${totals.warning}\ncomment-status=${commentStatus}\n`,
      ),
    ).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          deps.error(`Cannot write Action output: ${message(error)}`)
          outputFailed = true
        }),
      ),
    )
  }
  return outputFailed ||
    report.status === "error" ||
    ((env.INPUT_FAIL_ON || "warning") === "warning" &&
      report.issues.length > 0) ||
    ((env.INPUT_FAIL_ON || "warning") === "error" && totals.error > 0)
    ? 1
    : 0
})

export const runAction = (env: Environment, deps: Dependencies) =>
  Effect.runPromise(actionEffect(env, deps))
