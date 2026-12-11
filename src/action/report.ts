import { Effect, Match, Option, pipe } from "effect"
import { join } from "effect/Array"
import { isFunction, isNullish, isTruthy } from "effect/Predicate"
import { replaceAll, slice } from "effect/String"
import { readProperty } from "../shared/property.js"
import { sha256Hex } from "../shared/sha256.js"
import { actionErrorMessage, CommentDeliveryError } from "./action.errors.js"
import type {
  ActionFinding,
  ActionReport,
  CommentOptions,
} from "../types/action.types.js"

const warnings = new Set([
  "page_changed",
  "evidence_changed",
  "evidence_unresolved",
  "orphan_sidecar",
])

const commentFailure = (cause: unknown) =>
  new CommentDeliveryError({ message: actionErrorMessage(cause), cause })

function readCommentJson(response: Response) {
  return Effect.tryPromise<unknown, CommentDeliveryError>({
    try: () => Promise.resolve<unknown>(response.json()),
    catch: commentFailure,
  })
}

export function counts(report: ActionReport) {
  const warning = report.issues.filter((issue) =>
    warnings.has(issue.code),
  ).length

  return { warning, error: report.issues.length - warning }
}

function inert(value: string) {
  return pipe(
    value,
    replaceAll(/[\r\n]+/gu, " "),
    (line) =>
      line.replaceAll(
        /[&<>\u0060|@[\]*_]/gu,
        (char) => `&#${char.codePointAt(0)};`,
      ),
    replaceAll("://", ":&#47;&#47;"),
    replaceAll(/www\./giu, "www&#46;"),
  )
}

function findingRow(issue: ActionFinding) {
  const level = warnings.has(issue.code) ? "warning" : "error"
  const location = pipe(
    String(issue.page || issue.path || "—"),
    slice(0, 300),
    inert,
  )
  const code = pipe(String(issue.code), slice(0, 100), inert)
  const detail = pipe(
    String(issue.resource || issue.message || "—"),
    slice(0, 300),
    inert,
  )
  return `| ${level} | ${location} | ${code} | ${detail} |`
}

function appendFindingTable({
  lines,
  report,
}: {
  lines: Array<string>
  report: ActionReport
}) {
  lines.push(
    "",
    "| Severity | Page or path | Issue | Details |",
    "| --- | --- | --- | --- |",
  )
  let shown = 0
  let remainingBytes = 45_000 - Buffer.byteLength(join(lines, "\n"))

  for (const issue of report.issues.slice(0, 50)) {
    const row = findingRow(issue)
    const rowBytes = 1 + Buffer.byteLength(row)
    if (remainingBytes < rowBytes) {
      break
    }
    lines.push(row)
    remainingBytes -= rowBytes
    shown++
  }

  if (report.issues.length > shown) {
    lines.push(
      "",
      `${report.issues.length - shown} more finding(s); see the workflow log.`,
    )
  }
}

function findMarkedComment({
  comments,
  author,
  markerText,
}: {
  comments: unknown
  author: unknown
  markerText: string
}) {
  const find = readProperty({ source: comments, key: "find" })
  if (!isFunction(find)) {
    throw new TypeError("comments.find is not a function")
  }

  const existing: unknown = Reflect.apply(find, comments, [
    (item: unknown) => {
      const user = readProperty({ source: item, key: "user" })
      const login = isNullish(user)
        ? undefined
        : readProperty({ source: user, key: "login" })
      if (login !== author) {
        return false
      }

      const commentBody = readProperty({ source: item, key: "body" })
      if (isNullish(commentBody)) {
        return undefined
      }
      const includes = readProperty({ source: commentBody, key: "includes" })
      if (!isFunction(includes)) {
        throw new TypeError("item.body?.includes is not a function")
      }
      const matched: unknown = Reflect.apply(includes, commentBody, [
        markerText,
      ])
      return matched
    },
  ])

  return isTruthy(existing) ? Option.some(existing) : Option.none()
}

