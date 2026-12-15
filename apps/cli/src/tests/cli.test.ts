import { assert, expect, it } from '@effect/vitest';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { errorMessage } from '@opensmallwiki/shared-utils/platform-error';
import * as Effect from 'effect/Effect';
import { toEntries } from 'effect/Record';
import { encodeEffect, fromJsonString, Unknown } from 'effect/Schema';
import { vi } from 'vitest';
import { CliCommandFailure, CliInputLimitError } from '../adapters/inbound/terminal/TerminalErrors.js';
import {
  cliEffect as runTerminal,
  commandExecution,
  formatOutput,
  parseArguments,
  readUpdateDecisions,
} from '../adapters/inbound/terminal/Cli.js';
import type { CliOutputWriter, CommandOutcome, CommandResult, ParsedCommand, Summary } from '../adapters/inbound/terminal/TerminalTypes.js';
import type { JsonParseFailure } from '@opensmallwiki/shared-utils';
import type { Json } from 'effect/Schema';

type Value<C extends CommandResult['command']> = Extract<CommandResult, { command: C }>['value'];
interface CliServices<E> {
  cwd: string;
  stdin: AsyncIterable<Uint8Array, void>;
  init(path: string): Effect.Effect<Value<'init'>, E>;
  changes(root: string, since: string): Effect.Effect<Value<'changes'>, E>;
  list(root: string): Effect.Effect<Value<'list'>, E>;
  show(root: string, page: string): Effect.Effect<Value<'show'>, E>;
  check(root: string, page: string): Effect.Effect<Value<'check'>, E>;
  checkAll(root: string): Effect.Effect<Value<'check'>, E>;
  update(root: string, page: string, input: Json): Effect.Effect<{ result: Value<'update'>; summary: Summary }, E>;
}

const fixtureOutcome = Effect.fnUntraced(function* <E>({
  parsed,
  services,
}: {
  parsed: ParsedCommand;
  services: CliServices<E>;
}): Effect.fn.Return<CommandOutcome, CliCommandFailure | JsonParseFailure> {
  const { command, opts, positional } = parsed;
  const root = opts['--root'] ?? services.cwd;
  const page = opts['--page'] ?? '';
  const failed = (cause: unknown) => CliCommandFailure.make({ source: 'service', cause });
  switch (command) {
    case 'init':
      return { output: { command, value: yield* Effect.mapError(services.init(positional[0] ?? '.'), failed) } };
    case 'changes':
      return { output: { command, value: yield* Effect.mapError(services.changes(root, opts['--since'] ?? ''), failed) } };
    case 'list':
      return { output: { command, value: yield* Effect.mapError(services.list(root), failed) } };
    case 'show':
      return { output: { command, value: yield* Effect.mapError(services.show(root, page), failed) } };
    case 'check':
      return {
        output: { command, value: yield* Effect.mapError(opts['--all'] ? services.checkAll(root) : services.check(root, page), failed) },
      };
    case 'update': {
      const decisions = yield* readUpdateDecisions(services.stdin);
      const { result: value, summary } = yield* Effect.mapError(services.update(root, page, decisions), failed);
      return { output: { command, value }, summary };
    }
  }
});

const executeCommand = <E>(input: { parsed: ParsedCommand; services: CliServices<E> }) =>
  Effect.map(fixtureOutcome(input), commandExecution);

const cliEffect = <Version, E>({
  argv,
  version,
  services,
  output,
}: {
  argv: readonly string[];
  version: Version;
  services: CliServices<E>;
  output: CliOutputWriter<Version>;
}) => runTerminal({ argv, version, output, execute: (parsed) => fixtureOutcome({ parsed, services }) });

const defaultServices = {
  cwd: '.',
  init: () =>
    Effect.succeed({
      created: [],
      updated: [],
      preserved: [],
    }),
  changes: () =>
    Effect.succeed({
      baseline: '',
      shallow: false,
      changes: [],
    }),
  list: () => Effect.succeed({ pages: [], issues: [] }),
  show: () => Effect.succeed({ page: '', sidecar: null }),
  check: () => Effect.succeed({ status: 'ok', issues: [] }),
  checkAll: () => Effect.succeed({ status: 'ok', issues: [] }),
} satisfies Omit<CliServices<never>, 'stdin' | 'update'>;

