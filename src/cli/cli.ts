import * as NodeServices from "@effect/platform-node/NodeServices"
import { Data, Effect, Layer, Option } from "effect"
import {
  Argument,
  CliConfig,
  CliOutput,
  Command as EffectCommand,
  Flag,
} from "effect/cli"
import { parseJsonEffect } from "../shared/json.js"

type Command = "init" | "list" | "show" | "update" | "check" | "changes"
type Options = {
  "--json"?: boolean
  "--all"?: boolean
  "--root"?: string
  "--page"?: string
  "--since"?: string
}
type Parsed =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "command"; command: Command; opts: Options; positional: string[] }

type Finding = {
  code: string
  page?: string
  path?: string
  message?: string
  claimId?: string
  resource?: string
}
type InitResult = { created: string[]; updated: string[]; preserved: string[] }
type ChangesResult = {
  baseline: string
  shallow: boolean
  changes: { scope: string; status: string; from?: string; path?: string }[]
}
type ListResult = {
  pages: { page: string; sidecar: string; claims: number | null }[]
  issues: Finding[]
}
type ShowResult = {
  page: string
  sidecar: {
    pageVersion: string
    claims: {
      id: string
      statement: string
      evidence: { resource: string; version: string }[]
    }[]
  } | null
}
type CheckResult = {
  page?: string
  pagesChecked?: number
  status: string
  issues: Finding[]
}
type Summary = Record<string, string[]>

class CliArgumentError extends Data.TaggedError("CliArgumentError")<{
  message: string
}> {}

const usage = `Usage: opensmallwiki <command> [options]

Commands:
  init [path]     Create a minimal Wiki without overwriting files
  list            List materialized Wiki pages and Claims counts
  show            Show Claims for a page
  update          Apply JSON Claim decisions from stdin
  check           Check one page or all materialized pages
  changes         Report working-tree changes from a Git baseline

Options:
  --root DIR      Repository root (default: current directory)
  --page PAGE     Page path, e.g. /openwiki/guide.md
  --all           Check all materialized pages
  --since REV     Git baseline for changes
  --json          Output JSON instead of text
  --help          Show help
  --version       Show version`

export type CliServices = {
  cwd: string
  stdin: AsyncIterable<Uint8Array>
  init(path: string): Effect.Effect<unknown, unknown>
  changes(root: string, since: string): Effect.Effect<unknown, unknown>
  list(root: string): Effect.Effect<unknown, unknown>
  show(root: string, page: string): Effect.Effect<unknown, unknown>
  check(root: string, page: string): Effect.Effect<unknown, unknown>
  checkAll(root: string): Effect.Effect<unknown, unknown>
  update(
    root: string,
    page: string,
    input: unknown,
  ): Effect.Effect<{ result: unknown; summary: Summary }, unknown>
}

export const executeCommand = Effect.fn("executeWikiCommand")(function* (
  parsed: Extract<Parsed, { kind: "command" }>,
  services: CliServices,
) {
  const { command, opts, positional } = parsed
  const root = opts["--root"] ?? services.cwd
  const page = opts["--page"] ?? ""
  let result: unknown
  let summary: Summary | undefined
  if (command === "init") result = yield* services.init(positional[0] ?? ".")
  else if (command === "changes")
    result = yield* services.changes(root, opts["--since"] ?? "")
  else if (command === "list") result = yield* services.list(root)
  else if (command === "show") result = yield* services.show(root, page)
  else if (command === "check")
    result = yield* opts["--all"]
      ? services.checkAll(root)
      : services.check(root, page)
  else {
    const input = yield* Effect.tryPromise({
      try: async () => {
        const chunks: Uint8Array[] = []
        let size = 0
        for await (const chunk of services.stdin) {
          size += chunk.length
          if (size > 1024 * 1024) throw new Error("Input exceeds 1 MiB")
          chunks.push(chunk)
        }
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(Buffer.concat(chunks))
      },
      catch: (error) => error,
    })
    const decisions = yield* parseJsonEffect(input)
    const update = yield* services.update(root, page, decisions)
    result = update.result
    summary = update.summary
  }
  const reported = result as { status?: string; issues?: unknown[] }
  const exitCode =
    reported.status === "issues" ||
    (command === "list" && reported.issues?.length)
      ? 2
      : 0
  return { result, summary, exitCode }
})

