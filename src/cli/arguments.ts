import { Effect, Match, Result, Schema } from "effect"
import { startsWith } from "effect/String"
import { hasOnlyKeys } from "../shared/validation.js"
import { CliArgumentError } from "./cli.errors.js"
import type { Command, Options, Parsed } from "../types/cli.types.js"

const commands = [
  "init",
  "list",
  "show",
  "update",
  "check",
  "changes",
] as const satisfies ReadonlyArray<Command>
const booleanOptions = ["--json", "--all"] as const
const valueOptions = ["--root", "--page", "--since"] as const
const rootOptions = ["--json", "--root"] as const
const pageOptions = [...rootOptions, "--page"] as const
const commandOptions = {
  init: ["--json"],
  list: rootOptions,
  show: pageOptions,
  update: pageOptions,
  check: [...pageOptions, "--all"],
  changes: [...rootOptions, "--since"],
} satisfies Record<Command, ReadonlyArray<keyof Options>>

const isCommand = Schema.is(Schema.Literals(commands))
const isBooleanOption = Schema.is(Schema.Literals(booleanOptions))
const isValueOption = Schema.is(Schema.Literals(valueOptions))
const booleanValues = new Map<string, boolean>([
  ["true", true],
  ["yes", true],
  ["on", true],
  ["1", true],
  ["y", true],
  ["false", false],
  ["no", false],
  ["off", false],
  ["0", false],
  ["n", false],
])

function parseOptions(args: ReadonlyArray<string | undefined>) {
  const booleans = new Map<(typeof booleanOptions)[number], boolean>()
  const values = new Map<(typeof valueOptions)[number], string>()
  const positional: Array<string> = []

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]

    if (arg === undefined) {
      continue
    }

    if (isBooleanOption(arg)) {
      if (booleans.has(arg)) {
        return Result.fail(
          CliArgumentError.make({ message: `Duplicate option ${arg}` }),
        )
      }
      let next = index + 1
      while (next < args.length && args[next] === undefined) {
        next++
      }
      const token = args[next]
      const explicit =
        token === undefined ? undefined : booleanValues.get(token)
      booleans.set(arg, explicit ?? true)
      index = explicit === undefined ? index : next
      continue
    }
    if (isValueOption(arg)) {
      const value = args[index + 1]
      if (
        values.has(arg) ||
        value === undefined ||
        value === "" ||
        startsWith(value, "--")
      ) {
        return Result.fail(
          CliArgumentError.make({ message: `Expected a value for ${arg}` }),
        )
      }
      values.set(arg, value)
      index++
      continue
    }
    if (startsWith(arg, "-")) {
      return Result.fail(
        CliArgumentError.make({ message: `Unknown option ${arg}` }),
      )
    }
    positional.push(arg)
  }

  const opts: Options = {}
  for (const key of booleanOptions) {
    if (booleans.get(key) === true) {
      opts[key] = true
    }
  }
  for (const key of valueOptions) {
    const value = values.get(key)
    if (value !== undefined) {
      opts[key] = value
    }
  }
  return Result.succeed({ opts, positional })
}

function invalidOptions({
  command,
  opts,
  positional,
}: Extract<Parsed, { kind: "command" }>) {
  const isInit = command === "init"
  if (
    positional.length > (isInit ? 1 : 0) ||
    !hasOnlyKeys(opts, commandOptions[command])
  ) {
    return isInit ? "Usage: init [path] [--json]" : "Invalid options"
  }

  const page = opts["--page"] !== undefined
  return Match.value(command).pipe(
    Match.whenOr("show", "update", () => (page ? undefined : "Missing --page")),
    Match.when("check", () =>
      page === (opts["--all"] === true)
        ? "Specify exactly one of --page or --all"
        : undefined,
    ),
    Match.when("changes", () =>
      opts["--since"] === undefined ? "Missing --since" : undefined,
    ),
    Match.whenOr("init", "list", () => undefined),
    Match.exhaustive,
  )
}

export const parseArguments = Effect.fn("parseArguments")(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<Parsed, CliArgumentError> {
  if (argv.length === 1 && argv[0] === "--version") {
    return { kind: "version" }
  }

  if (argv.length === 0 || (argv.length === 1 && argv[0] === "--help")) {
    return { kind: "help" }
  }

  const [command, ...args] = argv

  if (!isCommand(command)) {
    return yield* CliArgumentError.make({
      message: "Unknown command. Use --help.",
    })
  }

  if (args.length === 1 && args[0] === "--help") {
    return { kind: "help" }
  }

  const { opts, positional } = yield* Effect.fromResult(parseOptions(args))

  const result = {
    kind: "command",
    command,
    opts,
    positional,
  } satisfies Parsed
  const message = invalidOptions(result)
  return message === undefined
    ? result
    : yield* CliArgumentError.make({ message })
})
