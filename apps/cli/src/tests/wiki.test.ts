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
import { checkWiki, listPages } from '@opensmallwiki/core';
import { ClaimReader, ClaimReadFailure } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { listWikiProgram } from '../adapters/outbound/checkout/WikiPageQueries.js';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { fileInfo } from '../../../../tests/support/file-info.js';
import { wikiPages } from '../infrastructure/CliLayer.js';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';

const checkWikiEffect = ({ rootInput }: { rootInput: string }) => checkWiki({ rootInput }).pipe(Effect.provide(checkoutPageCatalog));
const listWikiEffect = ({ rootInput }: { rootInput: string }) => listPages({ rootInput }).pipe(Effect.provide(checkoutPageCatalog));

const directoryOptions = { prefix: 'effect-wiki-' };
const wikiTestPlatform = [nodeFileSystem, nodePath, layerDigest] as const;

const wikiTestServices = Layer.merge(wikiPages, checkoutPageCatalog).pipe(Layer.provideMerge(Layer.mergeAll(...wikiTestPlatform)));
const evidence = Layer.succeed(EvidenceSource, {
  supports: () => true,
  observe: ({ resource }) => Effect.succeed({ resource, version: 'updated' }),
});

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

      const reader = Layer.succeed(ClaimReader, {
        open: () =>
          Effect.succeed({
            root,
            sidecar: { schemaVersion: 1, pageVersion: 'same', claims: [] },
            readPageVersion: Effect.succeed('same'),
          }),
      });

      const report = yield* checkWikiEffect({ rootInput: root }).pipe(
        Effect.provide(Layer.merge(reader, evidence)),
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
        checkWikiEffect({ rootInput: root }).pipe(
          Effect.provide(Layer.merge(reader, evidence)),
          Effect.provideService(FileSystem.FileSystem, failingFs),
        ),
      );

      assert.strictEqual(failure.cause, denied);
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
      const readError = new Error();
      Object.defineProperty(readError, 'message', {
        get() {
          messageReads++;
          return 'invalid sidecar';
        },
      });
      const checkError = new Error('cannot check');

      const reader = (failure: Error) =>
        Layer.succeed(ClaimReader, {
          open: ({ page }) =>
            matchBoolean(String.endsWith(page, 'a.md'), {
              onTrue: () =>
                Effect.succeed({
                  root,
                  sidecar: {
                    schemaVersion: 1 as const,
                    pageVersion: 'same',
                    claims: [{ id: 'one', statement: 'One', evidence: [{ resource: 'repo://file', version: 'stored' }] }],
                  },
                  readPageVersion: Effect.succeed('same'),
                }),
              onFalse: () =>
                Effect.fail(ClaimReadFailure.make({ cause: String.endsWith(page, 'b.md') ? failure : { message: 'not an Error' } })),
            }),
        });

      const list = yield* Effect.provide(listWikiEffect({ rootInput: root }), reader(readError));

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

      const report = yield* Effect.provide(checkWikiEffect({ rootInput: root }), Layer.merge(reader(checkError), evidence));

      assert.strictEqual(report.status, 'issues');
      assert.strictEqual(report.pagesChecked, 3);
      assert.deepStrictEqual(report.issues, [
        { code: 'invalid_claims_directory' },
        { page: '/openwiki/a.md', code: 'evidence_changed', claimId: 'one', resource: 'repo://file' },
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
      const defect = new Error('reader defect');

      const defectiveReader = Layer.merge(Layer.succeed(ClaimReader, { open: () => Effect.die(defect) }), evidence);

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
