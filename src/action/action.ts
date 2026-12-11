import { Effect, FileSystem, Option, Path } from "effect"
import { contains } from "effect/Array"
import { isString, isTruthy } from "effect/Predicate"
import { Int, is, isGreaterThanOrEqualTo } from "effect/Schema"
import { replace, replaceAll, startsWith } from "effect/String"
import { isRecord } from "../shared/validation.js"
import { actionErrorMessage, ActionInputError } from "./action.errors.js"
import { commentEffect, counts, marker, render } from "./report.js"
import type { ActionDependencies, ActionReport } from "../types/action.types.js"

const repositoryName = /^[\w.-]+\/[\w.-]+$/u
const pullRequestNumberSchema = Int.check(isGreaterThanOrEqualTo(1))
const isPullRequestNumber = is(pullRequestNumberSchema)

const runnerInputs = [
  {
    name: "INPUT_FAIL_ON",
    fallback: "warning",
    allowed: ["warning", "error", "none"],
    message: "fail-on must be warning, error, or none",
  },
  {
    name: "INPUT_COMMENT",
    fallback: "false",
    allowed: ["true", "false"],
    message: "comment must be true or false",
  },
  {
    name: "INPUT_COMMENT_ON",
    fallback: "issues",
    allowed: ["issues", "always"],
    message: "comment-on must be issues or always",
  },
] as const

const inputError = (cause: unknown) =>
  new ActionInputError({ message: actionErrorMessage(cause), cause })

const hasInput = (value: string | undefined): value is string => isTruthy(value)

const inputOrDefault = (value: string | undefined, fallback: string) =>
  hasInput(value) ? value : fallback

const isInside = ({
  paths,
  parent,
  path,
}: {
  paths: Path.Path
  parent: string
  path: string
}) => {
  const relative = paths.relative(parent, path)
  return (
    relative !== ".." &&
    !startsWith(relative, `..${paths.sep}`) &&
    !paths.isAbsolute(relative)
  )
}

const safeOutput = Effect.fn("safeActionOutput")(function* ({
  filePath,
  label,
  root,
}: {
  filePath: string
  label: string
  root: string
}) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const absolute = yield* Effect.filterOrFail(
    Effect.succeed(filePath),
    (value) => paths.isAbsolute(value),
    () =>
      new ActionInputError({
        message: `${label} must be an absolute path outside the workspace`,
      }),
  )
  const candidate = yield* Effect.filterOrFail(
    fs.realPath(absolute),
    (path) => !isInside({ paths, parent: root, path }),
    () =>
      new ActionInputError({
        message: `${label} must be outside the workspace`,
      }),
  )
  yield* fs.stat(candidate).pipe(
    Effect.filterOrFail(
      (info) => info.type === "File",
      () =>
        new ActionInputError({
          message: `${label} must be a regular file`,
        }),
    ),
    Effect.filterOrFail(
      ({ nlink }) => Option.isSome(nlink) && nlink.value === 1n,
      () =>
        new ActionInputError({
          message: `${label} must not have hard links`,
        }),
    ),
  )
  return candidate
})

const deliverComment = Effect.fn("deliverActionComment")(function* ({
  env,
  body,
  rootKey,
  report,
}: {
  env: NodeJS.ProcessEnv
  body: string
  rootKey: string
  report: ActionReport
}) {
  const fs = yield* FileSystem.FileSystem
  const eventBytes = yield* fs.readFile(env.GITHUB_EVENT_PATH!)
  const eventText = Buffer.from(eventBytes).toString("utf8")
  const payload = yield* Effect.try({
    try: () => {
      const event: unknown = JSON.parse(eventText)
      return isRecord(event) ? event : undefined
    },
    catch: inputError,
  })
  const pullRequest = payload?.pull_request
  const number =
    (isRecord(pullRequest) ? pullRequest.number : undefined) ?? payload?.number
  const repository = env.GITHUB_REPOSITORY
  const api = inputOrDefault(env.GITHUB_API_URL, "https://api.github.com")

  const parseApi = Effect.try({
    try: () => new URL(api),
    catch: inputError,
  })
  yield* Effect.filterOrFail(
    parseApi,
    (url) =>
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "",
    () => new ActionInputError({ message: "invalid GitHub API URL" }),
  )

  const context = yield* isPullRequestNumber(number) &&
  isString(repository) &&
  repositoryName.test(repository)
    ? Effect.succeed({ number, repository })
    : new ActionInputError({ message: "invalid pull request context" })
  const token = yield* Effect.filterOrFail(
    Effect.succeed(env.INPUT_GITHUB_TOKEN),
    hasInput,
    () => new ActionInputError({ message: "GitHub token is missing" }),
  )

  return yield* commentEffect({
    api: replace(api, /\/$/u, ""),
    repository: context.repository,
    number: context.number,
    token,
    body,
    markerText: marker(rootKey),
    create:
      env.INPUT_COMMENT_ON === "always" ||
      contains(["issues", "error"], report.status),
  })
})

