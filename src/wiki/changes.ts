import { Effect, FileSystem, Result } from "effect"
import { flatMap, flatten } from "effect/Array"
import { replace, split, startsWith, trim } from "effect/String"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { decodeUtf8 } from "../shared/utf8.js"
import { containsAsciiControl } from "../shared/validation.js"
import { ChangesError } from "./wiki.errors.js"
import type {
  TrackedScope,
  WikiChange,
  WikiIgnore,
} from "../types/wiki.types.js"

const execute = promisify(execFile)

const git = Effect.fn("git")(function* ({
  root,
  args,
}: {
  root: string
  args: ReadonlyArray<string>
}) {
  const { stdout } = yield* Effect.tryPromise({
    try: () =>
      execute("git", ["--no-optional-locks", ...args], {
        cwd: root,
        encoding: "buffer",
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
        },
      }),
    catch: (cause) => cause,
  })
  return yield* Effect.try({
    try: () => decodeUtf8({ bytes: stdout, bom: "strip" }),
    catch: (cause) => cause,
  })
})

const parseTrackedChanges = ({
  raw,
  scope,
  ignore,
}: {
  raw: string
  scope: TrackedScope
  ignore: WikiIgnore
}): Result.Result<Array<WikiChange>, ChangesError> => {
  const fields = raw === "" ? [] : split(replace(raw, /\0$/u, ""), "\0")
  const changes: Array<WikiChange> = []
  const cursor = fields.values()
  for (const status of cursor) {
    const from = cursor.next().value
    if (status === "" || from === undefined) {
      return Result.fail(
        ChangesError.make({ message: "Invalid Git diff output" }),
      )
    }

    if (!/^[RC]/u.test(status)) {
      if (!ignore.ignores(from)) {
        changes.push({ scope, status, path: from })
      }
      continue
    }

    const path = cursor.next().value
    if (path === undefined) {
      return Result.fail(
        ChangesError.make({ message: "Invalid Git rename output" }),
      )
    }

    if (ignore.ignores(path) && ignore.ignores(from)) {
      continue
    }

    const change: WikiChange = { scope, status }
    if (!ignore.ignores(from)) {
      change.from = from
    }
    if (!ignore.ignores(path)) {
      change.path = path
    }
    changes.push(change)
  }
  return Result.succeed(changes)
}

export const changesEffect = Effect.fn("changes")(function* ({
  root: rootInput,
  baseline,
  loadIgnore,
}: {
  root: string
  baseline: string
  loadIgnore: (root: string) => Promise<WikiIgnore>
}) {
  yield* Effect.succeed(baseline).pipe(
    Effect.filterOrFail(
      (revision) =>
        revision.length > 0 &&
        !startsWith(revision, "-") &&
        !containsAsciiControl(revision),
      () =>
        ChangesError.make({ message: "A valid --since revision is required" }),
    ),
  )
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(rootInput)
  const top = yield* Effect.map(
    git({ root, args: ["rev-parse", "--show-toplevel"] }),
    trim,
  )
  yield* fs.realPath(top).pipe(
    Effect.filterOrFail(
      (topLevel) => topLevel === root,
      () =>
        ChangesError.make({
          message: "--root must be the Git repository root",
        }),
    ),
  )

  const commit = yield* Effect.map(
    git({ root, args: ["rev-parse", "--verify", `${baseline}^{commit}`] }),
    trim,
  )
  const shallow = yield* Effect.map(
    git({ root, args: ["rev-parse", "--is-shallow-repository"] }),
    (value) => trim(value) === "true",
  )

  const ignore = yield* Effect.tryPromise({
    try: () => loadIgnore(root),
    catch: (cause) => cause,
  })

  const diffs = [
    { scope: "committed", args: [commit, "HEAD"] },
    { scope: "staged", args: ["--cached"] },
    { scope: "unstaged", args: [] },
  ] as const

  const tracked = yield* Effect.forEach(
    diffs,
    Effect.fnUntraced(function* ({ scope, args }) {
      const raw = yield* git({
        root,
        args: ["diff", "--name-status", "-z", "--find-renames", ...args, "--"],
      })
      return yield* Effect.fromResult(
        parseTrackedChanges({ raw, scope, ignore }),
      )
    }),
    { concurrency: 1 },
  )
  const untracked = yield* git({
    root,
    args: ["ls-files", "--others", "--exclude-standard", "-z"],
  })
  const untrackedFiles = flatMap(
    split(untracked, "\0"),
    (path): Array<WikiChange> =>
      path.length > 0 && !ignore.ignores(path)
        ? [{ scope: "untracked", status: "?", path }]
        : [],
  )

  return {
    baseline: commit,
    shallow,
    scope: "working-tree" as const,
    changes: [...flatten(tracked), ...untrackedFiles],
  }
})
