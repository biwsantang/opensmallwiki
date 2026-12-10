import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { promisify } from "node:util"
import { Effect } from "effect"

type Ignore = { ignores(path: string): boolean }
type Change = {
  scope: "committed" | "staged" | "unstaged" | "untracked"
  status: string
  path?: string
  from?: string
}

const execute = promisify(execFile)
const git = (root: string, args: string[]) =>
  Effect.tryPromise({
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
    catch: (error) => error,
  })

const resolvePath = (path: string) =>
  Effect.tryPromise({ try: () => realpath(path), catch: (error) => error })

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
    return yield* Effect.fail(new Error("A valid --since revision is required"))
  const root = yield* resolvePath(rootInput)
  const top = (yield* git(root, ["rev-parse", "--show-toplevel"])).trim()
  if ((yield* resolvePath(top)) !== root)
    return yield* Effect.fail(
      new Error("--root must be the Git repository root"),
    )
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
    catch: (error) => error,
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
        return yield* Effect.fail(new Error("Invalid Git diff output"))
      const from = fields[i++]
      if (from === undefined)
        return yield* Effect.fail(new Error("Invalid Git diff output"))
      if (/^[RC]/u.test(status)) {
        if (i >= fields.length)
          return yield* Effect.fail(new Error("Invalid Git rename output"))
        const path = fields[i++]
        if (path === undefined)
          return yield* Effect.fail(new Error("Invalid Git rename output"))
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

// Temporary interop boundary until the CLI itself runs in Effect.
export async function runChanges(
  root: string,
  baseline: string,
  loadIgnore: (root: string) => Promise<Ignore>,
) {
  const result = await Effect.runPromise(
    changesEffect(root, baseline, loadIgnore).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  )
  if (!result.ok) throw result.error
  return result.value
}
