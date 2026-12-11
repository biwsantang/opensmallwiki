import { hasOnlyKeys } from "@opensmallwiki/core/validation"
import { Effect, Match, pipe, Result, Schema } from "effect"
import { flatMap } from "effect/Array"
import { isUndefined } from "effect/Predicate"
import { fromEntries } from "effect/Record"
import { startsWith } from "effect/String"
import { CliArgumentError } from "./cli.errors.js"
import type { Command, Options, Parsed } from "./types/cli.types.js"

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

function readBooleanOption({
  args,
  index,
}: {
  args: ReadonlyArray<string | undefined>
  index: number
}) {
  let next = index + 1
  while (next < args.length && args[next] === undefined) {
    next++
  }
  const token = args[next]
  const explicit = token === undefined ? undefined : booleanValues.get(token)
  return {
    value: explicit ?? true,
    cursor: explicit === undefined ? index + 1 : next + 1,
  }
}

function parseOptions(args: ReadonlyArray<string | undefined>) {
  return Result.gen(function* () {
    const booleans = new Map<(typeof booleanOptions)[number], boolean>()
    const values = new Map<(typeof valueOptions)[number], string>()
    const positional: Array<string> = []

    for (let index = 0; index < args.length;) {
      index = yield* Match.value(args[index]).pipe(
        Match.when(isUndefined, () => Result.succeed(index + 1)),
        Match.when(isBooleanOption, (arg) =>
          Result.succeed(arg).pipe(
            Result.filterOrFail(
              (option) => !booleans.has(option),
              (option) =>
                CliArgumentError.make({
                  message: `Duplicate option ${option}`,
                }),
            ),
            Result.map((option) => {
              const { value, cursor } = readBooleanOption({ args, index })
              booleans.set(option, value)
              return cursor
            }),
          ),
        ),
        Match.when(isValueOption, (arg) =>
          Result.succeed(args[index + 1]).pipe(
            Result.filterOrFail(
              (value): value is string =>
                !values.has(arg) &&
                value !== undefined &&
                value !== "" &&
                !startsWith(value, "--"),
              () =>
                CliArgumentError.make({
                  message: `Expected a value for ${arg}`,
                }),
            ),
            Result.map((value) => {
              values.set(arg, value)
              return index + 2
            }),
          ),
        ),
        Match.when(startsWith("-"), (arg) =>
          Result.fail(
            CliArgumentError.make({ message: `Unknown option ${arg}` }),
          ),
        ),
        Match.orElse((arg) => {
          positional.push(arg)
          return Result.succeed(index + 1)
        }),
      )
    }

    const opts: Options = {
      ...fromEntries(
        flatMap(booleanOptions, (key) =>
          booleans.get(key) === true ? [[key, true] as const] : [],
        ),
      ),
      ...fromEntries(
        flatMap(valueOptions, (key) => {
          const value = values.get(key)
          return value === undefined ? [] : [[key, value] as const]
        }),
      ),
    }
    return { opts, positional }
  })
}

function validateCommandOptions({
  command,
  opts,
  positional,
}: Extract<Parsed, { kind: "command" }>) {
  const isInit = command === "init"
  return Result.succeed(command).pipe(
    Result.filterOrFail(
      () =>
        positional.length <= (isInit ? 1 : 0) &&
        hasOnlyKeys({ allowed: commandOptions[command] })(opts),
      () => (isInit ? "Usage: init [path] [--json]" : "Invalid options"),
    ),
    Result.flatMap((name) => {
      const hasPage = opts["--page"] !== undefined
      return Match.value(name).pipe(
        Match.whenOr("show", "update", () =>
          hasPage ? Result.void : Result.fail("Missing --page"),
        ),
        Match.when("check", () =>
          hasPage !== (opts["--all"] === true)
            ? Result.void
            : Result.fail("Specify exactly one of --page or --all"),
        ),
        Match.when("changes", () =>
          opts["--since"] !== undefined
            ? Result.void
            : Result.fail("Missing --since"),
        ),
        Match.whenOr("init", "list", () => Result.void),
        Match.exhaustive,
      )
    }),
    Result.mapError((message) => CliArgumentError.make({ message })),
  )
}

const parseCommandOptions = Effect.fn("parseCommandOptions")(function* ({
  command,
  args,
}: {
  command: Command
  args: ReadonlyArray<string | undefined>
}): Effect.fn.Return<Parsed, CliArgumentError> {
  const { opts, positional } = yield* Effect.fromResult(parseOptions(args))

  const result = {
    kind: "command",
    command,
    opts,
    positional,
  } satisfies Parsed
  yield* Effect.fromResult(validateCommandOptions(result))
  return result
})

export const parseArguments = Effect.fn("parseArguments")(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<Parsed, CliArgumentError> {
  return yield* Match.value(argv).pipe(
    Match.when(
      (args) => args.length === 1 && args[0] === "--version",
      () => Effect.succeed({ kind: "version" as const }),
    ),
    Match.when(
      (args) =>
        args.length === 0 || (args.length === 1 && args[0] === "--help"),
      () => Effect.succeed({ kind: "help" as const }),
    ),
    Match.orElse(([name, ...args]) =>
      pipe(
        Effect.filterOrFail(Effect.succeed(name), isCommand, () =>
          CliArgumentError.make({ message: "Unknown command. Use --help." }),
        ),
        Effect.flatMap((command) =>
          args.length === 1 && args[0] === "--help"
            ? Effect.succeed({ kind: "help" as const })
            : parseCommandOptions({ command, args }),
        ),
      ),
    ),
  )
})
