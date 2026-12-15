import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath, layerPosix as posixPathLayer, layerWin32 as windowsPathLayer } from '@effect/platform-node/NodePath';
import { assert, expect, it } from '@effect/vitest';
import { PageCatalogFailure } from '@opensmallwiki/core/wiki/catalog';
import { WikiRead } from '@opensmallwiki/core/wiki/read';
import { map } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as PlatformError from 'effect/PlatformError';
import { vi } from 'vitest';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { fileInfo } from '../../../../tests/support/file-info.js';
import { requestUrl } from '../../../../tests/support/request-url.js';
import { actionEffect as runAction } from '../adapters/inbound/runner/Action.js';
import { commentEffect } from '../adapters/outbound/github/PullRequestComments.js';
import { loadActionConfig } from '../infrastructure/ActionConfig.js';
import { PullRequestComments, RunnerOutput } from '../adapters/ActionServices.js';

const actionTestPlatform = [nodeFileSystem, nodePath, layerDigest] as const;

type CheckWiki = WikiRead['Service']['checkWiki'];

const actionEffect = ({
  env,
  deps,
}: {
  env: NodeJS.ProcessEnv;
  deps: {
    checkWiki: CheckWiki;
    log: (value: string) => void;
    error: (value: string) => void;
    commentRequest?: typeof fetch;
  };
}) => {
  const { checkWiki, log, error, commentRequest } = deps;
  return runAction({ env, config: loadActionConfig(env) }).pipe(
    Effect.provideService(PullRequestComments, { post: (options) => commentEffect({ ...options, request: commentRequest }) }),
    Effect.provideService(RunnerOutput, {
      log: (value) => Effect.sync(() => log(value)),
      error: (value) => Effect.sync(() => error(value)),
    }),
    Effect.provideService(WikiRead, {
      checkWiki,
      listPages: () => Effect.die('unexpected list'),
      showClaims: () => Effect.die('unexpected show'),
      checkClaims: () => Effect.die('unexpected page check'),
    }),
  );
};

const checkOk = Effect.sync(() => ({
  status: 'ok' as const,
  pagesChecked: 1,
  issues: [],
}));

function outputFixture() {
  const write = vi.fn<FileSystem.FileSystem['writeFileString']>(() => Effect.void);

  const fs = FileSystem.makeNoop({
    realPath: (path) => Effect.succeed(path),
    stat: () => Effect.succeed(fileInfo('File')),
    writeFileString: write,
  });

  return { fs, write };
}

it.effect.each([undefined, ''])('rejects a missing workspace path (%s)', (workspace) =>
  Effect.gen(function* () {
    const realPath = vi.fn<FileSystem.FileSystem['realPath']>();
    const fs = FileSystem.makeNoop({ realPath });
    const error = vi.fn<(message: string) => void>();
    const log = vi.fn<(message: string) => void>();

    const checkWiki = vi.fn<CheckWiki>(() => checkOk);

    const action = actionEffect({
      env: { GITHUB_WORKSPACE: workspace },
      deps: {
        checkWiki,
        log,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 1);
    expect(realPath).not.toHaveBeenCalled();
    expect(checkWiki).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith('Wiki check error: GITHUB_WORKSPACE is missing');
    expect(log).toHaveBeenCalledExactlyOnceWith('{"status":"error","pagesChecked":0,"issues":[]}');
  }),
);

it.effect.each([undefined, ''])('reports a missing PR event path (%s) without reading it', (eventPath) =>
  Effect.gen(function* () {
    const readFile = vi.fn<FileSystem.FileSystem['readFile']>();
    const error = vi.fn<(message: string) => void>();
    const { fs, write } = outputFixture();

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        GITHUB_OUTPUT: '/runner/output',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: 'pull_request',
        INPUT_COMMENT: 'true',
      },
      deps: {
        checkWiki: () => checkOk,
        log: () => undefined,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, { ...fs, readFile }),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 0);
    expect(readFile).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith('::warning::OpenSmallWiki could not post the PR comment: GITHUB_EVENT_PATH is missing');
    expect(write).toHaveBeenCalledExactlyOnceWith(
      '/runner/output',
      'status=ok\npages-checked=1\nerror-count=0\nwarning-count=0\ncomment-status=failed\n',
      { flag: 'a' },
    );
  }),
);