function commandInput({ chunks = [] }: { chunks?: readonly Uint8Array[] } = {}): CliServices<never>['stdin'] {
  return {
    [Symbol.asyncIterator]() {
      const iterator = chunks.values();
      return { next: () => Promise.resolve(iterator.next()) };
    },
  };
}

it.effect('routes JSON errors and uncertain writes to the existing exit codes', () =>
  Effect.gen(function* () {
    const output: string[] = [];
    const errors: string[] = [];

    const writer = {
      stdout: (value: string) => output.push(value),
      stderr: (value: string) => errors.push(value),
    };

    const services = {
      ...defaultServices,
      stdin: commandInput({ chunks: [Buffer.from('{}')] }),
      update: () =>
        Effect.fail(
          ClaimsError.make({
            message: 'inspect both files',
            code: 'uncertain',
          }),
        ),
    };

    const missingPageExit = yield* cliEffect({
      argv: ['show', '--json'],
      version: '0.1.0',
      services,
      output: writer,
    });

    assert.strictEqual(missingPageExit, 1);
    assert.strictEqual(errors[0], '{"error":"Missing --page","code":"error"}');

    const uncertainExit = yield* cliEffect({
      argv: ['update', '--page', '/openwiki/a.md', '--json'],
      version: '0.1.0',
      services,
      output: writer,
    });

    assert.strictEqual(uncertainExit, 3);
    assert.strictEqual(errors[1], '{"error":"inspect both files","code":"uncertain"}');
    assert.deepStrictEqual(output, []);

    let reads = 0;

    const thrown = {
      get message() {
        reads++;
        return 'output failed';
      },
    };

    const outputFailureExit = yield* cliEffect({
      argv: ['list'],
      version: '0.1.0',
      services,
      output: {
        stdout: () => {
          throw thrown;
        },
        stderr: (value) => errors.push(value),
      },
    });

    assert.strictEqual(outputFailureExit, 1);
    assert.strictEqual(errors[2], 'Error: output failed');
    assert.strictEqual(reads, 1);

    for (const [cause, expected, exit] of [
      [null, '{"error":"null","code":"error"}', 1],
      [17, '{"error":"17","code":"error"}', 1],
      [{ message: 42, code: 'uncertain' }, '{"error":42,"code":"uncertain"}', 3],
    ] as const) {
      const reported: string[] = [];

      const reportedExit = yield* cliEffect({
        argv: ['list', '--json'],
        version: '0.1.0',
        services,
        output: {
          stdout: () => {
            throw cause;
          },
          stderr: (value) => reported.push(value),
        },
      });

      assert.strictEqual(reportedExit, exit);
      assert.deepStrictEqual(reported, [expected]);
    }

    const readsInOrder: string[] = [];
    let stderrWritten = false;

    const proxied = new Proxy(
      {
        get message() {
          readsInOrder.push('message');
          return 'inspect both files';
        },
        get code() {
          readsInOrder.push('code');
          return stderrWritten ? 'uncertain' : 'error';
        },
      },
      {
        has() {
          assert.fail('CLI error reporting must not probe for properties');
        },
        getPrototypeOf() {
          assert.fail('CLI error reporting must not inspect the prototype');
        },
      },
    );

    const proxyExit = yield* cliEffect({
      argv: ['list', '--json'],
      version: '0.1.0',
      services,
      output: {
        stdout: () => {
          throw proxied;
        },
        stderr: (value) => {
          readsInOrder.push(value);
          stderrWritten = true;
        },
      },
    });

    assert.strictEqual(proxyExit, 3);
    assert.deepStrictEqual(readsInOrder, ['message', 'code', '{"error":"inspect both files","code":"error"}', 'code']);
  }),
);