// The callers own the command-specific result shape; formatting leaves the
// machine-readable JSON representation untouched.
export function formatOutput(
  command: Command,
  value: unknown,
  summary?: Summary,
): string {
  if (command === "init") {
    const result = value as InitResult
    return [
      ...result.created.map((p) => `Created ${p}`),
      ...result.updated.map((p) => `Updated ${p}`),
      ...result.preserved.map((p) => `Preserved ${p}`),
    ].join("\n")
  }
  if (command === "changes") {
    const result = value as ChangesResult
    return [
      `Baseline: ${result.baseline}`,
      `Shallow repository: ${result.shallow ? "yes" : "no"}`,
      ...result.changes.map(
        (item) =>
          `${item.scope} ${item.status} ${item.from ? `${item.from} -> ` : ""}${item.path ?? "(ignored destination)"}`,
      ),
    ].join("\n")
  }
  if (command === "list") {
    const result = value as ListResult
    return [
      `Materialized pages: ${result.pages.length}`,
      ...result.pages.map(
        (p) =>
          `${p.page}  ${p.sidecar}  ${p.claims === null ? "—" : `${p.claims} claims`}`,
      ),
      ...result.issues.map((i) =>
        `Issue: ${i.code} ${i.page ?? i.path ?? ""} ${i.message ?? ""}`.trim(),
      ),
    ].join("\n")
  }
  if (command === "show") {
    const result = value as ShowResult
    return result.sidecar
      ? [
          `Page: ${result.page}`,
          `Page version: ${result.sidecar.pageVersion}`,
          `Claims: ${result.sidecar.claims.length}`,
          ...result.sidecar.claims.flatMap((c) => [
            `- ${c.id}: ${c.statement}`,
            ...c.evidence.map((e) => `  ${e.resource} (${e.version})`),
          ]),
        ].join("\n")
      : `Page: ${result.page}\nNo Claims sidecar.`
  }
  if (command === "update") {
    const result = value as { page: string }
    return [
      `Updated ${result.page}`,
      ...Object.entries(summary ?? {}).map(
        ([key, ids]) =>
          `${key}: ${ids.length}${ids.length ? ` (${ids.join(", ")})` : ""}`,
      ),
    ].join("\n")
  }
  const result = value as CheckResult
  return [
    `${result.page ? `Page: ${result.page}` : `Materialized pages checked: ${result.pagesChecked}`}`,
    `Status: ${result.status}`,
    ...result.issues.map(
      (i) =>
        `- ${i.code}${i.page ? ` ${i.page}` : ""}${i.claimId ? ` claim=${i.claimId}` : ""}${i.resource ? ` ${i.resource}` : ""}${i.message ? `: ${i.message}` : ""}${i.path ? ` ${i.path}` : ""}`,
    ),
  ].join("\n")
}

const commands = ["init", "list", "show", "update", "check", "changes"] as const
const isCommand = (value: string | undefined): value is Command =>
  commands.some((command) => command === value)

