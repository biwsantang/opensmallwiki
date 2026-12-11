import { assert, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { toEntries } from "effect/Record"
import { vi } from "vitest"
import { errorMessage } from "../../shared/platform-error.js"
import { CliInputLimitError } from "../cli.errors.js"
import {
  cliEffect,
  executeCommand,
  formatOutput,
  parseArguments,
} from "../cli.js"
import type { CliServices } from "../cli.js"

const defaultServices = {
  cwd: ".",
  init: () => Effect.succeed({ created: [], updated: [], preserved: [] }),
  changes: () => Effect.succeed({ baseline: "", shallow: false, changes: [] }),
  list: () => Effect.succeed({ pages: [], issues: [] }),
  show: () => Effect.succeed({ page: "", sidecar: null }),
  check: () => Effect.succeed({ status: "ok", issues: [] }),
  checkAll: () => Effect.succeed({ status: "ok", issues: [] }),
} satisfies Omit<CliServices<never>, "stdin" | "update">

async function* commandInput(...chunks: Array<Uint8Array>) {
  yield* chunks
}

it.effect(
  "routes JSON errors and uncertain writes to the existing exit codes",
  () =>
    Effect.gen(function* () {
      const output: Array<string> = []
      const errors: Array<string> = []
      const writer = {
        stdout: (value: string) => output.push(value),
        stderr: (value: string) => errors.push(value),
      }
      const services = {
        ...defaultServices,
        stdin: commandInput(Buffer.from("{}")),
        update: () =>
          Effect.fail(
            Object.assign(new Error("inspect both files"), {
              code: "uncertain",
            }),
          ),
      }
      const missingPageExit = yield* cliEffect(
        ["show", "--json"],
        "0.1.0",
        services,
        writer,
      )
      assert.strictEqual(missingPageExit, 1)
      assert.strictEqual(errors[0], '{"error":"Missing --page","code":"error"}')
      const uncertainExit = yield* cliEffect(
        ["update", "--page", "/openwiki/a.md", "--json"],
        "0.1.0",
        services,
        writer,
      )
      assert.strictEqual(uncertainExit, 3)
      assert.strictEqual(
        errors[1],
        '{"error":"inspect both files","code":"uncertain"}',
      )
      assert.deepStrictEqual(output, [])

      let reads = 0
      const thrown = {
        get message() {
          reads++
          return "output failed"
        },
      }
      const outputFailureExit = yield* cliEffect(["list"], "0.1.0", services, {
        stdout: () => {
          throw thrown
        },
        stderr: (value) => errors.push(value),
      })
      assert.strictEqual(outputFailureExit, 1)
      assert.strictEqual(errors[2], "Error: output failed")
      assert.strictEqual(reads, 1)

      for (const [cause, expected, exit] of [
        [null, '{"error":"null","code":"error"}', 1],
        [17, '{"error":"17","code":"error"}', 1],
        [
          { message: 42, code: "uncertain" },
          '{"error":42,"code":"uncertain"}',
          3,
        ],
      ] as const) {
        const reported: Array<string> = []
        const reportedExit = yield* cliEffect(
          ["list", "--json"],
          "0.1.0",
          services,
          {
            stdout: () => {
              throw cause
            },
            stderr: (value) => reported.push(value),
          },
        )
        assert.strictEqual(reportedExit, exit)
        assert.deepStrictEqual(reported, [expected])
      }

      const readsInOrder: Array<string> = []
      let stderrWritten = false
      const proxied = new Proxy(
        {
          get message() {
            readsInOrder.push("message")
            return "inspect both files"
          },
          get code() {
            readsInOrder.push("code")
            return stderrWritten ? "uncertain" : "error"
          },
        },
        {
          has() {
            assert.fail("CLI error reporting must not probe for properties")
          },
          getPrototypeOf() {
            assert.fail("CLI error reporting must not inspect the prototype")
          },
        },
      )
      const proxyExit = yield* cliEffect(
        ["list", "--json"],
        "0.1.0",
        services,
        {
          stdout: () => {
            throw proxied
          },
          stderr: (value) => {
            readsInOrder.push(value)
            stderrWritten = true
          },
        },
      )
      assert.strictEqual(proxyExit, 3)
      assert.deepStrictEqual(readsInOrder, [
        "message",
        "code",
        '{"error":"inspect both files","code":"error"}',
        "code",
      ])
    }),
)

it.effect("parses the existing command and help forms", () =>
  Effect.gen(function* () {
    const defaultHelp = yield* parseArguments([])
    assert.deepStrictEqual(defaultHelp, { kind: "help" })
    const commandHelp = yield* parseArguments(["show", "--help"])
    assert.deepStrictEqual(commandHelp, {
      kind: "help",
    })
    const version = yield* parseArguments(["--version"])
    assert.deepStrictEqual(version, {
      kind: "version",
    })
    const update = yield* parseArguments([
      "update",
      "--json",
      "--page",
      "/openwiki/a.md",
      "--root",
      ".",
    ])
    assert.deepStrictEqual(update, {
      kind: "command",
      command: "update",
      opts: {
        "--json": true,
        "--page": "/openwiki/a.md",
        "--root": ".",
      },
      positional: [],
    })
    assert.ok(update.kind === "command")
    assert.deepStrictEqual(Object.keys(update.opts), [
      "--json",
      "--root",
      "--page",
    ])
    const check = yield* parseArguments(["check", "--all"])
    assert.deepStrictEqual(check, {
      kind: "command",
      command: "check",
      opts: { "--all": true },
      positional: [],
    })
    const changes = yield* parseArguments([
      "changes",
      "--since",
      "HEAD",
      "--json",
    ])
    assert.deepStrictEqual(changes, {
      kind: "command",
      command: "changes",
      opts: { "--json": true, "--since": "HEAD" },
      positional: [],
    })
    const init = yield* parseArguments(["init", "docs", "--json"])
    assert.deepStrictEqual(init, {
      kind: "command",
      command: "init",
      opts: { "--json": true },
      positional: ["docs"],
    })
  }),
)

it.effect.each([
  [["unknown"], "Unknown command. Use --help."],
  [["show"], "Missing --page"],
  [["check"], "Specify exactly one of --page or --all"],
  [
    ["check", "--all", "--page", "/openwiki/a.md"],
    "Specify exactly one of --page or --all",
  ],
  [["changes"], "Missing --since"],
  [["list", "--json", "--json"], "Duplicate option --json"],
  [["list", "--json", "false", "--json"], "Duplicate option --json"],
  [["show", "--page"], "Expected a value for --page"],
  [["show", "--page", "--json"], "Expected a value for --page"],
  [["list", "--root", ".", "--root", "."], "Expected a value for --root"],
  [["init", "one", "two"], "Usage: init [path] [--json]"],
  [["show", "--unknown"], "Unknown option --unknown"],
  [["list", "--all"], "Invalid options"],
  [["show", "--all"], "Invalid options"],
  [["update", "--since", "HEAD"], "Invalid options"],
  [["changes", "--page", "/openwiki/a.md"], "Invalid options"],
  [["list", "--page", "/openwiki/a.md"], "Invalid options"],
  [["init", "--root", "docs", "--all"], "Usage: init [path] [--json]"],
  [["list", "--json=false"], "Unknown option --json=false"],
  [["list", "--help", "--json"], "Unknown option --help"],
  [["list", "--"], "Unknown option --"],
  [["init", "-folder"], "Unknown option -folder"],
  [["show", "--page", ""], "Expected a value for --page"],
] satisfies ReadonlyArray<[Array<string>, string]>)(
  "rejects arguments %j: %s",
  ([argv, expected]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(parseArguments(argv))
      assert.strictEqual(error._tag, "CliArgumentError")
      assert.strictEqual(error.message, expected)
    }),
)

