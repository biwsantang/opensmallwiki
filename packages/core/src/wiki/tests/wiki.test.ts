import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { assert, it } from '@effect/vitest';
import { match as matchBoolean } from 'effect/Boolean';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Path from 'effect/Path';
import * as PlatformError from 'effect/PlatformError';
import { hasProperty } from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as String from 'effect/String';
import { scopedTestDirectory } from '../../../../../tests/support/effect-test-directory.js';
import { fileInfo } from '../../../../../tests/support/file-info.js';
import { ClaimsOperationFailure } from '../../claims/claims.errors.js';
import { listWikiProgram, wikiPages } from '../operations.js';
import { checkWikiEffect, listWikiEffect, WikiPages } from '../wiki.js';

const directoryOptions = { prefix: 'effect-wiki-' };
const wikiTestPlatform = [nodeFileSystem, nodePath, layerDigest] as const;

const wikiTestServices = wikiPages.pipe(Layer.provideMerge(Layer.mergeAll(...wikiTestPlatform)));

it.effect('discovers through an injected filesystem without following links', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const root = join('/', 'virtual-repository');
      const wiki = join(root, 'openwiki');
      const claims = join(wiki, '.claims');
      const visited: string[] = [];

      const fs = FileSystem.makeNoop({
        realPath: (path) => Effect.succeed(path),
        lstat: () => Effect.succeed(fileInfo('Directory')),
        readDirectoryEntries: (path) => {
          visited.push(path);
          return Effect.succeed(
            Match.value(path).pipe(
              Match.when(wiki, () => [
                { name: 'guide', type: 'Directory' as const },
                { name: 'linked.md', type: 'SymbolicLink' as const },
                { name: 'device.md', type: 'FIFO' as const },
                { name: '.hidden.md', type: 'File' as const },
              ]),
              Match.when(claims, () => [
                { name: 'guide', type: 'Directory' as const },
                { name: 'orphan.json', type: 'File' as const },
                { name: 'device.json', type: 'FIFO' as const },
              ]),
              Match.when(join(claims, 'guide'), () => [
                { name: 'setup.json', type: 'File' as const },
                { name: 'nested-orphan.json', type: 'File' as const },
              ]),
              Match.orElse(() => [
                { name: 'InDex.md', type: 'File' as const },
                { name: 'LOG.md', type: 'File' as const },
                { name: 'Instructions.md', type: 'File' as const },
                { name: 'setup.md', type: 'File' as const },
              ]),
            ),
          );
        },
      });

      const reader = Layer.succeed(
        WikiPages,
        WikiPages.of({
          show: () => Effect.succeed({ sidecar: null }),
          check: () => Effect.succeed({ issues: [] }),
        }),
      );

      const report = yield* checkWikiEffect({ rootInput: root }).pipe(
        Effect.provide(reader),
        Effect.provideService(FileSystem.FileSystem, fs),
      );

      assert.deepStrictEqual(visited, [wiki, join(wiki, 'guide'), claims, join(claims, 'guide')]);
      assert.strictEqual(report.pagesChecked, 1);
      assert.deepStrictEqual(report.issues, [
        { code: 'symlink_skipped', path: 'linked.md' },
        { code: 'unsupported_file_type', path: 'device.md' },
        { code: 'unsupported_file_type', path: '.claims/device.json' },
        { code: 'orphan_sidecar', page: '/openwiki/guide/nested-orphan.md' },
        { code: 'orphan_sidecar', page: '/openwiki/orphan.md' },
      ]);

      const denied = PlatformError.systemError({
        _tag: 'PermissionDenied',
        module: 'FileSystem',
        method: 'readDirectoryEntries',
        pathOrDescriptor: join(wiki, 'guide'),
      });

      const failingFs = FileSystem.makeNoop({
        realPath: (path) => Effect.succeed(path),
        lstat: () => Effect.succeed(fileInfo('Directory')),
        readDirectoryEntries: (path) =>
          path === wiki ? Effect.succeed([{ name: 'guide', type: 'Directory' as const }]) : Effect.fail(denied),
      });

      const failure = yield* Effect.flip(
        checkWikiEffect({ rootInput: root }).pipe(Effect.provide(reader), Effect.provideService(FileSystem.FileSystem, failingFs)),
      );

      assert.strictEqual(failure, denied);
    }),
    nodePath,
  ),
);

