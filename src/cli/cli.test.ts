import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  cliEffect,
  executeCommand,
  formatOutput,
  parseArguments,
} from "./cli.js"

it.effect(
  "routes JSON errors and uncertain writes to the existing exit codes",
  () =>
    Effect.gen(function* () {
      const output: string[] = []
      const errors: string[] = []
      const writer = {
        stdout: (value: string) => output.push(value),
        stderr: (value: string) => errors.push(value),
      }
      const services = {
        cwd: ".",
        stdin: (async function* () {
          yield Buffer.from("{}")
        })(),
        init: () => Effect.succeed({}),
        changes: () => Effect.succeed({}),
        list: () => Effect.succeed({}),
        show: () => Effect.succeed({}),
        check: () => Effect.succeed({}),
        checkAll: () => Effect.succeed({}),
        update: () =>
          Effect.fail(
            Object.assign(new Error("inspect both files"), {
              code: "uncertain",
            }),
          ),
      }
      assert.strictEqual(
        yield* cliEffect(["show", "--json"], "0.1.0", services, writer),
        1,
      )
      assert.deepStrictEqual(JSON.parse(errors[0]), {
        error: "Missing --page",
        code: "error",
      })
      assert.strictEqual(
        yield* cliEffect(
          ["update", "--page", "/openwiki/a.md", "--json"],
          "0.1.0",
          services,
          writer,
        ),
        3,
      )
      assert.deepStrictEqual(JSON.parse(errors[1]), {
        error: "inspect both files",
        code: "uncertain",
      })
      assert.deepStrictEqual(output, [])
    }),
)

it.effect("parses the existing command and help forms", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* parseArguments([]), { kind: "help" })
    assert.deepStrictEqual(yield* parseArguments(["show", "--help"]), {
      kind: "help",
    })
    assert.deepStrictEqual(yield* parseArguments(["--version"]), {
      kind: "version",
    })
    assert.deepStrictEqual(
      yield* parseArguments([
        "update",
        "--json",
        "--page",
        "/openwiki/a.md",
        "--root",
        ".",
      ]),
      {
        kind: "command",
        command: "update",
        opts: { "--json": true, "--page": "/openwiki/a.md", "--root": "." },
        positional: [],
      },
    )
    assert.deepStrictEqual(yield* parseArguments(["init", "docs", "--json"]), {
      kind: "command",
      command: "init",
      opts: { "--json": true },
      positional: ["docs"],
    })
  }),
)

it.effect("rejects invalid combinations with the existing messages", () =>
  Effect.gen(function* () {
    const cases: [string[], string][] = [
      [["unknown"], "Unknown command. Use --help."],
      [["show"], "Missing --page"],
      [["check"], "Specify exactly one of --page or --all"],
      [
        ["check", "--all", "--page", "/openwiki/a.md"],
        "Specify exactly one of --page or --all",
      ],
      [["changes"], "Missing --since"],
      [["list", "--json", "--json"], "Duplicate option --json"],
      [["show", "--page", "--json"], "Expected a value for --page"],
      [["list", "--root", ".", "--root", "."], "Expected a value for --root"],
      [["init", "one", "two"], "Usage: init [path] [--json]"],
      [["show", "--unknown"], "Unknown option --unknown"],
      [["list", "--all"], "Invalid options"],
      [["list", "--json=false"], "Unknown option --json=false"],
      [["list", "--help", "--json"], "Unknown option --help"],
      [["list", "--"], "Unknown option --"],
      [["init", "-folder"], "Unknown option -folder"],
      [["show", "--page", ""], "Expected a value for --page"],
    ]
    for (const [argv, expected] of cases) {
      const error = yield* Effect.flip(parseArguments(argv))
      assert.strictEqual(error._tag, "CliArgumentError")
      assert.strictEqual(error.message, expected)
    }
  }),
)

it.effect("retains option ordering and dash-prefixed option values", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(
      yield* parseArguments(["show", "--page", "-example", "--root", "-root"]),
      {
        kind: "command",
        command: "show",
        opts: { "--page": "-example", "--root": "-root" },
        positional: [],
      },
    )
    assert.deepStrictEqual(yield* parseArguments(["init", "--json", ""]), {
      kind: "command",
      command: "init",
      opts: { "--json": true },
      positional: [""],
    })
    assert.deepStrictEqual(yield* parseArguments(["init", "opensmallwiki"]), {
      kind: "command",
      command: "init",
      opts: {},
      positional: ["opensmallwiki"],
    })
    assert.deepStrictEqual(
      yield* parseArguments(["show", "--page", "a=b", "--root", "."]),
      {
        kind: "command",
        command: "show",
        opts: { "--page": "a=b", "--root": "." },
        positional: [],
      },
    )
  }),
)