it.effect("retains option ordering and dash-prefixed option values", () =>
  Effect.gen(function* () {
    const dashValues = yield* parseArguments([
      "show",
      "--page",
      "-example",
      "--root",
      "-root",
    ])
    assert.deepStrictEqual(dashValues, {
      kind: "command",
      command: "show",
      opts: { "--page": "-example", "--root": "-root" },
      positional: [],
    })
    const emptyPath = yield* parseArguments(["init", "--json", ""])
    assert.deepStrictEqual(emptyPath, {
      kind: "command",
      command: "init",
      opts: { "--json": true },
      positional: [""],
    })
    const namedPath = yield* parseArguments(["init", "opensmallwiki"])
    assert.deepStrictEqual(namedPath, {
      kind: "command",
      command: "init",
      opts: {},
      positional: ["opensmallwiki"],
    })
    const equalsValue = yield* parseArguments([
      "show",
      "--page",
      "a=b",
      "--root",
      ".",
    ])
    assert.deepStrictEqual(equalsValue, {
      kind: "command",
      command: "show",
      opts: { "--page": "a=b", "--root": "." },
      positional: [],
    })
  }),
)

it.effect.each([
  { args: ["--json", "false", "docs"], opts: {}, positional: ["docs"] },
  { args: ["--json", "on"], opts: { "--json": true }, positional: [] },
  {
    args: ["--json", "FALSE"],
    opts: { "--json": true },
    positional: ["FALSE"],
  },
  {
    args: ["false", "--json"],
    opts: { "--json": true },
    positional: ["false"],
  },
])("preserves boolean flag lookahead for $args", ({ args, opts, positional }) =>
  Effect.gen(function* () {
    const parsed = yield* parseArguments(["init", ...args])
    assert.deepStrictEqual(parsed, {
      kind: "command",
      command: "init",
      opts,
      positional,
    })
  }),
)