it.effect('parses the existing command and help forms', () =>
  Effect.gen(function* () {
    const defaultHelp = yield* parseArguments([]);
    assert.deepStrictEqual(defaultHelp, { kind: 'help' });
    const commandHelp = yield* parseArguments(['show', '--help']);
    assert.deepStrictEqual(commandHelp, {
      kind: 'help',
    });
    const version = yield* parseArguments(['--version']);
    assert.deepStrictEqual(version, {
      kind: 'version',
    });

    const update = yield* parseArguments(['update', '--json', '--page', '/openwiki/a.md', '--root', '.']);

    assert.deepStrictEqual(update, {
      kind: 'command',
      command: 'update',
      opts: {
        '--json': true,
        '--page': '/openwiki/a.md',
        '--root': '.',
      },
      positional: [],
    });
    assert.ok(update.kind === 'command');
    assert.deepStrictEqual(Object.keys(update.opts), ['--json', '--root', '--page']);
    const check = yield* parseArguments(['check', '--all']);
    assert.deepStrictEqual(check, {
      kind: 'command',
      command: 'check',
      opts: { '--all': true },
      positional: [],
    });

    const changes = yield* parseArguments(['changes', '--since', 'HEAD', '--json']);

    assert.deepStrictEqual(changes, {
      kind: 'command',
      command: 'changes',
      opts: {
        '--json': true,
        '--since': 'HEAD',
      },
      positional: [],
    });
    const init = yield* parseArguments(['init', 'docs', '--json']);
    assert.deepStrictEqual(init, {
      kind: 'command',
      command: 'init',
      opts: { '--json': true },
      positional: ['docs'],
    });
  }),
);

it.effect.each([
  [['unknown'], 'Unknown command. Use --help.'],
  [['show'], 'Missing --page'],
  [['check'], 'Specify exactly one of --page or --all'],
  [['check', '--all', '--page', '/openwiki/a.md'], 'Specify exactly one of --page or --all'],
  [['changes'], 'Missing --since'],
  [['list', '--json', '--json'], 'Duplicate option --json'],
  [['list', '--json', 'false', '--json'], 'Duplicate option --json'],
  [['show', '--page'], 'Expected a value for --page'],
  [['show', '--page', '--json'], 'Expected a value for --page'],
  [['list', '--root', '.', '--root', '.'], 'Expected a value for --root'],
  [['init', 'one', 'two'], 'Usage: init [path] [--json]'],
  [['show', '--unknown'], 'Unknown option --unknown'],
  [['list', '--all'], 'Invalid options'],
  [['show', '--all'], 'Invalid options'],
  [['update', '--since', 'HEAD'], 'Invalid options'],
  [['changes', '--page', '/openwiki/a.md'], 'Invalid options'],
  [['list', '--page', '/openwiki/a.md'], 'Invalid options'],
  [['init', '--root', 'docs', '--all'], 'Usage: init [path] [--json]'],
  [['list', '--json=false'], 'Unknown option --json=false'],
  [['list', '--help', '--json'], 'Unknown option --help'],
  [['list', '--'], 'Unknown option --'],
  [['init', '-folder'], 'Unknown option -folder'],
  [['show', '--page', ''], 'Expected a value for --page'],
] satisfies readonly [string[], string][])('rejects arguments %j: %s', ([argv, expected]) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(parseArguments(argv));
    assert.strictEqual(error._tag, 'CliArgumentError');
    assert.strictEqual(error.message, expected);
  }),
);

it.effect('retains option ordering and dash-prefixed option values', () =>
  Effect.gen(function* () {
    const dashValues = yield* parseArguments(['show', '--page', '-example', '--root', '-root']);

    assert.deepStrictEqual(dashValues, {
      kind: 'command',
      command: 'show',
      opts: {
        '--page': '-example',
        '--root': '-root',
      },
      positional: [],
    });
    const emptyPath = yield* parseArguments(['init', '--json', '']);
    assert.deepStrictEqual(emptyPath, {
      kind: 'command',
      command: 'init',
      opts: { '--json': true },
      positional: [''],
    });
    const namedPath = yield* parseArguments(['init', 'opensmallwiki']);
    assert.deepStrictEqual(namedPath, {
      kind: 'command',
      command: 'init',
      opts: {},
      positional: ['opensmallwiki'],
    });

    const equalsValue = yield* parseArguments(['show', '--page', 'a=b', '--root', '.']);

    assert.deepStrictEqual(equalsValue, {
      kind: 'command',
      command: 'show',
      opts: {
        '--page': 'a=b',
        '--root': '.',
      },
      positional: [],
    });
  }),
);

it.effect.each([
  { args: ['--json', 'false', 'docs'], opts: {}, positional: ['docs'] },
  { args: ['--json', 'on'], opts: { '--json': true }, positional: [] },
  {
    args: ['--json', 'FALSE'],
    opts: { '--json': true },
    positional: ['FALSE'],
  },
  {
    args: ['false', '--json'],
    opts: { '--json': true },
    positional: ['false'],
  },
])('preserves boolean flag lookahead for $args', ({ args, opts, positional }) =>
  Effect.gen(function* () {
    const parsed = yield* parseArguments(['init', ...args]);
    assert.deepStrictEqual(parsed, {
      kind: 'command',
      command: 'init',
      opts,
      positional,
    });
  }),
);