it.effect(
  "executes update from stdin and preserves text and issue status",
  () =>
    Effect.gen(function* () {
      const input = Buffer.from('{"confirmedClaimIds":["one"]}')
      let received: unknown
      const services = {
        cwd: "/repo",
        stdin: (async function* () {
          yield input
        })(),
        init: () => Effect.succeed({}),
        changes: () => Effect.succeed({}),
        list: () =>
          Effect.succeed({ pages: [], issues: [{ code: "invalid" }] }),
        show: () => Effect.succeed({}),
        check: () => Effect.succeed({}),
        checkAll: () => Effect.succeed({}),
        update: (_root: string, page: string, decisions: unknown) =>
          Effect.sync(() => {
            received = decisions
            return {
              result: { page },
              summary: {
                added: [],
                revised: [],
                confirmed: ["one"],
                retracted: [],
              },
            }
          }),
      }
      const parsed = yield* parseArguments([
        "update",
        "--page",
        "/openwiki/a.md",
      ])
      if (parsed.kind !== "command") throw new Error("Expected command")
      const run = yield* executeCommand(parsed, services)
      assert.deepStrictEqual(received, { confirmedClaimIds: ["one"] })
      assert.strictEqual(run.exitCode, 0)
      assert.strictEqual(
        formatOutput("update", run.result, run.summary),
        "Updated /openwiki/a.md\nadded: 0\nrevised: 0\nconfirmed: 1 (one)\nretracted: 0",
      )
      const list = yield* parseArguments(["list"])
      if (list.kind !== "command") throw new Error("Expected command")
      assert.strictEqual((yield* executeCommand(list, services)).exitCode, 2)
    }),
)

it.effect("rejects oversized update input before calling update", () =>
  Effect.gen(function* () {
    let called = false
    const services = {
      cwd: ".",
      stdin: (async function* () {
        yield Buffer.alloc(1024 * 1024 + 1)
      })(),
      init: () => Effect.succeed({}),
      changes: () => Effect.succeed({}),
      list: () => Effect.succeed({}),
      show: () => Effect.succeed({}),
      check: () => Effect.succeed({}),
      checkAll: () => Effect.succeed({}),
      update: () =>
        Effect.sync(() => {
          called = true
          return { result: {}, summary: {} }
        }),
    }
    const parsed = yield* parseArguments(["update", "--page", "/openwiki/a.md"])
    if (parsed.kind !== "command") throw new Error("Expected command")
    const error = yield* Effect.flip(executeCommand(parsed, services))
    assert.strictEqual((error as Error).message, "Input exceeds 1 MiB")
    assert.isFalse(called)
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
        pages: [{ page, sidecar: "present", claims: 1 }],
        issues: [{ code: "invalid", page, message: "bad sidecar" }],
      },
      show: { page, sidecar },
      update: { page, sidecar },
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
      checkAll: { status: "ok", pagesChecked: 1, issues: [] },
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
        text: "Materialized pages: 1\n/openwiki/a.md  present  1 claims\nIssue: invalid /openwiki/a.md bad sidecar",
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
        const calls: string[] = []
        const output: string[] = []
        const errors: string[] = []
        const services = {
          cwd: "/repo",
          stdin: (async function* () {
            yield Buffer.from("{}")
          })(),
          init: () =>
            Effect.sync(() => {
              calls.push("init")
              return results.init
            }),
          changes: () =>
            Effect.sync(() => {
              calls.push("changes")
              return results.changes
            }),
          list: () =>
            Effect.sync(() => {
              calls.push("list")
              return results.list
            }),
          show: () =>
            Effect.sync(() => {
              calls.push("show")
              return results.show
            }),
          check: () =>
            Effect.sync(() => {
              calls.push("check")
              return results.check
            }),
          checkAll: () =>
            Effect.sync(() => {
              calls.push("checkAll")
              return results.checkAll
            }),
          update: () =>
            Effect.sync(() => {
              calls.push("update")
              return { result: results.update, summary }
            }),
        }
        const exit = yield* cliEffect(
          json ? [...entry.args, "--json"] : entry.args,
          "0.1.0",
          services,
          {
            stdout: (value) => output.push(value),
            stderr: (value) => errors.push(value),
          },
        )
        assert.strictEqual(exit, entry.exit)
        assert.deepStrictEqual(calls, [entry.key])
        assert.deepStrictEqual(errors, [])
        assert.deepStrictEqual(output, [
          json ? JSON.stringify(results[entry.key]) : entry.text,
        ])
      }
    }
  }),
)
