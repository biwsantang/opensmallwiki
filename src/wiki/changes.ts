import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Data, Effect, FileSystem } from "effect"

type Ignore = { ignores(path: string): boolean }
type Change = {
  scope: "committed" | "staged" | "unstaged" | "untracked"
  status: string
  path?: string
  from?: string
}

class ChangesError extends Data.TaggedError("ChangesError")<{
  message: string
}> {}

class ChangesExternalError extends Data.TaggedError("ChangesExternalError")<{
  cause: unknown
}> {}

// Preserve the original host error at the CLI boundary, including errno codes.
export const originalChangesError = (error: unknown): unknown =>
  error instanceof ChangesExternalError ? error.cause : error

const execute = promisify(execFile)
const git = Effect.fn("git")(function* (root: string, args: string[]) {
  return yield* Effect.tryPromise({
    try: async () => {
      const { stdout } = await execute(
        "git",
        ["--no-optional-locks", ...args],
        {
          cwd: root,
          encoding: "buffer",
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_OPTIONAL_LOCKS: "0",
            GIT_TERMINAL_PROMPT: "0",
          },
        },
      )
      return new TextDecoder("utf-8", { fatal: true }).decode(stdout)
    },
    catch: (cause) => new ChangesExternalError({ cause }),
  })
})

// Reports observations, not a claim of complete coverage or freshness.
export const changesEffect = Effect.fn("changes")(function* (
  rootInput: string,
  baseline: string,
  loadIgnore: (root: string) => Promise<Ignore>,
) {
  if (
    !baseline ||
    baseline.startsWith("-") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Git revisions must not contain controls.
    /[\u0000-\u001f\u007f]/u.test(baseline)
  )
    return yield* new ChangesError({
      message: "A valid --since revision is required",
    })
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(rootInput)
  const top = (yield* git(root, ["rev-parse", "--show-toplevel"])).trim()
  if ((yield* fs.realPath(top)) !== root)
    return yield* new ChangesError({
      message: "--root must be the Git repository root",
    })
  const commit = (yield* git(root, [
    "rev-parse",
    "--verify",
    `${baseline}^{commit}`,
  ])).trim()
  const shallow =
    (yield* git(root, ["rev-parse", "--is-shallow-repository"])).trim() ===
    "true"
  const ignore = yield* Effect.tryPromise({
    try: () => loadIgnore(root),
    catch: (cause) => new ChangesExternalError({ cause }),
  })
  const files: Change[] = []
  const scopes = [
    ["committed", [commit, "HEAD"]],
    ["staged", ["--cached"]],
    ["unstaged", []],
  ] as const
  for (const [scope, args] of scopes) {
    const raw = yield* git(root, [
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
        return yield* new ChangesError({ message: "Invalid Git diff output" })
      const from = fields[i++]
      if (from === undefined)
        return yield* new ChangesError({ message: "Invalid Git diff output" })
      if (/^[RC]/u.test(status)) {
        if (i >= fields.length)
          return yield* new ChangesError({
            message: "Invalid Git rename output",
          })
        const path = fields[i++]
        if (path === undefined)
          return yield* new ChangesError({
            message: "Invalid Git rename output",
          })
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
  const untracked = yield* git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
  for (const path of untracked.split("\0").filter(Boolean))
    if (!ignore.ignores(path))
      files.push({ scope: "untracked", status: "?", path })
  return {
    baseline: commit,
    shallow,
    scope: "working-tree" as const,
    changes: files,
  }
})
