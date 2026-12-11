import type { Effect } from "effect/Effect"

export type Command = "init" | "list" | "show" | "update" | "check" | "changes"

export interface Options {
  "--json"?: boolean
  "--all"?: boolean
  "--root"?: string
  "--page"?: string
  "--since"?: string
}

export type Parsed =
  | { kind: "help" }
  | { kind: "version" }
  | {
      kind: "command"
      command: Command
      opts: Options
      positional: Array<string>
    }

interface Finding {
  code: string
  page?: string
  path?: string
  message?: string
  claimId?: string
  resource?: string
}

interface InitResult {
  created: Array<string>
  updated: Array<string>
  preserved: Array<string>
}

interface ChangesResult {
  baseline: string
  shallow: boolean
  changes: Array<{
    scope: string
    status: string
    from?: string
    path?: string
  }>
}

interface ListResult {
  pages: Array<{ page: string; sidecar: string; claims: number | null }>
  issues: Array<Finding>
}

interface ShowResult {
  page: string
  sidecar: {
    pageVersion: string
    claims: Array<{
      id: string
      statement: string
      evidence: Array<{ resource: string; version: string }>
    }>
  } | null
}

interface CheckResult {
  page?: string
  pagesChecked?: number
  status: string
  issues: Array<Finding>
}

export type Summary = Record<string, Array<string>>

export type CommandResult =
  | { command: "init"; value: InitResult }
  | { command: "changes"; value: ChangesResult }
  | { command: "list"; value: ListResult }
  | { command: "show"; value: ShowResult }
  | { command: "update"; value: { page: string } }
  | { command: "check"; value: CheckResult }

export interface CommandExecution {
  result: CommandResult["value"]
  output: CommandResult
  summary: Summary | undefined
  exitCode: number
}

export interface CliServices<CommandError = unknown> {
  cwd: string
  stdin: AsyncIterable<Uint8Array>
  init(path: string): Effect<InitResult, CommandError>
  changes(root: string, since: string): Effect<ChangesResult, CommandError>
  list(root: string): Effect<ListResult, CommandError>
  show(root: string, page: string): Effect<ShowResult, CommandError>
  check(root: string, page: string): Effect<CheckResult, CommandError>
  checkAll(root: string): Effect<CheckResult, CommandError>
  update(
    root: string,
    page: string,
    input: unknown,
  ): Effect<{ result: { page: string }; summary: Summary }, CommandError>
}

export interface CliOutputWriter<Version> {
  stdout(value: string | Version): void
  stderr(value: string): void
}