it.effect(
  "executes update from stdin and preserves text and issue status",
  () =>
    Effect.gen(function* () {
      const update = vi.fn<CliServices<never>["update"]>((_root, page) =>
        Effect.succeed({
          result: { page },
          summary: {
            added: [],
            revised: [],
            confirmed: ["café"],
            retracted: [],
          },
        }),
      )
      const services = {
        ...defaultServices,
        cwd: "/repo",
        stdin: commandInput(
          Buffer.from('{"confirmedClaimIds":["caf'),
          Uint8Array.of(0xc3),
          Uint8Array.of(0xa9),
          Buffer.from('"]}'),
        ),
        list: () =>
          Effect.succeed({ pages: [], issues: [{ code: "invalid" }] }),
        update,
      }
      const parsed = yield* parseArguments([
        "update",
        "--page",
        "/openwiki/a.md",
      ])
      assert.ok(parsed.kind === "command")
      const run = yield* executeCommand(parsed, services)
      expect(update).toHaveBeenCalledExactlyOnceWith(
        "/repo",
        "/openwiki/a.md",
        { confirmedClaimIds: ["café"] },
      )
      assert.strictEqual(run.exitCode, 0)
      assert.strictEqual(
        formatOutput(run.output, run.summary),
        "Updated /openwiki/a.md\nadded: 0\nrevised: 0\nconfirmed: 1 (café)\nretracted: 0",
      )
      const duplicateInput = () => ({
        ...services,
        stdin: commandInput(Buffer.from('{"claim":1,"claim":2}')),
      })
      const parseFailure = yield* Effect.flip(
        executeCommand(parsed, duplicateInput()),
      )
      assert.ok(parseFailure instanceof Error)
      assert.strictEqual(parseFailure.message, "Duplicate JSON property")
      const parseErrors: Array<string> = []
      const parseExit = yield* cliEffect(
        ["update", "--page", "/openwiki/a.md", "--json"],
        "test",
        duplicateInput(),
        {
          stdout: () => undefined,
          stderr: (value) => parseErrors.push(value),
        },
      )
      assert.strictEqual(parseExit, 1)
      assert.deepStrictEqual(parseErrors, [
        '{"error":"Duplicate JSON property","code":"error"}',
      ])
      expect(update).toHaveBeenCalledTimes(1)
      const list = yield* parseArguments(["list"])
      assert.ok(list.kind === "command")
      const listed = yield* executeCommand(list, services)
      assert.strictEqual(listed.exitCode, 2)
      const failure = { source: "injected list service" }
      const actual = yield* Effect.flip(
        executeCommand(list, {
          ...services,
          list: () => Effect.fail(failure),
        }),
      )
      assert.strictEqual(actual, failure)
      const heterogeneous = {
        ...services,
        init: () => Effect.fail({ _tag: "InitFailure" as const }),
        list: () => Effect.fail({ _tag: "ListFailure" as const }),
      }
      const heterogeneousFailure = yield* Effect.flip(
        executeCommand(list, heterogeneous),
      )
      assert.deepStrictEqual(heterogeneousFailure, { _tag: "ListFailure" })
      const errors: Array<string> = []
      const exit = yield* cliEffect(["list"], "test", heterogeneous, {
        stdout: () => undefined,
        stderr: (value) => errors.push(value),
      })
      assert.strictEqual(exit, 1)
      assert.deepStrictEqual(errors, ["Error: [object Object]"])
    }),
)