export function marker(root: string) {
  return `<!-- opensmallwiki:${slice(sha256Hex(root), 0, 24)} -->`
}

export function render({
  report,
  rootKey,
  runUrl = "",
}: {
  report: ActionReport
  rootKey: string
  runUrl?: string
}) {
  const total = counts(report)

  const headings = {
    ok: "✅ OpenSmallWiki: no issues detected",
    empty: "ℹ️ OpenSmallWiki: no pages to check",
    issues: `⚠️ OpenSmallWiki: ${report.issues.length} issue(s) found`,
    error: "❌ OpenSmallWiki: check failed",
  }

  const lines = [marker(rootKey), `### ${headings[report.status]}`, ""]
  const checkFailed = report.status === "error"
  lines.push(
    checkFailed
      ? "The check could not complete. See the workflow log for details."
      : `Checked **${report.pagesChecked} materialized page(s)**. Errors: **${total.error}**; warnings: **${total.warning}**.`,
  )
  if (!checkFailed && report.issues.length > 0) {
    appendFindingTable({ lines, report })
  }

  if (runUrl.length > 0) {
    lines.push("", `[View workflow run](${runUrl})`)
  }
  lines.push(
    "",
    "<sub>Checks materialized files only; this does not establish complete Wiki freshness or factual correctness.</sub>",
  )

  return join(lines, "\n")
}

export const commentEffect = Effect.fn("deliverWikiComment")(function* ({
  api,
  repository,
  number,
  token,
  body,
  markerText,
  create = true,
  request = fetch,
}: CommentOptions) {
  const base = `${api}/repos/${repository}`

  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  }

  const call = Effect.fn("githubCommentRequest")(({
    url,
    options,
    operation,
  }: {
    url: string
    options?: RequestInit
    operation?: "lookup" | "delivery"
  }) => {
    const response = Effect.tryPromise({
      try: () =>
        request(url, {
          ...options,
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        }),
      catch: commentFailure,
    })
    return operation === undefined
      ? response
      : Effect.filterOrFail(
          response,
          (result) => result.ok,
          (result) =>
            new CommentDeliveryError({
              message: `comment ${operation} failed (HTTP ${result.status})`,
            }),
        )
  })

  const me = yield* call({ url: `${api}/user` })

  const author = yield* Match.value(isTruthy(me.ok)).pipe(
    Match.when(true, () =>
      Effect.map(readCommentJson(me), (user) =>
        readProperty({ source: user, key: "login" }),
      ),
    ),
    Match.orElse(() => Effect.succeed("github-actions[bot]")),
  )

  const lookup = Effect.fn("findWikiComment")(function* () {
    for (let page = 1; page <= 100; page++) {
      const response = yield* call({
        url: `${base}/issues/${number}/comments?per_page=100&page=${page}`,
        operation: "lookup",
      })

      const comments = yield* readCommentJson(response)
      const marked = findMarkedComment({ comments, author, markerText })
      if (
        Option.isSome(marked) ||
        Number(readProperty({ source: comments, key: "length" })) < 100
      ) {
        return marked
      }
    }
    return yield* new CommentDeliveryError({
      message: "comment lookup exceeded pagination limit",
    })
  })

  const existing = yield* lookup()
  const delivery = Option.match(existing, {
    onSome: (comment) =>
      ({
        url: `${base}/issues/comments/${readProperty({ source: comment, key: "id" })}`,
        method: "PATCH",
        status: "updated",
      }) as const,
    onNone: () =>
      create
        ? ({
            url: `${base}/issues/${number}/comments`,
            method: "POST",
            status: "posted",
          } as const)
        : undefined,
  })

  return yield* delivery === undefined
    ? Effect.succeed("skipped")
    : Effect.as(
        call({
          url: delivery.url,
          operation: "delivery",
          options: {
            method: delivery.method,
            body: JSON.stringify({ body }),
          },
        }),
        delivery.status,
      )
})