it.effect('executes update from stdin and preserves text and issue status', () =>
  Effect.gen(function* () {
    const update = vi.fn<CliServices<never>['update']>((_root, page) =>
      Effect.succeed({
        result: { page },
        summary: {
          added: [],
          revised: [],
          confirmed: ['café'],
          retracted: [],
        },
      }),
    );

    const services = {
      ...defaultServices,
      cwd: '/repo',
      stdin: commandInput({
        chunks: [Buffer.from('{"confirmedClaimIds":["caf'), Uint8Array.of(0xc3), Uint8Array.of(0xa9), Buffer.from('"]}')],
      }),
      list: () => Effect.succeed({ pages: [], issues: [{ code: 'invalid' }] }),
      update,
    };

    const parsed = yield* parseArguments(['update', '--page', '/openwiki/a.md']);

    assert.ok(parsed.kind === 'command');
    const run = yield* executeCommand({ parsed, services });
    expect(update).toHaveBeenCalledExactlyOnceWith('/repo', '/openwiki/a.md', { confirmedClaimIds: ['café'] });
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(formatOutput(run), 'Updated /openwiki/a.md\nadded: 0\nrevised: 0\nconfirmed: 1 (café)\nretracted: 0');

    const duplicateInput = () => ({
      ...services,
      stdin: commandInput({ chunks: [Buffer.from('{"claim":1,"claim":2}')] }),
    });

    const parseFailure = yield* Effect.flip(executeCommand({ parsed, services: duplicateInput() }));

    assert.strictEqual(parseFailure._tag, 'JsonParseFailure');
    assert.ok(parseFailure.cause instanceof Error);
    assert.strictEqual(parseFailure.cause.message, 'Duplicate JSON property');
    const parseErrors: string[] = [];

    const parseExit = yield* cliEffect({
      argv: ['update', '--page', '/openwiki/a.md', '--json'],
      version: 'test',
      services: duplicateInput(),
      output: {
        stdout: () => undefined,
        stderr: (value) => parseErrors.push(value),
      },
    });

    assert.strictEqual(parseExit, 1);
    assert.deepStrictEqual(parseErrors, ['{"error":"Duplicate JSON property","code":"error"}']);
    expect(update).toHaveBeenCalledTimes(1);
    const list = yield* parseArguments(['list']);
    assert.ok(list.kind === 'command');
    const listOutput: string[] = [];

    const listed = yield* cliEffect({
      argv: ['list'],
      version: 'test',
      services,
      output: {
        stdout: (value) => listOutput.push(value),
        stderr: (value) => assert.fail(value),
      },
    });

    assert.strictEqual(listed, 2);
    assert.deepStrictEqual(listOutput, ['Materialized pages: 0\nIssue: invalid']);
    const failure = { source: 'injected list service' };

    const actual = yield* Effect.flip(
      executeCommand({
        parsed: list,
        services: {
          ...services,
          list: () => Effect.fail(failure),
        },
      }),
    );

    assert.strictEqual(actual._tag, 'CliCommandFailure');
    assert.strictEqual(actual.cause, failure);

    const heterogeneous: CliServices<{ _tag: 'InitFailure' } | { _tag: 'ListFailure' }> = {
      ...services,
      init: () => Effect.fail({ _tag: 'InitFailure' as const }),
      list: () => Effect.fail({ _tag: 'ListFailure' as const }),
    };

    const heterogeneousFailure = yield* Effect.flip(executeCommand({ parsed: list, services: heterogeneous }));

    assert.deepStrictEqual(heterogeneousFailure.cause, {
      _tag: 'ListFailure',
    });
    const errors: string[] = [];

    const exit = yield* cliEffect({
      argv: ['list'],
      version: 'test',
      services: heterogeneous,
      output: {
        stdout: () => undefined,
        stderr: (value) => errors.push(value),
      },
    });

    assert.strictEqual(exit, 1);
    assert.deepStrictEqual(errors, ['Error: [object Object]']);
  }),
);