it.effect('reports a malformed PR event without failing the wiki check', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory({
        prefix: 'effect-action-',
      });

      const event = join(root, 'event.json');
      const output = join(root, 'output');
      const workspace = join(root, 'workspace');
      yield* fs.makeDirectory(workspace);
      yield* fs.writeFileString(event, '{');
      yield* fs.writeFileString(output, '');
      const error = vi.fn<(message: string) => void>();
      const log = vi.fn<(message: string) => void>();

      const action = actionEffect({
        env: {
          GITHUB_WORKSPACE: workspace,
          GITHUB_OUTPUT: output,
          GITHUB_EVENT_PATH: event,
          GITHUB_EVENT_NAME: 'pull_request',
          INPUT_COMMENT: 'true',
        },
        deps: {
          checkWiki: () => checkOk,
          log,
          error,
        },
      });

      const code = yield* action;

      assert.strictEqual(code, 0);
      assert.deepStrictEqual(log.mock.calls, [['{"status":"ok","pagesChecked":1,"issues":[]}']]);
      assert.strictEqual(error.mock.calls.length, 1);
      assert.include(error.mock.calls[0][0], '::warning::OpenSmallWiki could not post the PR comment');
      const outputText = yield* fs.readFileString(output);
      assert.include(outputText, 'comment-status=failed');
    }),
    [...actionTestPlatform],
  ),
);

it.effect.each([
  { event: 'null' },
  { event: '[]' },
  { event: '{"number":"1"}' },
  { event: '{"number":1.5}' },
  { event: '{"number":9007199254740992}' },
  { event: '{"pull_request":{"number":"2"},"number":1}' },
  { event: '{"pull_request":{"number":0},"number":1}' },
])('rejects PR event $event without failing the wiki check', ({ event }) =>
  Effect.gen(function* () {
    const error = vi.fn<(message: string) => void>();

    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      readFile: () => Effect.succeed(Buffer.from(event)),
    });

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        GITHUB_EVENT_PATH: '/runner/event',
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'a/b',
        INPUT_COMMENT: 'true',
      },
      deps: {
        checkWiki: () => checkOk,
        log: () => undefined,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(error.mock.calls, [['::warning::OpenSmallWiki could not post the PR comment: invalid pull request context']]);
  }),
);

it.effect.each([
  { event: '{"number":1}', number: 1 },
  { event: '{"number":9007199254740991}', number: 9_007_199_254_740_991 },
  { event: '{"pull_request":{"number":2},"number":1}', number: 2 },
  { event: '{"pull_request":{"number":null},"number":1}', number: 1 },
])('keeps comment delivery failures nonfatal and reports them for $event', ({ event, number }) => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }));

  return Effect.gen(function* () {
    const error = vi.fn<(message: string) => void>();
    const log = vi.fn<(message: string) => void>();

    const write = vi.fn<FileSystem.FileSystem['writeFileString']>(() => Effect.void);

    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      stat: () => Effect.succeed(fileInfo('File')),
      readFile: () => Effect.succeed(Buffer.from(event)),
      writeFileString: write,
    });

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        GITHUB_OUTPUT: '/runner/output',
        GITHUB_EVENT_PATH: '/runner/event',
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'a/b',
        INPUT_COMMENT: 'true',
        INPUT_COMMENT_ON: 'always',
        INPUT_GITHUB_TOKEN: 'token',
      },
      deps: {
        checkWiki: () => checkOk,
        commentRequest: fetchMock,
        log,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(
      map(fetchMock.mock.calls, ([input]) => requestUrl({ input })),
      ['https://api.github.com/user', `https://api.github.com/repos/a/b/issues/${number}/comments?per_page=100&page=1`],
    );
    expect(error).toHaveBeenCalledExactlyOnceWith(
      '::warning::OpenSmallWiki could not post the PR comment: comment lookup failed (HTTP 403)',
    );
    expect(log).toHaveBeenCalledExactlyOnceWith('{"status":"ok","pagesChecked":1,"issues":[]}');
    expect(write).toHaveBeenCalledExactlyOnceWith(
      '/runner/output',
      'status=ok\npages-checked=1\nerror-count=0\nwarning-count=0\ncomment-status=failed\n',
      { flag: 'a' },
    );
  });
});

