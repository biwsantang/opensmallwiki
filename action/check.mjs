import { appendFile, readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { checkWiki } from "../src/check-wiki.js"
import { comment, counts, marker, render } from "./report.mjs"

const inside = (parent, path) => {
  const rel = relative(parent, path)
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}
let output, summary, workspace, selected, report
async function safeOutput(path, label) {
  if (!isAbsolute(path))
    throw new Error(`${label} must be an absolute path outside the workspace`)
  const candidate = await realpath(path)
  if (inside(workspace, candidate))
    throw new Error(`${label} must be outside the workspace`)
  const info = await stat(candidate)
  if (!info.isFile()) throw new Error(`${label} must be a regular file`)
  if (info.nlink !== 1) throw new Error(`${label} must not have hard links`)
  return candidate
}
try {
  workspace = await realpath(process.env.GITHUB_WORKSPACE)
  if (process.env.GITHUB_OUTPUT)
    output = await safeOutput(process.env.GITHUB_OUTPUT, "output")
  if (process.env.GITHUB_STEP_SUMMARY)
    summary = await safeOutput(process.env.GITHUB_STEP_SUMMARY, "summary")
  const failOn = process.env.INPUT_FAIL_ON || "warning"
  const commentEnabled = process.env.INPUT_COMMENT || "false"
  const commentOn = process.env.INPUT_COMMENT_ON || "issues"
  if (!["warning", "error", "none"].includes(failOn))
    throw new Error("fail-on must be warning, error, or none")
  if (!["true", "false"].includes(commentEnabled))
    throw new Error("comment must be true or false")
  if (!["issues", "always"].includes(commentOn))
    throw new Error("comment-on must be issues or always")
  selected = await realpath(resolve(workspace, process.env.INPUT_ROOT || "."))
  if (!inside(workspace, selected))
    throw new Error("root must be inside the GitHub workspace")
  report = await checkWiki(selected)
} catch (error) {
  console.error(`Wiki check error: ${error.message}`)
  report = { status: "error", pagesChecked: 0, issues: [] }
}

const rootKey =
  selected && workspace
    ? relative(workspace, selected) || "."
    : process.env.INPUT_ROOT || "."
const runUrl =
  /^https:\/\/github\.com$/u.test(process.env.GITHUB_SERVER_URL || "") &&
  /^[\w.-]+\/[\w.-]+$/u.test(process.env.GITHUB_REPOSITORY || "") &&
  /^\d+$/u.test(process.env.GITHUB_RUN_ID || "")
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : ""
const body = render(report, rootKey, runUrl)
let commentStatus = "skipped"
if (summary) {
  try {
    await appendFile(summary, `${body}\n`)
  } catch (error) {
    console.error(`Cannot write job summary: ${error.message}`)
  }
}
if (
  process.env.INPUT_COMMENT === "true" &&
  process.env.GITHUB_EVENT_NAME === "pull_request"
) {
  try {
    const event = JSON.parse(
      await readFile(process.env.GITHUB_EVENT_PATH, "utf8"),
    )
    const number = event.pull_request?.number ?? event.number
    const repository = process.env.GITHUB_REPOSITORY
    const api = process.env.GITHUB_API_URL || "https://api.github.com"
    const parsed = new URL(api)
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      throw new Error("invalid GitHub API URL")
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      !/^[\w.-]+\/[\w.-]+$/u.test(repository || "")
    )
      throw new Error("invalid pull request context")
    if (!process.env.INPUT_GITHUB_TOKEN)
      throw new Error("GitHub token is missing")
    commentStatus = await comment({
      api: api.replace(/\/$/u, ""),
      repository,
      number,
      token: process.env.INPUT_GITHUB_TOKEN,
      body,
      markerText: marker(rootKey),
      create:
        process.env.INPUT_COMMENT_ON === "always" ||
        ["issues", "error"].includes(report.status),
    })
  } catch (error) {
    commentStatus = "failed"
    console.error(
      `::warning::OpenSmallWiki could not post the PR comment: ${String(error.message).replace(/[\r\n]/gu, " ")}`,
    )
  }
}
console.log(JSON.stringify(report))
const totals = counts(report)
if (output) {
  try {
    await appendFile(
      output,
      `status=${report.status}\npages-checked=${report.pagesChecked}\nerror-count=${totals.error}\nwarning-count=${totals.warning}\ncomment-status=${commentStatus}\n`,
    )
  } catch (error) {
    console.error(`Cannot write Action output: ${error.message}`)
    process.exitCode = 1
  }
}
if (
  report.status === "error" ||
  ((process.env.INPUT_FAIL_ON || "warning") === "warning" &&
    report.issues.length) ||
  ((process.env.INPUT_FAIL_ON || "warning") === "error" && totals.error)
) {
  process.exitCode = 1
}