it.effect("rejects oversized update input before calling update", () =>
  Effect.gen(function* () {
    const update = vi.fn<CliServices<never>["update"]>(() =>
      Effect.succeed({ result: { page: "" }, summary: {} }),
    )
    const next = vi
      .fn<() => Promise<IteratorResult<Uint8Array>>>()
      .mockResolvedValueOnce({ done: false, value: Buffer.alloc(1024 * 1024) })
      .mockResolvedValueOnce({ done: false, value: Buffer.of(0) })
    const closeInput = vi
      .fn<() => Promise<IteratorResult<Uint8Array>>>()
      .mockResolvedValue({ done: true, value: undefined })
    const services = {
      ...defaultServices,
      stdin: {
        [Symbol.asyncIterator]: () => ({ next, return: closeInput }),
      },
      update,
    }

    const parsed = yield* parseArguments(["update", "--page", "/openwiki/a.md"])

    assert.ok(parsed.kind === "command")

    const error = yield* Effect.flip(executeCommand(parsed, services))
    assert.instanceOf(error, CliInputLimitError)
    assert.strictEqual(errorMessage(error), "Input exceeds 1 MiB")
    expect(next).toHaveBeenCalledTimes(2)
    expect(closeInput).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    const reported: Array<string> = []
    let prototypeReads = 0

    const proxiedError = new Proxy(error, {
      getPrototypeOf(target) {
        prototypeReads++
        return Reflect.getPrototypeOf(target)
      },
    })

    const exit = yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        const originalParse = JSON.parse
        JSON.parse = () => {
          throw proxiedError
        }
        return originalParse
      }),
      () =>
        cliEffect(
          ["update", "--page", "/openwiki/a.md"],
          "test",
          {
            ...services,
            stdin: commandInput(Buffer.from("{}")),
          },
          {
            stdout: () => undefined,
            stderr: (value) => reported.push(value),
          },
        ),
      (parse) =>
        Effect.sync(() => {
          JSON.parse = parse
        }),
    )
    assert.strictEqual(exit, 1)
    assert.deepStrictEqual(reported, ["Error: Input exceeds 1 MiB"])
    assert.strictEqual(prototypeReads, 0)
    expect(update).not.toHaveBeenCalled()
  }),
)