it.effect.each([
  { scenario: 'both appends succeed', failure: undefined, exitCode: 0 },
  {
    scenario: 'summary append fails',
    failure: {
      file: 'summary',
      label: 'job summary',
    },
    exitCode: 0,
  },
  {
    scenario: 'output append fails',
    failure: {
      file: 'output',
      label: 'Action output',
    },
    exitCode: 1,
  },
])('writes runner files in order when $scenario', ({ failure, exitCode }) =>
  Effect.gen(function* () {
    const error = vi.fn<(message: string) => void>();
    const log = vi.fn<(message: string) => void>();
    const { fs, write } = outputFixture();

    const failedPath = failure === undefined ? undefined : `/runner/${failure.file}`;

    write.mockImplementation((path) =>
      matchBoolean(path === failedPath, {
        onTrue: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: 'PermissionDenied',
              module: 'FileSystem',
              method: 'writeFileString',
              pathOrDescriptor: path,
              cause: new Error('append denied'),
            }),
          ),
        onFalse: () => Effect.void,
      }),
    );

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        GITHUB_OUTPUT: '/runner/output',
        GITHUB_STEP_SUMMARY: '/runner/summary',
      },
      deps: {
        checkWiki: () => checkOk,
        log,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, exitCode);

    assert.deepStrictEqual(error.mock.calls, failure === undefined ? [] : [[`Cannot write ${failure.label}: append denied`]]);
    expect(log).toHaveBeenCalledExactlyOnceWith('{"status":"ok","pagesChecked":1,"issues":[]}');
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenNthCalledWith(1, '/runner/summary', expect.stringContaining('OpenSmallWiki'), { flag: 'a' });
    expect(write).toHaveBeenNthCalledWith(
      2,
      '/runner/output',
      'status=ok\npages-checked=1\nerror-count=0\nwarning-count=0\ncomment-status=skipped\n',
      { flag: 'a' },
    );
    const [summaryWrite, outputWrite] = write.mock.invocationCallOrder;
    const [reportLog] = log.mock.invocationCallOrder;
    assert.isBelow(summaryWrite, reportLog);
    assert.isBelow(reportLog, outputWrite);
  }),
);

it.effect.each([
  {
    failOn: 'invalid',
    comment: 'invalid',
    commentOn: 'invalid',
    message: 'fail-on must be warning, error, or none',
  },
  {
    failOn: 'warning',
    comment: 'invalid',
    commentOn: 'invalid',
    message: 'comment must be true or false',
  },
  {
    failOn: 'warning',
    comment: 'false',
    commentOn: 'invalid',
    message: 'comment-on must be issues or always',
  },
])('checks runner inputs in order ($failOn, $comment, $commentOn)', ({ failOn, comment, commentOn, message }) =>
  Effect.gen(function* () {
    const error = vi.fn<(message: string) => void>();
    const { fs, write } = outputFixture();

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        GITHUB_OUTPUT: '/runner/output',
        INPUT_FAIL_ON: failOn,
        INPUT_COMMENT: comment,
        INPUT_COMMENT_ON: commentOn,
      },
      deps: {
        checkWiki: () => Effect.die('unexpected check'),
        log: () => undefined,
        error,
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 1);
    expect(error).toHaveBeenCalledExactlyOnceWith(`Wiki check error: ${message}`);
    expect(write).toHaveBeenCalledExactlyOnceWith(
      '/runner/output',
      'status=error\npages-checked=0\nerror-count=0\nwarning-count=0\ncomment-status=skipped\n',
      { flag: 'a' },
    );
  }),
);