it.effect('preserves underlying Node errors at the delivery boundary', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root } = yield* scopedTestDirectory(directoryOptions);
      const failure = yield* Effect.flip(listWikiProgram({ root }));
      assert.strictEqual(failure.operation, 'list');
      const error = failure.cause;
      assert.ok(error instanceof Error);
      assert.ok(hasProperty(error, 'code'));
      assert.strictEqual(error.code, 'ENOENT');
      assert.match(error.message, /ENOENT.*openwiki/u);
    }),
    wikiTestServices,
  ),
);

it.effect('uses an injected page service and retains per-page errors', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const wiki = join(root, 'openwiki');
      yield* fs.makeDirectory(wiki);
      yield* fs.writeFileString(join(wiki, 'a.md'), '# A\n');
      yield* fs.writeFileString(join(wiki, 'b.md'), '# B\n');
      yield* fs.writeFileString(join(wiki, 'c.md'), '# C\n');
      yield* fs.writeFileString(join(wiki, 'index.md'), '# Index\n');
      yield* fs.writeFileString(join(wiki, '.claims'), 'not a directory');
      let messageReads = 0;
      // oxlint-disable-next-line arch/code-constructor -- The reader distinguishes a native Error accessor from a plain message object.
      const readError = new Error();
      Object.defineProperty(readError, 'message', {
        get() {
          messageReads++;
          return 'invalid sidecar';
        },
      });
      // oxlint-disable-next-line arch/code-constructor -- Retain the native Error vs primitive distinction when checking pages.
      const checkError = new Error('cannot check');

      const reader = Layer.succeed(
        WikiPages,
        WikiPages.of({
          show: (_root, page) =>
            matchBoolean(String.endsWith(page, 'a.md'), {
              onTrue: () =>
                Effect.succeed({
                  sidecar: { claims: ['one'] },
                }),
              onFalse: () =>
                Effect.fail(
                  ClaimsOperationFailure.make({
                    operation: 'show',
                    cause: String.endsWith(page, 'b.md') ? readError : { message: 'not an Error' },
                  }),
                ),
            }),
          check: (_root, page) =>
            matchBoolean(String.endsWith(page, 'a.md'), {
              onTrue: () =>
                Effect.succeed({
                  issues: [{ code: 'evidence_changed', claimId: 'one' }],
                }),
              onFalse: () =>
                Effect.fail(
                  ClaimsOperationFailure.make({
                    operation: 'check',
                    cause: String.endsWith(page, 'b.md') ? checkError : 'not an Error',
                  }),
                ),
            }),
        }),
      );

      const list = yield* Effect.provide(listWikiEffect({ rootInput: root }), reader);

      assert.deepStrictEqual(list.pages, [
        { page: '/openwiki/a.md', sidecar: 'present', claims: 1 },
        { page: '/openwiki/b.md', sidecar: 'invalid', claims: null },
        { page: '/openwiki/c.md', sidecar: 'invalid', claims: null },
      ]);
      assert.deepStrictEqual(list.issues, [
        { code: 'invalid_claims_directory' },
        {
          code: 'page_read_error',
          page: '/openwiki/b.md',
          message: 'invalid sidecar',
        },
        { code: 'page_read_error', page: '/openwiki/c.md', message: undefined },
      ]);
      assert.strictEqual(messageReads, 1);

      const report = yield* Effect.provide(checkWikiEffect({ rootInput: root }), reader);

      assert.strictEqual(report.status, 'issues');
      assert.strictEqual(report.pagesChecked, 3);
      assert.deepStrictEqual(report.issues, [
        { code: 'invalid_claims_directory' },
        { page: '/openwiki/a.md', code: 'evidence_changed', claimId: 'one' },
        {
          code: 'page_check_error',
          page: '/openwiki/b.md',
          message: 'cannot check',
        },
        {
          code: 'page_check_error',
          page: '/openwiki/c.md',
          message: undefined,
        },
      ]);
      // oxlint-disable-next-line arch/code-constructor -- A raw reader defect must not turn into a report finding.
      const defect = new Error('reader defect');

      const defectiveReader = Layer.succeed(
        WikiPages,
        WikiPages.of({
          show: () => Effect.die(defect),
          check: () => Effect.die(defect),
        }),
      );

      for (const program of [
        listWikiEffect({ rootInput: root }).pipe(Effect.asVoid),
        checkWikiEffect({ rootInput: root }).pipe(Effect.asVoid),
      ]) {
        const exit = yield* program.pipe(Effect.provide(defectiveReader), Effect.exit);

        assert.ok(Exit.isFailure(exit));
        const found = Cause.findDefect(exit.cause);
        assert.ok(Result.isSuccess(found));
        assert.strictEqual(found.success, defect);
      }
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);