it.effect("preserves text, JSON, streams and exits for every command", () =>
  Effect.gen(function* () {
    const page = "/openwiki/a.md"

    const sidecar = {
      schemaVersion: 1,
      pageVersion: "sha256:page",
      claims: [
        {
          id: "claim-1",
          statement: "A claim",
          evidence: [
            { resource: "repo://source.js", version: "sha256:source" },
          ],
        },
      ],
    }

    const results = {
      init: {
        root: "/repo",
        created: ["openwiki/index.md"],
        updated: ["AGENTS.md"],
        preserved: ["CLAUDE.md"],
      },
      changes: {
        baseline: "abc123",
        shallow: false,
        changes: [
          {
            scope: "committed",
            status: "R100",
            from: "old.js",
            path: "new.js",
          },
          { scope: "unstaged", status: "M", path: "source.js" },
        ],
      },
      list: {
        pages: [
          { page, sidecar: "present", claims: 1 },
          { page: "/openwiki/b.md", sidecar: "missing", claims: null },
        ],
        issues: [{ code: "invalid", page, message: "bad sidecar" }],
      },
      show: {
        page,
        sidecar,
      },
      update: {
        page,
        sidecar,
      },
      check: {
        page,
        status: "issues",
        issues: [
          {
            code: "evidence_changed",
            claimId: "claim-1",
            resource: "repo://source.js",
          },
        ],
      },
      checkAll: {
        status: "ok",
        pagesChecked: 1,
        issues: [],
      },
    }

    const summary = {
      added: ["claim-1"],
      revised: [],
      confirmed: [],
      retracted: [],
    }

    const cases = [
      {
        args: ["init", "docs"],
        key: "init" as const,
        text: "Created openwiki/index.md\nUpdated AGENTS.md\nPreserved CLAUDE.md",
        exit: 0,
      },
      {
        args: ["changes", "--since", "HEAD"],
        key: "changes" as const,
        text: "Baseline: abc123\nShallow repository: no\ncommitted R100 old.js -> new.js\nunstaged M source.js",
        exit: 0,
      },
      {
        args: ["list"],
        key: "list" as const,
        text: "Materialized pages: 2\n/openwiki/a.md  present  1 claims\n/openwiki/b.md  missing  —\nIssue: invalid /openwiki/a.md bad sidecar",
        exit: 2,
      },
      {
        args: ["show", "--page", page],
        key: "show" as const,
        text: "Page: /openwiki/a.md\nPage version: sha256:page\nClaims: 1\n- claim-1: A claim\n  repo://source.js (sha256:source)",
        exit: 0,
      },
      {
        args: ["update", "--page", page],
        key: "update" as const,
        text: "Updated /openwiki/a.md\nadded: 1 (claim-1)\nrevised: 0\nconfirmed: 0\nretracted: 0",
        exit: 0,
      },
      {
        args: ["check", "--page", page],
        key: "check" as const,
        text: "Page: /openwiki/a.md\nStatus: issues\n- evidence_changed claim=claim-1 repo://source.js",
        exit: 2,
      },
      {
        args: ["check", "--all"],
        key: "checkAll" as const,
        text: "Materialized pages checked: 1\nStatus: ok",
        exit: 0,
      },
    ]

    for (const entry of cases) {
      for (const json of [false, true]) {
        const stdout = vi.fn<(value: string) => void>()
        const stderr = vi.fn<(value: string) => void>()
        const commands = {
          init: vi.fn<CliServices<never>["init"]>(() =>
            Effect.succeed(results.init),
          ),
          changes: vi.fn<CliServices<never>["changes"]>(() =>
            Effect.succeed(results.changes),
          ),
          list: vi.fn<CliServices<never>["list"]>(() =>
            Effect.succeed(results.list),
          ),
          show: vi.fn<CliServices<never>["show"]>(() =>
            Effect.succeed(results.show),
          ),
          check: vi.fn<CliServices<never>["check"]>(() =>
            Effect.succeed(results.check),
          ),
          checkAll: vi.fn<CliServices<never>["checkAll"]>(() =>
            Effect.succeed(results.checkAll),
          ),
          update: vi.fn<CliServices<never>["update"]>(() =>
            Effect.succeed({ result: results.update, summary }),
          ),
        }
        const services = {
          ...commands,
          cwd: "/repo",
          stdin: commandInput(Buffer.from("{}")),
        }

        const exit = yield* cliEffect(
          json ? [...entry.args, "--json"] : entry.args,
          "0.1.0",
          services,
          { stdout, stderr },
        )

        assert.strictEqual(exit, entry.exit)
        for (const [key, command] of toEntries(commands)) {
          expect(command).toHaveBeenCalledTimes(key === entry.key ? 1 : 0)
        }
        expect(stderr).not.toHaveBeenCalled()
        expect(stdout).toHaveBeenCalledExactlyOnceWith(
          json ? JSON.stringify(results[entry.key]) : entry.text,
        )
      }
    }
  }),
)