// The legacy interface has stricter syntax and different diagnostic wording
// than Effect CLI. Normalize accepted tokens before delegating value parsing.
export const parseArguments = Effect.fn("parseArguments")(function* (
  argv: readonly string[],
): Effect.fn.Return<Parsed, CliArgumentError> {
  if (argv.length === 1 && argv[0] === "--version") return { kind: "version" }
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "--help"))
    return { kind: "help" }
  const [command, ...args] = argv
  if (!isCommand(command))
    return yield* new CliArgumentError({
      message: "Unknown command. Use --help.",
    })
  if (args.length === 1 && args[0] === "--help") return { kind: "help" }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === undefined) continue
    if (arg === "--json" || arg === "--all") {
      if (seen.has(arg))
        return yield* new CliArgumentError({
          message: `Duplicate option ${arg}`,
        })
      seen.add(arg)
      normalized.push(arg)
    } else if (arg === "--root" || arg === "--page" || arg === "--since") {
      const value = args[i + 1]
      if (seen.has(arg) || !value || value.startsWith("--"))
        return yield* new CliArgumentError({
          message: `Expected a value for ${arg}`,
        })
      seen.add(arg)
      normalized.push(`${arg}=${value}`)
      i++
    } else if (!arg.startsWith("-")) normalized.push(arg)
    else
      return yield* new CliArgumentError({ message: `Unknown option ${arg}` })
  }
  let parsed:
    | {
        json: boolean
        all: boolean
        root: Option.Option<string>
        page: Option.Option<string>
        since: Option.Option<string>
        positional: readonly string[]
      }
    | undefined
  const cli = EffectCommand.make(
    "opensmallwiki",
    {
      json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
      all: Flag.Boolean("all").pipe(Flag.withDefault(false)),
      root: Flag.String("root").pipe(Flag.optional),
      page: Flag.String("page").pipe(Flag.optional),
      since: Flag.String("since").pipe(Flag.optional),
      positional: Argument.variadic(Argument.String("path")),
    },
    (value) =>
      Effect.sync(() => {
        parsed = value
      }),
  )
  yield* EffectCommand.runWith(cli, { version: "0", renderErrors: false })(
    normalized,
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        CliConfig.layer({ builtIns: [] }),
        CliOutput.layerPresenter({ present: () => Effect.void }),
      ),
    ),
    Effect.mapError(() => new CliArgumentError({ message: "Invalid options" })),
  )
  if (!parsed)
    return yield* new CliArgumentError({ message: "Invalid options" })
  const opts: Options = {}
  if (parsed.json) opts["--json"] = true
  if (parsed.all) opts["--all"] = true
  if (Option.isSome(parsed.root)) opts["--root"] = parsed.root.value
  if (Option.isSome(parsed.page)) opts["--page"] = parsed.page.value
  if (Option.isSome(parsed.since)) opts["--since"] = parsed.since.value
  const positional = [...parsed.positional]
  if (command === "init") {
    if (
      positional.length > 1 ||
      opts["--root"] ||
      opts["--page"] ||
      opts["--all"] ||
      opts["--since"]
    )
      return yield* new CliArgumentError({
        message: "Usage: init [path] [--json]",
      })
  } else {
    if (
      positional.length ||
      (opts["--all"] && command !== "check") ||
      (opts["--page"] && !["show", "update", "check"].includes(command)) ||
      (opts["--since"] && command !== "changes")
    )
      return yield* new CliArgumentError({ message: "Invalid options" })
    if (["show", "update"].includes(command) && !opts["--page"])
      return yield* new CliArgumentError({ message: "Missing --page" })
    if (
      command === "check" &&
      Boolean(opts["--page"]) === Boolean(opts["--all"])
    )
      return yield* new CliArgumentError({
        message: "Specify exactly one of --page or --all",
      })
    if (command === "changes" && !opts["--since"])
      return yield* new CliArgumentError({ message: "Missing --since" })
  }
  return { kind: "command", command, opts, positional }
})

// Keep process and service wiring at the executable boundary. This function
// owns output and exit classification so those contracts can be tested without
// spawning a process.
export const cliEffect = Effect.fn("runWikiCli")(function* (
  argv: readonly string[],
  version: string,
  services: CliServices,
  output: { stdout(value: string): void; stderr(value: string): void },
) {
  const jsonMode = argv.includes("--json")
  return yield* Effect.gen(function* () {
    const parsed = yield* parseArguments(argv)
    if (parsed.kind === "version") {
      output.stdout(version)
      return 0
    }
    if (parsed.kind === "help") {
      output.stdout(usage)
      return 0
    }
    const { result, summary, exitCode } = yield* executeCommand(
      parsed,
      services,
    )
    yield* Effect.try({
      try: () =>
        output.stdout(
          jsonMode
            ? JSON.stringify(result)
            : formatOutput(parsed.command, result, summary),
        ),
      catch: (error) => error,
    })
    return exitCode
  }).pipe(
    Effect.catch((error) => {
      const candidate = error as { message?: string; code?: string }
      const message = candidate?.message ?? String(error)
      output.stderr(
        jsonMode
          ? JSON.stringify({ error: message, code: candidate?.code ?? "error" })
          : `Error: ${message}`,
      )
      return Effect.succeed(candidate?.code === "uncertain" ? 3 : 1)
    }),
  )
})

export const runCli = (
  argv: readonly string[],
  version: string,
  services: CliServices,
  output: { stdout(value: string): void; stderr(value: string): void },
) => Effect.runPromise(cliEffect(argv, version, services, output))