export const actionEffect = Effect.fn("runWikiAction")(function* <
  CheckError,
  CheckServices = never,
>(env: NodeJS.ProcessEnv, deps: ActionDependencies<CheckError, CheckServices>) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  let output: string | undefined
  let summary: string | undefined
  let workspace: string | undefined
  let selected: string | undefined

  const appendRunnerFile = Effect.fn("appendActionRunnerFile")(
    ({
      path,
      contents,
      label,
    }: {
      path: string
      contents: string
      label: "job summary" | "Action output"
    }) =>
      Effect.match(fs.writeFileString(path, contents, { flag: "a" }), {
        onSuccess: () => true,
        onFailure: (error) => {
          deps.error(`Cannot write ${label}: ${actionErrorMessage(error)}`)
          return false
        },
      }),
  )

  const wikiCheck = Effect.gen(function* () {
    const workspaceRoot = yield* fs.realPath(env.GITHUB_WORKSPACE!)
    workspace = workspaceRoot
    const outputPath = env.GITHUB_OUTPUT
    output = yield* hasInput(outputPath)
      ? safeOutput({
          filePath: outputPath,
          label: "output",
          root: workspaceRoot,
        })
      : Effect.undefined

    const summaryPath = env.GITHUB_STEP_SUMMARY
    summary = yield* hasInput(summaryPath)
      ? safeOutput({
          filePath: summaryPath,
          label: "summary",
          root: workspaceRoot,
        })
      : Effect.undefined

    yield* Effect.forEach(
      runnerInputs,
      ({ name, fallback, allowed, message }) =>
        contains(allowed, inputOrDefault(env[name], fallback))
          ? Effect.void
          : Effect.fail(new ActionInputError({ message })),
      { concurrency: 1, discard: true },
    )
    const root = inputOrDefault(env.INPUT_ROOT, ".")
    selected = yield* fs.realPath(paths.resolve(workspaceRoot, root))
    const checkedRoot = yield* Effect.filterOrFail(
      Effect.succeed(selected),
      (path) => isInside({ paths, parent: workspaceRoot, path }),
      () =>
        new ActionInputError({
          message: "root must be inside the GitHub workspace",
        }),
    )

    return yield* deps.checkWiki(checkedRoot)
  })
  const report = yield* Effect.match(wikiCheck, {
    onSuccess: (value): ActionReport => value,
    onFailure: (error): ActionReport => {
      deps.error(`Wiki check error: ${actionErrorMessage(error)}`)
      return { status: "error", pagesChecked: 0, issues: [] }
    },
  })

  const rootKey =
    hasInput(selected) && hasInput(workspace)
      ? inputOrDefault(paths.relative(workspace, selected), ".")
      : inputOrDefault(env.INPUT_ROOT, ".")

  const runUrl =
    /^https:\/\/github\.com$/u.test(env.GITHUB_SERVER_URL ?? "") &&
    repositoryName.test(env.GITHUB_REPOSITORY ?? "") &&
    /^\d+$/u.test(env.GITHUB_RUN_ID ?? "")
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : ""

  const body = render({ report, rootKey, runUrl })

  yield* hasInput(summary)
    ? appendRunnerFile({
        path: summary,
        contents: `${body}\n`,
        label: "job summary",
      })
    : Effect.void

  const commentStatus =
    env.INPUT_COMMENT === "true" && env.GITHUB_EVENT_NAME === "pull_request"
      ? yield* deliverComment({ env, body, rootKey, report }).pipe(
          Effect.match({
            onFailure: (error) => {
              const detail = replaceAll(
                actionErrorMessage(error),
                /[\r\n]/gu,
                " ",
              )
              deps.error(
                `::warning::OpenSmallWiki could not post the PR comment: ${detail}`,
              )
              return "failed" as const
            },
            onSuccess: (status) => status,
          }),
        )
      : "skipped"
  deps.log(JSON.stringify(report))
  const totals = counts(report)

  const outputWritten = hasInput(output)
    ? yield* appendRunnerFile({
        path: output,
        contents: `status=${report.status}\npages-checked=${report.pagesChecked}\nerror-count=${totals.error}\nwarning-count=${totals.warning}\ncomment-status=${commentStatus}\n`,
        label: "Action output",
      })
    : true

  return !outputWritten ||
    report.status === "error" ||
    (inputOrDefault(env.INPUT_FAIL_ON, "warning") === "warning" &&
      report.issues.length > 0) ||
    (inputOrDefault(env.INPUT_FAIL_ON, "warning") === "error" &&
      totals.error > 0)
    ? 1
    : 0
})