it.effect('uses Windows containment rules for resolved Action output paths', () =>
  Effect.gen(function* () {
    const errors: string[] = [];
    const writes: string[] = [];
    const output = String.raw`D:\runner\output`;
    const summary = String.raw`C:\runner\summary`;

    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path === summary ? String.raw`c:\WORKSPACE\summary` : path),
      stat: () => Effect.succeed(fileInfo('File')),
      writeFileString: (path) =>
        Effect.sync(() => {
          writes.push(path);
        }),
    });

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: String.raw`C:\workspace`,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
      deps: {
        checkWiki: () => Effect.die('unexpected check'),
        log: () => undefined,
        error: (value) => errors.push(value),
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(windowsPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 1);
    assert.deepStrictEqual(errors, ['Wiki check error: summary must be outside the workspace']);
    assert.deepStrictEqual(writes, [output]);
  }),
);

it.effect('treats empty Action inputs as their defaults', () =>
  Effect.gen(function* () {
    const checked: string[] = [];
    const errors: string[] = [];

    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
    });

    const action = actionEffect({
      env: {
        GITHUB_WORKSPACE: '/workspace',
        INPUT_ROOT: '',
        INPUT_FAIL_ON: '',
        INPUT_COMMENT: '',
        INPUT_COMMENT_ON: '',
      },
      deps: {
        checkWiki: (root) => {
          checked.push(root);
          return Effect.succeed({
            status: 'issues',
            pagesChecked: 1,
            issues: [{ code: 'evidence_changed' }],
          });
        },
        log: () => undefined,
        error: (value) => errors.push(value),
      },
    });

    const code = yield* action.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
    );

    assert.strictEqual(code, 1);
    assert.deepStrictEqual(checked, ['/workspace']);
    assert.deepStrictEqual(errors, []);
  }),
);

it.effect('preserves external check failures in Action output', () =>
  Effect.gen(function* () {
    let reads = 0;
    const failure = new Error();
    Object.defineProperty(failure, 'message', {
      get() {
        reads++;
        return 'check failed';
      },
    });

    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
    });

    let conversions = 0;

    const custom = {
      toString() {
        conversions++;
        return 'custom failure';
      },
    };

    const platform = PlatformError.systemError({
      _tag: 'PermissionDenied',
      module: 'FileSystem',
      method: 'readFile',
      pathOrDescriptor: '/wiki',
      cause: new Error('host failure'),
    });

    const taggedExternal = {
      _tag: 'ActionCheckError',
      cause: { message: 'not the external message' },
      toString: () => 'external tag',
    };

    for (const [cause, expected] of [
      [failure, 'check failed'],
      ['offline', 'offline'],
      [null, 'null'],
      [custom, 'custom failure'],
      [platform, 'host failure'],
      [taggedExternal, 'external tag'],
    ] as const) {
      const errors: string[] = [];
      const logs: string[] = [];

      const action = actionEffect({
        env: { GITHUB_WORKSPACE: '/workspace' },
        deps: {
          checkWiki: () => Effect.fail(PageCatalogFailure.make({ cause })),
          log: (value) => logs.push(value),
          error: (value) => errors.push(value),
        },
      });

      const code = yield* action.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provide(Layer.merge(posixPathLayer, layerDigest)),
      );

      assert.strictEqual(code, 1);
      assert.deepStrictEqual(errors, [`Wiki check error: ${expected}`]);
      assert.deepStrictEqual(logs, ['{"status":"error","pagesChecked":0,"issues":[]}']);
    }
    assert.strictEqual(reads, 1);
    assert.strictEqual(conversions, 1);
  }),
);
