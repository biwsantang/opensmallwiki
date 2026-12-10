import { createHash } from "node:crypto"
import { Data, Effect } from "effect"
import { originalPlatformError } from "../shared/platform-error.js"

class CommentDeliveryError extends Data.TaggedError("CommentDeliveryError")<{
  message: string
  cause?: unknown
}> {}

const commentFailure = (cause: unknown) => {
  const original = originalPlatformError(cause)
  return new CommentDeliveryError({
    message: original instanceof Error ? original.message : String(original),
    cause,
  })
}

type Finding = {
  code: string
  page?: string
  path?: string
  resource?: string
  message?: string
}
type Report = {
  status: "ok" | "empty" | "issues" | "error"
  pagesChecked: number
  issues: Finding[]
}
type CommentOptions = {
  api: string
  repository: string
  number: number
  token: string
  body: string
  markerText: string
  create?: boolean
  request?: typeof fetch
}

const warnings = new Set([
  "page_changed",
  "evidence_changed",
  "evidence_unresolved",
  "orphan_sidecar",
])
const severity = (code: string) => (warnings.has(code) ? "warning" : "error")

export function counts(report: Report) {
  const warning = report.issues.filter(
    (issue) => severity(issue.code) === "warning",
  ).length
  return { warning, error: report.issues.length - warning }
}

function inert(value: unknown) {
  return String(value ?? "")
    .replace(/[\r\n]+/gu, " ")
    .replace(/[&<>\u0060|@[\]*_]/gu, (char) => `&#${char.codePointAt(0)};`)
    .replace(/:\/\//gu, ":&#47;&#47;")
    .replace(/www\./giu, "www&#46;")
}

export function marker(root: string) {
  return `<!-- opensmallwiki:${createHash("sha256").update(root).digest("hex").slice(0, 24)} -->`
}

export function render(report: Report, root: string, runUrl = "") {
  const total = counts(report)
  const headings = {
    ok: "✅ OpenSmallWiki: no issues detected",
    empty: "ℹ️ OpenSmallWiki: no pages to check",
    issues: `⚠️ OpenSmallWiki: ${report.issues.length} issue(s) found`,
    error: "❌ OpenSmallWiki: check failed",
  }
  const lines = [marker(root), `### ${headings[report.status]}`, ""]
  if (report.status === "error")
    lines.push(
      "The check could not complete. See the workflow log for details.",
    )
  else {
    lines.push(
      `Checked **${report.pagesChecked} materialized page(s)**. Errors: **${total.error}**; warnings: **${total.warning}**.`,
    )
    if (report.issues.length) {
      lines.push(
        "",
        "| Severity | Page or path | Issue | Details |",
        "| --- | --- | --- | --- |",
      )
      let shown = 0
      for (const issue of report.issues.slice(0, 50)) {
        const row = `| ${severity(issue.code)} | ${inert(String(issue.page || issue.path || "—").slice(0, 300))} | ${inert(String(issue.code).slice(0, 100))} | ${inert(String(issue.resource || issue.message || "—").slice(0, 300))} |`
        if (Buffer.byteLength([...lines, row].join("\n")) > 45000) break
        lines.push(row)
        shown++
      }
      if (report.issues.length > shown)
        lines.push(
          "",
          `${report.issues.length - shown} more finding(s); see the workflow log.`,
        )
    }
  }
  if (runUrl) lines.push("", `[View workflow run](${runUrl})`)
  lines.push(
    "",
    "<sub>Checks materialized files only; this does not establish complete Wiki freshness or factual correctness.</sub>",
  )
  return lines.join("\n")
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
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  }
  const call = Effect.fn("githubCommentRequest")(function* (
    url: string,
    options: RequestInit = {},
  ) {
    return yield* Effect.tryPromise({
      try: () =>
        request(url, {
          ...options,
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        }),
      catch: commentFailure,
    })
  })
  const base = `${api}/repos/${repository}`
  let author = "github-actions[bot]"
  const me = yield* call(`${api}/user`)
  if (me.ok)
    author = (yield* Effect.tryPromise({
      try: async () => (await me.json()) as { login: string },
      catch: commentFailure,
    })).login
  let existing: { id: number } | undefined
  for (let page = 1; page <= 100; page++) {
    const response = yield* call(
      `${base}/issues/${number}/comments?per_page=100&page=${page}`,
    )
    if (!response.ok)
      return yield* new CommentDeliveryError({
        message: `comment lookup failed (HTTP ${response.status})`,
      })
    const comments = yield* Effect.tryPromise({
      try: async () =>
        (await response.json()) as {
          id: number
          user?: { login?: string }
          body?: string
        }[],
      catch: commentFailure,
    })
    existing = comments.find(
      (item) => item.user?.login === author && item.body?.includes(markerText),
    )
    if (existing || comments.length < 100) break
    if (page === 100)
      return yield* new CommentDeliveryError({
        message: "comment lookup exceeded pagination limit",
      })
  }
  if (!existing && !create) return "skipped"
  const endpoint = existing
    ? `${base}/issues/comments/${existing.id}`
    : `${base}/issues/${number}/comments`
  const result = yield* call(endpoint, {
    method: existing ? "PATCH" : "POST",
    body: JSON.stringify({ body }),
  })
  if (!result.ok)
    return yield* new CommentDeliveryError({
      message: `comment delivery failed (HTTP ${result.status})`,
    })
  return existing ? "updated" : "posted"
})