it.effect('checks command result fields in order', () =>
  Effect.gen(function* () {
    const reads: string[] = [];

    const result = new Proxy(
      {
        pages: [],
        get issues() {
          reads.push('get:issues');
          return [{ code: 'invalid' }];
        },
      },
      {
        has(target, key) {
          reads.push(`has:${String(key)}`);
          return Reflect.has(target, key);
        },
      },
    );

    const parsed = yield* parseArguments(['list']);
    assert.ok(parsed.kind === 'command');

    const run = yield* executeCommand({
      parsed,
      services: {
        ...defaultServices,
        stdin: commandInput(),
        list: () => Effect.succeed(result),
        update: () => assert.fail('unexpected update'),
      },
    });

    assert.strictEqual(run.exitCode, 2);
    assert.deepStrictEqual(reads, ['has:status', 'has:issues', 'get:issues']);
  }),
);

it.effect('rejects oversized update input before calling update', () =>
  Effect.gen(function* () {
    const update = vi.fn<CliServices<never>['update']>(() =>
      Effect.succeed({
        result: { page: '' },
        summary: {},
      }),
    );

    const next = vi
      .fn<() => Promise<IteratorResult<Uint8Array, void>>>()
      .mockResolvedValueOnce({ done: false, value: Buffer.alloc(1024 * 1024) })
      .mockResolvedValueOnce({ done: false, value: Buffer.of(0) });

    const closeInput = vi.fn<() => Promise<IteratorResult<Uint8Array, void>>>().mockRejectedValue('stdin close failed');

    const services = {
      ...defaultServices,
      stdin: {
        [Symbol.asyncIterator]: () => ({ next, return: closeInput }),
      },
      update,
    };

    const parsed = yield* parseArguments(['update', '--page', '/openwiki/a.md']);

    assert.ok(parsed.kind === 'command');

    const failure = yield* Effect.flip(executeCommand({ parsed, services }));
    assert.ok(failure._tag === 'CliCommandFailure');
    assert.strictEqual(failure.source, 'stdin');
    const error = failure.cause;
    assert.instanceOf(error, CliInputLimitError);
    assert.strictEqual(errorMessage(error), 'Input exceeds 1 MiB');
    expect(next).toHaveBeenCalledTimes(2);
    expect(closeInput).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    const reported: string[] = [];

    const exit = yield* cliEffect({
      argv: ['update', '--page', '/openwiki/a.md'],
      version: 'test',
      services: {
        ...services,
        stdin: commandInput({ chunks: [Buffer.from('{')] }),
      },
      output: {
        stdout: () => undefined,
        stderr: (value) => reported.push(value),
      },
    });

    assert.strictEqual(exit, 1);
    assert.deepStrictEqual(reported, ['Error: Expected a valid JSON string']);
    expect(update).not.toHaveBeenCalled();
  }),
);

it.effect('preserves a rejected stdin pull without closing the iterator', () =>
  Effect.gen(function* () {
    const cause = { message: 'stdin pull failed' };

    const next = vi.fn<() => Promise<IteratorResult<Uint8Array, void>>>().mockRejectedValue(cause);

    const closeInput = vi.fn<() => Promise<IteratorResult<Uint8Array, void>>>();

    const parsed = yield* parseArguments(['update', '--page', '/openwiki/a.md']);

    assert.ok(parsed.kind === 'command');

    const execution = executeCommand({
      parsed,
      services: {
        ...defaultServices,
        stdin: { [Symbol.asyncIterator]: () => ({ next, return: closeInput }) },
        update: () => assert.fail('unexpected update'),
      },
    });

    const failure = yield* Effect.flip(execution);
    assert.ok(failure._tag === 'CliCommandFailure');
    assert.strictEqual(failure.source, 'stdin');
    assert.strictEqual(failure.cause, cause);
    expect(next).toHaveBeenCalledTimes(1);
    expect(closeInput).not.toHaveBeenCalled();
  }),
);

