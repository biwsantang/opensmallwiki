import { Effect, Match, Result } from "effect"
import { contains } from "effect/Array"
import { isNullish, isTruthy } from "effect/Predicate"
import { parseJsonEffect } from "../shared/json.js"
import { readProperty } from "../shared/property.js"
import { decodeUtf8 } from "../shared/utf8.js"
import { parseArguments } from "./arguments.js"
import { CliInputLimitError } from "./cli.errors.js"
import { formatOutput, usage } from "./output.js"
import type {
  CliOutputWriter,
  CliServices,
  CommandExecution,
  CommandResult,
  Parsed,
  Summary,
} from "../types/cli.types.js"

export type { CliServices } from "../types/cli.types.js"
export { parseArguments } from "./arguments.js"
export { formatOutput } from "./output.js"

function reportFailure({
  error,
  jsonMode,
  output,
}: {
  error: unknown
  jsonMode: boolean
  output: Pick<CliOutputWriter<never>, "stderr">
}) {
  const message =
    (isNullish(error)
      ? undefined
      : readProperty({ source: error, key: "message" })) ?? String(error)
  const readCode = () =>
    isNullish(error) ? undefined : readProperty({ source: error, key: "code" })
  output.stderr(
    jsonMode
      ? JSON.stringify({ error: message, code: readCode() ?? "error" })
      : `Error: ${message}`,
  )

  return readCode() === "uncertain" ? 3 : 1
}

function writeCommandResult({
  execution,
  jsonMode,
  output,
}: {
  execution: CommandExecution
  jsonMode: boolean
  output: CliOutputWriter<never>
}) {
  const printed = Result.try(() =>
    output.stdout(
      jsonMode
        ? JSON.stringify(execution.result)
        : formatOutput(execution.output, execution.summary),
    ),
  )
  return Result.match(printed, {
    onSuccess: () => execution.exitCode,
    onFailure: (error) => reportFailure({ error, jsonMode, output }),
  })
}

function readUpdateInput(services: Pick<CliServices, "stdin">) {
  return Effect.tryPromise({
    try: async () => {
      const chunks: Array<Uint8Array> = []
      let size = 0
      for await (const chunk of services.stdin) {
        size += chunk.length
        if (size > 1024 * 1024) {
          throw CliInputLimitError.make({ message: "Input exceeds 1 MiB" })
        }
        chunks.push(chunk)
      }

      return decodeUtf8({ bytes: Buffer.concat(chunks), bom: "preserve" })
    },
    catch: (error) => error,
  })
}

export const executeCommand = Effect.fn("executeWikiCommand")(function* (
  parsed: Extract<Parsed, { kind: "command" }>,
  services: CliServices,
) {
  const { command, opts, positional } = parsed
  const root = opts["--root"] ?? services.cwd
  const page = opts["--page"] ?? ""
  const dispatched: { output: CommandResult; summary?: Summary } =
    yield* Match.value(command).pipe(
      Match.when("init", (kind) =>
        Effect.map(services.init(positional[0] ?? "."), (value) => ({
          output: { command: kind, value },
        })),
      ),
      Match.when("changes", (kind) =>
        Effect.map(services.changes(root, opts["--since"] ?? ""), (value) => ({
          output: { command: kind, value },
        })),
      ),
      Match.when("list", (kind) =>
        Effect.map(services.list(root), (value) => ({
          output: { command: kind, value },
        })),
      ),
      Match.when("show", (kind) =>
        Effect.map(services.show(root, page), (value) => ({
          output: { command: kind, value },
        })),
      ),
      Match.when("check", (kind) => {
        const checked = (
          value: Extract<CommandResult, { command: "check" }>["value"],
        ) => ({
          output: { command: kind, value },
        })
        return isTruthy(opts["--all"])
          ? Effect.map(services.checkAll(root), checked)
          : Effect.map(services.check(root, page), checked)
      }),
      Match.when("update", (kind) =>
        Effect.gen(function* () {
          const input = yield* readUpdateInput(services)
          const decisions = yield* parseJsonEffect(input)
          const { result: value, summary } = yield* services.update(
            root,
            page,
            decisions,
          )
          return { output: { command: kind, value }, summary }
        }),
      ),
      Match.exhaustive,
    )

  const { output, summary } = dispatched
  const result = output.value

  const exitCode =
    ("status" in result && result.status === "issues") ||
    (command === "list" && "issues" in result && isTruthy(result.issues.length))
      ? 2
      : 0

  return { result, output, summary, exitCode }
})

export const cliEffect = Effect.fn("runWikiCli")(function* <Version>(
  argv: ReadonlyArray<string>,
  version: Version,
  services: CliServices,
  output: CliOutputWriter<Version>,
) {
  const jsonMode = contains(argv, "--json")
  const program = Effect.gen(function* () {
    const parsed = yield* parseArguments(argv)
    return yield* Match.value(parsed).pipe(
      Match.discriminatorsExhaustive("kind")({
        version: () =>
          Effect.sync(() => {
            output.stdout(version)
            return 0 as const
          }),
        help: () =>
          Effect.sync(() => {
            output.stdout(usage)
            return 0 as const
          }),
        command: (command) =>
          Effect.map(executeCommand(command, services), (execution) =>
            writeCommandResult({ execution, jsonMode, output }),
          ),
      }),
    )
  })
  return yield* Effect.match(program, {
    onFailure: (error) => reportFailure({ error, jsonMode, output }),
    onSuccess: (exitCode) => exitCode,
  })
})
