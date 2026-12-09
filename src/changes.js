import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { promisify } from "node:util"
import { OpenWikiIgnore } from "./vendor/openwiki/ignore.js"

const execute = promisify(execFile)
async function git(root, args) {
  const { stdout } = await execute("git", ["--no-optional-locks", ...args], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  })
  return new TextDecoder("utf-8", { fatal: true }).decode(stdout)
}

// A change report is an observation, not a claim of completeness or freshness.
export async function changes(rootInput, baseline) {
  if (
    !baseline ||
    baseline.startsWith("-") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters in Git revisions.
    /[\u0000-\u001f\u007f]/u.test(baseline)
  )
    throw new Error("A valid --since revision is required")
  const root = await realpath(rootInput)
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trim()
  if ((await realpath(top)) !== root)
    throw new Error("--root must be the Git repository root")
  const commit = (
    await git(root, ["rev-parse", "--verify", `${baseline}^{commit}`])
  ).trim()
  const shallow =
    (await git(root, ["rev-parse", "--is-shallow-repository"])).trim() ===
    "true"
  const ignore = await OpenWikiIgnore.load(root)
  const files = []
  for (const [scope, args] of [
    ["committed", [commit, "HEAD"]],
    ["staged", ["--cached"]],
    ["unstaged", []],
  ]) {
    const raw = await git(root, [
      "diff",
      "--name-status",
      "-z",
      "--find-renames",
      ...args,
      "--",
    ])
    const fields = raw.split("\0")
    if (fields.at(-1) === "") fields.pop()
    for (let i = 0; i < fields.length; ) {
      const status = fields[i++]
      if (!status || i >= fields.length)
        throw new Error("Invalid Git diff output")
      const from = fields[i++]
      if (/^[RC]/u.test(status)) {
        if (i >= fields.length) throw new Error("Invalid Git rename output")
        const path = fields[i++]
        if (!ignore.ignores(path) || !ignore.ignores(from))
          files.push({
            scope,
            status,
            ...(ignore.ignores(from) ? {} : { from }),
            ...(ignore.ignores(path) ? {} : { path }),
          })
      } else if (!ignore.ignores(from))
        files.push({ scope, status, path: from })
    }
  }
  const untracked = await git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
  for (const path of untracked.split("\0").filter(Boolean))
    if (!ignore.ignores(path))
      files.push({ scope: "untracked", status: "?", path })
  return { baseline: commit, shallow, scope: "working-tree", changes: files }
}