it.effect('preserves text, JSON, streams and exits for every command', () =>
  Effect.gen(function* () {
    const target = { page: '/openwiki/a.md' };

    const sidecar = {
      schemaVersion: 1,
      pageVersion: 'sha256:page',
      claims: [
        {
          id: 'claim-1',
          statement: 'A claim',
          evidence: [{ resource: 'repo://source.js', version: 'sha256:source' }],
        },
      ],
    };

    const results = {
      init: {
        root: '/repo',
        created: ['openwiki/index.md'],
        updated: ['AGENTS.md'],
        preserved: ['CLAUDE.md'],
      },
      changes: {
        baseline: 'abc123',
        shallow: false,
        changes: [
          {
            scope: 'committed',
            status: 'R100',
            from: 'old.js',
            path: 'new.js',
          },
          { scope: 'unstaged', status: 'M', path: 'source.js' },
        ],
      },
      list: {
        pages: [
          { ...target, sidecar: 'present', claims: 1 },
          { page: '/openwiki/b.md', sidecar: 'missing', claims: null },
        ],
        issues: [{ code: 'invalid', ...target, message: 'bad sidecar' }],
      },
      show: {
        ...target,
        sidecar,
      },
      update: {
        ...target,
        sidecar,
      },
      check: {
        ...target,
        status: 'issues',
        issues: [
          {
            code: 'evidence_changed',
            claimId: 'claim-1',
            resource: 'repo://source.js',
          },
        ],
      },
      checkAll: {
        status: 'ok',
        pagesChecked: 1,
        issues: [],
      },
    };

    const summary = {
      added: ['claim-1'],
      revised: [],
      confirmed: [],
      retracted: [],
    };

    const cases = [
      {
        args: ['init', 'docs'],
        key: 'init' as const,
        text: 'Created openwiki/index.md\nUpdated AGENTS.md\nPreserved CLAUDE.md',
        exit: 0,
      },
      {
        args: ['changes', '--since', 'HEAD'],
        key: 'changes' as const,
        text: 'Baseline: abc123\nShallow repository: no\ncommitted R100 old.js -> new.js\nunstaged M source.js',
        exit: 0,
      },
      {
        args: ['list'],
        key: 'list' as const,
        text: 'Materialized pages: 2\n/openwiki/a.md  present  1 claims\n/openwiki/b.md  missing  —\nIssue: invalid /openwiki/a.md bad sidecar',
        exit: 2,
      },
      {
        args: ['show', '--page', target.page],
        key: 'show' as const,
        text: 'Page: /openwiki/a.md\nPage version: sha256:page\nClaims: 1\n- claim-1: A claim\n  repo://source.js (sha256:source)',
        exit: 0,
      },
      {
        args: ['update', '--page', target.page],
        key: 'update' as const,
        text: 'Updated /openwiki/a.md\nadded: 1 (claim-1)\nrevised: 0\nconfirmed: 0\nretracted: 0',
        exit: 0,
      },
      {
        args: ['check', '--page', target.page],
        key: 'check' as const,
        text: 'Page: /openwiki/a.md\nStatus: issues\n- evidence_changed claim=claim-1 repo://source.js',
        exit: 2,
      },
      {
        args: ['check', '--all'],
        key: 'checkAll' as const,
        text: 'Materialized pages checked: 1\nStatus: ok',
        exit: 0,
      },
    ];

    const encodeFixture = encodeEffect(fromJsonString(Unknown));

    for (const entry of cases) {
      const jsonOutput = yield* encodeFixture(results[entry.key]);

      for (const json of [false, true]) {
        const stdout = vi.fn<(value: string) => void>();
        const stderr = vi.fn<(value: string) => void>();

        const commands = {
          init: vi.fn<CliServices<never>['init']>(() => Effect.succeed(results.init)),
          changes: vi.fn<CliServices<never>['changes']>(() => Effect.succeed(results.changes)),
          list: vi.fn<CliServices<never>['list']>(() => Effect.succeed(results.list)),
          show: vi.fn<CliServices<never>['show']>(() => Effect.succeed(results.show)),
          check: vi.fn<CliServices<never>['check']>(() => Effect.succeed(results.check)),
          checkAll: vi.fn<CliServices<never>['checkAll']>(() => Effect.succeed(results.checkAll)),
          update: vi.fn<CliServices<never>['update']>(() => Effect.succeed({ result: results.update, summary })),
        };

        const services = {
          ...commands,
          cwd: '/repo',
          stdin: commandInput({ chunks: [Buffer.from('{}')] }),
        };

        const exit = yield* cliEffect({
          argv: json ? [...entry.args, '--json'] : entry.args,
          version: '0.1.0',
          services,
          output: {
            stdout,
            stderr,
          },
        });

        assert.strictEqual(exit, entry.exit);
        for (const [key, command] of toEntries(commands)) {
          expect(command).toHaveBeenCalledTimes(key === entry.key ? 1 : 0);
        }
        expect(stderr).not.toHaveBeenCalled();
        expect(stdout).toHaveBeenCalledExactlyOnceWith(json ? jsonOutput : entry.text);
      }
    }
  }),
);
