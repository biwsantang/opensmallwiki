import { layer as nodeChildProcess } from '@effect/platform-node/NodeChildProcessSpawner';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { assert, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { pipe } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as PlatformError from 'effect/PlatformError';
import { make } from 'effect/process/ChildProcess';
import { ChildProcessSpawner, make as makeSpawner } from 'effect/process/ChildProcessSpawner';
import { vi } from 'vitest';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { readWikiChanges } from '../adapters/outbound/git/WorkingTreeChanges.js';
import type { WikiIgnore } from '@opensmallwiki/core/wiki/change';

const noSpawn = makeSpawner(() => Effect.die('Git must not be started'));

it.effect('preserves the original ignore-loader failure', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root } = yield* scopedTestDirectory({ prefix: 'changes-' });
      const commands = yield* ChildProcessSpawner;

      const init = yield* commands.exitCode(make('git', ['init', '-q'], { cwd: root }));

      assert.strictEqual(init, 0);

      const commit = yield* commands.exitCode(
        make('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial'], {
          cwd: root,
        }),
      );

      assert.strictEqual(commit, 0);
      const cause = { message: 'ignore loader failed' };

      const failure = yield* Effect.flip(
        readWikiChanges({
          root,
          baseline: 'HEAD',
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Verify a foreign non-Error rejection is returned unchanged.
          loadIgnore: () => Promise.reject(cause),
        }),
      );

      assert.ok(failure._tag === 'ChangesExternalError');
      assert.strictEqual(failure.operation, 'ignore');
      assert.strictEqual(failure.cause, cause);
    }),
    Layer.provideMerge(nodeChildProcess, Layer.merge(nodeFileSystem, nodePath)),
  ),
);

it.effect.each([
  { name: 'empty', revision: '' },
  { name: 'dash-prefixed', revision: '-invalid' },
  { name: 'multiline', revision: 'HEAD\n' },
])('rejects a $name revision before reading the repository', ({ revision }) =>
  Effect.gen(function* () {
    const loadIgnore = vi.fn<() => Promise<WikiIgnore>>();

    const realPath = vi.fn<(path: string) => Effect.Effect<string>>(Effect.succeed);

    const fs = FileSystem.makeNoop({ realPath });

    const failure = yield* pipe(
      readWikiChanges({
        root: '.',
        baseline: revision,
        loadIgnore,
      }),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner, noSpawn),
      Effect.flip,
    );

    assert.propertyVal(failure, '_tag', 'ChangesError');
    assert.propertyVal(failure, 'message', 'A valid --since revision is required');

    assert.deepStrictEqual(realPath.mock.calls, []);
    assert.deepStrictEqual(loadIgnore.mock.calls, []);
  }),
);

it.effect('resolves the root through the provided filesystem before starting Git', () =>
  Effect.gen(function* () {
    const loadIgnore = vi.fn<() => Promise<WikiIgnore>>();

    const notFound = PlatformError.systemError({
      _tag: 'NotFound',
      module: 'FileSystem',
      method: 'realPath',
      pathOrDescriptor: '/missing',
    });

    const realPath = vi.fn<(path: string) => Effect.Effect<never, typeof notFound>>(() => Effect.fail(notFound));

    const fs = FileSystem.makeNoop({ realPath });

    const failure = yield* pipe(
      readWikiChanges({
        root: '/missing',
        baseline: 'HEAD',
        loadIgnore,
      }),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner, noSpawn),
      Effect.flip,
    );

    assert.strictEqual(failure, notFound);
    assert.deepStrictEqual(realPath.mock.calls, [['/missing']]);
    assert.deepStrictEqual(loadIgnore.mock.calls, []);
  }),
);
