import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { assert, it } from '@effect/vitest';
import { layerWebCrypto } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Path from 'effect/Path';
import * as PlatformError from 'effect/PlatformError';
import * as Schema from 'effect/Schema';
import * as EffectString from 'effect/String';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { ClaimsError, SidecarValidationError } from '@opensmallwiki/core/claims/error';
import { errorMessage } from '@opensmallwiki/shared-utils/platform-error';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { fileInfo } from '../../../../tests/support/file-info.js';
import { updateEffect } from '../adapters/outbound/checkout/CheckoutClaimUpdate.js';
import { checkEffect, evidenceAdapter, showEffect } from '../adapters/outbound/checkout/CheckoutClaimReader.js';
import { applyDecisionsEffect } from '../../../../packages/core/src/wiki/application/ClaimDecisions.js';
import { checkoutClaimCommitter } from '../adapters/outbound/checkout/CheckoutClaimCommitter.js';
import { EvidenceExternalError, unwrapEvidenceFailure } from '../adapters/outbound/checkout/EvidenceErrors.js';
import {
  checkoutEvidenceSource,
  evidenceIssuesEffect,
  EvidenceRepository,
  resolveEvidenceEffect,
  safePathEffect,
  supportedEvidence,
} from '../adapters/outbound/checkout/CheckoutEvidence.js';
import type { UpdateAdapter } from '../adapters/outbound/checkout/CheckoutClaimUpdate.js';
import type { Evidence, EvidenceAdapter } from '../adapters/outbound/checkout/CheckoutEvidence.js';

const directoryOptions = { prefix: 'effect-evidence-' };

const claimsTestPlatform = [nodeFileSystem, nodePath, layerWebCrypto, layerDigest] as const;

const hash = `repo-file-v1:sha256:${EffectString.repeat('a', 64)}`;

const decodeSidecarFixture = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const testRepository = (overrides: Partial<EvidenceAdapter> = {}) =>
  Layer.succeed(
    EvidenceRepository,
    EvidenceRepository.of({
      parse: () => ({ path: 'file' }),
      parseLineVersion: () => false,
      error: (message) => evidenceAdapter.error(message),
      resolve: () => Promise.resolve(null),
      ...overrides,
    }),
  );

const pageReadTestLayers = [nodeFileSystem, nodePath, layerDigest, testRepository()] as const;

it.effect('applies sparse decisions without mutating the existing claims', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      yield* fs.writeFileString(join(root, 'file'), 'data');

      const old = [
        {
          id: 'keep',
          statement: 'unchanged',
          evidence: [{ resource: 'repo://file', version: hash }],
        },
        {
          id: 'revise',
          statement: 'before',
          evidence: [{ resource: 'repo://file', version: hash }],
        },
        {
          id: 'remove',
          statement: 'remove',
          evidence: [{ resource: 'repo://file', version: hash }],
        },
      ];

      const result = yield* applyDecisionsEffect({
        root,
        oldClaims: old,
        input: {
          claims: [
            {
              id: 'revise',
              statement: 'after',
              evidence: [{ resource: 'repo://file' }],
            },
            { statement: 'new', evidence: [{ resource: 'repo://file' }] },
          ],
          retractedClaimIds: ['remove'],
        },
      });

      assert.deepStrictEqual(result.claims[0], old[0]);
      assert.strictEqual(result.claims[1].statement, 'after');
      assert.strictEqual(result.claims[2].id, result.summary.added[0]);
      assert.match(result.claims[2].id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
      assert.deepStrictEqual(result.summary.revised, ['revise']);
      assert.deepStrictEqual(result.summary.retracted, ['remove']);
      assert.strictEqual(old[1].statement, 'before');
      assert.strictEqual(old.length, 3);

      const errorProgram = applyDecisionsEffect({
        root,
        oldClaims: old,
        input: {
          confirmedClaimIds: ['keep'],
          retractedClaimIds: ['keep'],
        },
      });

      const error = yield* Effect.flip(errorProgram);
      assert.strictEqual(errorMessage(error), 'Duplicate decision or unknown Claim ID');
      assert.strictEqual(old.length, 3);
      let reads = 0;

      const changingId = {
        get id() {
          reads++;
          return reads < 4 ? 'revise' : 42;
        },
        statement: 'updated',
        evidence: [{ resource: 'repo://file' }],
      };

      const changingIdProgram = applyDecisionsEffect({
        root,
        oldClaims: old,
        input: { claims: [changingId] },
      });

      const changedIdError = yield* Effect.flip(changingIdProgram);
      assert.strictEqual(errorMessage(changedIdError), 'Duplicate decision or unknown Claim ID');
      assert.strictEqual(reads, 4);
    }).pipe(Effect.provideServiceEffect(EvidenceSource, checkoutEvidenceSource)),
    [
      nodeFileSystem,
      nodePath,
      layerWebCrypto,
      testRepository({
        resolve: (_root, resource) => Promise.resolve({ resource, version: hash }),
      }),
    ],
  ),
);

test.each([
  { range: undefined, lineRange: false },
  { range: null, lineRange: false },
  { range: false, lineRange: false },
  { range: 0, lineRange: false },
  { range: '', lineRange: false },
  { range: true, lineRange: true },
  { range: 1, lineRange: true },
  { range: 'lines', lineRange: true },
  { range: {}, lineRange: true },
])('uses range $range to select line checking: $lineRange', ({ range, lineRange }) => {
  const adapter = {
    ...evidenceAdapter,
    parse: () => ({ path: 'file', range }),
    parseLineVersion: (version: string) => version === 'line',
  };

  assert.strictEqual(
    supportedEvidence({
      item: {
        resource: 'repo://file',
        version: 'line',
      },
      adapter,
    }),
    lineRange,
  );
  assert.strictEqual(
    supportedEvidence({
      item: {
        resource: 'repo://file',
        version: hash,
      },
      adapter,
    }),
    !lineRange,
  );
});

test('treats parser and version-check exceptions as unsupported evidence', () => {
  const item = { resource: 'repo://file', version: 'line' };

  const parseFailure = {
    ...evidenceAdapter,
    parse: () => {
      throw null;
    },
  };

  const rangeFailure = {
    ...evidenceAdapter,
    parse: () => ({
      path: 'file',
      get range() {
        throw ClaimsError.make({
          message: 'range unavailable',
          code: 'invalid',
        });
      },
    }),
  };

  const versionFailure = {
    ...evidenceAdapter,
    parse: () => ({ path: 'file', range: true }),
    parseLineVersion: () => {
      throw ClaimsError.make({
        message: 'version unavailable',
        code: 'invalid',
      });
    },
  };

  assert.isFalse(supportedEvidence({ item, adapter: parseFailure }));
  assert.isFalse(supportedEvidence({ item, adapter: rangeFailure }));
  assert.isFalse(supportedEvidence({ item, adapter: versionFailure }));
  assert.isFalse(
    supportedEvidence({
      item: {
        resource: item.resource,
        get version(): string {
          throw ClaimsError.make({
            message: 'version field unavailable',
            code: 'invalid',
          });
        },
      },
      adapter: evidenceAdapter,
    }),
  );
});

it.effect('checks path components with the provided filesystem', () => {
  const denied = PlatformError.systemError({
    _tag: 'PermissionDenied',
    module: 'FileSystem',
    method: 'lstat',
    pathOrDescriptor: '/repo/denied',
  });

  const directory = fileInfo('Directory');
  const linkInfo = fileInfo('SymbolicLink');

  const lstat = vi.fn<FileSystem.FileSystem['lstat']>((path) =>
    Match.value(path).pipe(
      Match.when('/repo/denied', () => Effect.fail(denied)),
      Match.whenOr('/repo/missing', '/repo/dir/missing', (missingPath) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: 'NotFound',
            module: 'FileSystem',
            method: 'lstat',
            pathOrDescriptor: missingPath,
          }),
        ),
      ),
      Match.when('/repo/link', () => Effect.succeed(linkInfo)),
      Match.orElse(() => Effect.succeed(directory)),
    ),
  );

  const fs = FileSystem.makeNoop({ lstat });

  const layers = [testRepository(), Layer.succeed(FileSystem.FileSystem, fs), Path.layer] as const;

  return Effect.provide(
    Effect.gen(function* () {
      const value = yield* safePathEffect({
        root: '/repo',
        parts: ['dir', 'missing', 'child'],
        allowMissing: true,
      });

      assert.strictEqual(value, '/repo/dir/missing/child');
      assert.deepStrictEqual(lstat.mock.calls, [['/repo/dir'], ['/repo/dir/missing']]);

      const link = yield* Effect.flip(
        safePathEffect({
          root: '/repo',
          parts: ['link', 'child'],
          allowMissing: true,
        }),
      );

      assert.strictEqual(errorMessage(link), 'Symlink path is not supported');

      const deniedResult = yield* Effect.flip(
        safePathEffect({
          root: '/repo',
          parts: ['denied', 'child'],
          allowMissing: true,
        }),
      );

      assert.strictEqual(deniedResult, denied);

      const missingResult = yield* Effect.flip(safePathEffect({ root: '/repo', parts: ['missing'] }));

      assert.strictEqual(PlatformError.isPlatformError(missingResult) && missingResult.reason._tag, 'NotFound');
      assert.deepStrictEqual(lstat.mock.calls, [['/repo/dir'], ['/repo/dir/missing'], ['/repo/link'], ['/repo/denied'], ['/repo/missing']]);
    }),
    [...layers],
  );
});

it.effect('update validates before writes and returns saved summary', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const wiki = join(root, 'openwiki');
      const markdown = join(wiki, 'a.md');
      const packageJson = join(root, 'package.json');
      yield* fs.makeDirectory(wiki);
      yield* fs.writeFileString(markdown, '# A\n');
      yield* fs.writeFileString(join(root, 'file'), 'source');
      yield* fs.writeFileString(packageJson, '{"version":"0.1.0"}');

      const evidence: Evidence = { resource: 'repo://file', version: hash };

      const resolve = vi.fn<EvidenceAdapter['resolve']>().mockResolvedValue(evidence);

      const pageLayer = testRepository({ resolve });
      const updateLayer = Layer.merge(checkoutClaimCommitter, pageLayer);
      const provideUpdate = Effect.provide(updateLayer);

      const projectMetadata = vi.fn<UpdateAdapter<never>['projectMetadata']>((current) => Effect.succeed(current));

      const adapter: UpdateAdapter<never> = {
        packageJsonUrl: pathToFileURL(packageJson),
        projectMetadata,
        uncertain: () => assert.fail('No save should have an uncertain outcome'),
      };

      const target = { root, page: '/openwiki/a.md' };

      const invalidProgram = updateEffect({
        ...target,
        decisions: { bad: [] },
        adapter,
      });

      const invalid = yield* invalidProgram.pipe(provideUpdate, Effect.flip);

      assert.match(errorMessage(invalid) ?? '', /Expected claims/u);
      expect(resolve).not.toHaveBeenCalled();

      const duplicateProgram = updateEffect({
        ...target,
        decisions: {
          claims: [
            {
              statement: 'Fact',
              evidence: [{ resource: 'repo://file' }, { resource: 'repo://%66ile' }, { resource: 'repo://unused' }],
            },
          ],
        },
        adapter,
      });

      const duplicate = yield* duplicateProgram.pipe(provideUpdate, Effect.flip);

      assert.strictEqual(errorMessage(duplicate), 'Invalid or duplicate evidence resource');
      const canonicalRoot = yield* fs.realPath(root);
      assert.deepStrictEqual(resolve.mock.calls, [
        [canonicalRoot, 'repo://file', undefined],
        [canonicalRoot, 'repo://%66ile', undefined],
      ]);
      expect(projectMetadata).not.toHaveBeenCalled();

      const projectionFailure = SidecarValidationError.make({
        message: 'projection failed',
      });

      const failedProjectionProgram = updateEffect({
        ...target,
        decisions: {},
        adapter: {
          ...adapter,
          projectMetadata: () => Effect.fail(projectionFailure),
        },
      });

      const captureProjectionFailure = Effect.catchTag(failedProjectionProgram, 'SidecarValidationError', Effect.succeed);

      const failedProjection = yield* Effect.provide(captureProjectionFailure, updateLayer);

      assert.strictEqual(failedProjection, projectionFailure);
      const pageContent = yield* fs.readFileString(markdown);
      assert.strictEqual(pageContent, '# A\n');
      const wikiFiles = yield* fs.readDirectory(wiki);
      assert.deepStrictEqual(wikiFiles, ['a.md']);

      const saved = yield* Effect.provide(
        updateEffect({
          ...target,
          decisions: {
            claims: [{ statement: 'Fact', evidence: [{ resource: 'repo://file' }] }],
          },
          adapter,
        }),
        updateLayer,
      );

      expect(projectMetadata).toHaveBeenCalledExactlyOnceWith(
        Buffer.from('# A\n'),
        '/openwiki/a.md',
        saved.result.sidecar.claims,
        saved.result.sidecar.verification,
      );
      assert.deepStrictEqual(saved.summary.added, [saved.result.sidecar.claims[0].id]);

      const sidecarContent = yield* fs.readFileString(join(wiki, '.claims', 'a.json'));

      const stored = yield* decodeSidecarFixture(sidecarContent);
      assert.deepStrictEqual(stored, saved.result.sidecar);
      const checked = yield* Effect.provide(checkEffect(target), pageLayer);
      assert.strictEqual(checked.status, 'ok');
    }),
    [...claimsTestPlatform],
  ),
);

it.effect('rejects invalid decision shapes before looking up the page', () => {
  const realPath = vi.fn<FileSystem.FileSystem['realPath']>();
  const fs = FileSystem.makeNoop({ realPath });

  return Effect.provide(
    Effect.gen(function* () {
      const adapter: UpdateAdapter<never> = {
        packageJsonUrl: pathToFileURL('/repo/package.json'),
        projectMetadata: () => assert.fail('Metadata must not be projected'),
        uncertain: () => assert.fail('Save must not be attempted'),
      };

      const invalidProgram = updateEffect({
        root: '/repo',
        page: '/openwiki/missing.md',
        decisions: { claims: 'invalid' },
        adapter,
      });

      const invalid = yield* Effect.flip(invalidProgram);
      assert.strictEqual(errorMessage(invalid), 'Expected claims, confirmedClaimIds and retractedClaimIds arrays');
      expect(realPath).not.toHaveBeenCalled();
    }),
    [
      Layer.provide(checkoutClaimCommitter, Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, fs), layerWebCrypto, nodePath)),
      layerDigest,
      layerWebCrypto,
      testRepository(),
      Path.layer,
      Layer.succeed(FileSystem.FileSystem, fs),
    ],
  );
});

it.effect('reads and checks pages and rejects malformed sidecars', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const wiki = join(root, 'openwiki');
      const markdown = join(wiki, 'a.md');
      yield* fs.makeDirectory(join(wiki, '.claims'), { recursive: true });
      yield* fs.writeFileString(markdown, '# A\n');
      const target = { root, page: '/openwiki/a.md' };
      const initial = yield* showEffect(target);
      assert.isNull(initial.sidecar);
      const missing = yield* checkEffect(target);
      assert.deepStrictEqual(missing.issues, [{ code: 'sidecar_missing' }]);
      const sidecar = join(wiki, '.claims', 'a.json');
      yield* fs.writeFileString(sidecar, '{"schemaVersion":1,"schemaVersion":1}');
      const duplicate = yield* Effect.flip(showEffect(target));
      assert.strictEqual(errorMessage(duplicate.cause), 'Cannot read sidecar: Duplicate JSON property');
      yield* fs.writeFileString(
        sidecar,
        '{"schemaVersion":1,"pageVersion":"sha256:aa1237b773c38dbddef583c4868aaea7a44c5237ea7923aecca5513764b42d80","claims":[]}',
      );
      const current = yield* checkEffect(target);
      assert.strictEqual(current.status, 'ok');
      yield* fs.writeFileString(markdown, 'changed');
      const changed = yield* checkEffect(target);
      assert.deepStrictEqual(changed.issues, [{ code: 'page_changed' }]);
    }),
    [...pageReadTestLayers],
  ),
);

it.effect('classifies unsupported, changed and unresolved evidence in order', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      yield* fs.writeFileString(join(root, 'file'), 'data');

      const changed = {
        resource: 'repo://changed',
        version: `${hash}changed`,
      };

      const hostFailure = PlatformError.systemError({
        _tag: 'PermissionDenied',
        module: 'FileSystem',
        method: 'readFile',
        pathOrDescriptor: '/file',
        cause: new Error('host failure'),
      });

      const resolve = vi
        .fn<EvidenceAdapter['resolve']>()
        .mockResolvedValueOnce({ resource: 'repo://current', version: hash })
        .mockResolvedValueOnce(changed)
        .mockRejectedValueOnce(new Error('missing'))
        .mockRejectedValueOnce({ message: 'object failure' })
        .mockRejectedValueOnce('primitive failure')
        .mockRejectedValueOnce(null)
        .mockRejectedValueOnce(hostFailure)
        .mockResolvedValueOnce(changed);

      const layer = testRepository({ resolve });

      const claims = [
        {
          id: 'one',
          evidence: [
            { resource: 'repo://unsupported', version: 'old' },
            { resource: 'repo://current', version: hash },
            { resource: 'repo://changed', version: hash },
            { resource: 'repo://missing', version: hash },
            { resource: 'repo://object', version: hash },
            { resource: 'repo://primitive', version: hash },
            { resource: 'repo://null', version: hash },
            { resource: 'repo://platform', version: hash },
          ],
        },
        {
          id: 'two',
          evidence: [{ resource: 'repo://changed', version: hash }],
        },
      ];

      const issues = yield* evidenceIssuesEffect({ root, claims }).pipe(Effect.provide(layer));

      assert.deepStrictEqual(resolve.mock.calls, [
        [root, 'repo://current', hash],
        [root, 'repo://changed', hash],
        [root, 'repo://missing', hash],
        [root, 'repo://object', hash],
        [root, 'repo://primitive', hash],
        [root, 'repo://null', hash],
        [root, 'repo://platform', hash],
        [root, 'repo://changed', hash],
      ]);
      assert.deepStrictEqual(issues, [
        {
          code: 'evidence_version_unsupported',
          claimId: 'one',
          resource: 'repo://unsupported',
        },
        {
          code: 'evidence_changed',
          claimId: 'one',
          resource: 'repo://changed',
        },
        {
          code: 'evidence_unresolved',
          claimId: 'one',
          resource: 'repo://missing',
          message: 'missing',
        },
        {
          code: 'evidence_unresolved',
          claimId: 'one',
          resource: 'repo://object',
          message: 'object failure',
        },
        {
          code: 'evidence_unresolved',
          claimId: 'one',
          resource: 'repo://primitive',
          message: undefined,
        },
        {
          code: 'evidence_unresolved',
          claimId: 'one',
          resource: 'repo://null',
          message: undefined,
        },
        {
          code: 'evidence_unresolved',
          claimId: 'one',
          resource: 'repo://platform',
          message: 'host failure',
        },
        {
          code: 'evidence_changed',
          claimId: 'two',
          resource: 'repo://changed',
        },
      ]);
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);

it.effect('retains external resolver failures without inspecting them', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      yield* fs.writeFileString(join(root, 'file'), 'data');

      const accessor = Object.defineProperty({}, 'message', {
        get() {
          assert.fail('message was read');
        },
      });

      const revoked = Proxy.revocable({}, {});
      revoked.revoke();

      const lookalike = { _tag: 'EvidenceExternalError', cause: accessor };
      assert.strictEqual(unwrapEvidenceFailure(lookalike), lookalike);

      const resolve = vi.fn<EvidenceAdapter['resolve']>().mockResolvedValue(null);

      const layer = testRepository({ resolve });

      const resolving = resolveEvidenceEffect({
        root,
        resource: 'repo://file',
      });

      const captureFailure = resolving.pipe(Effect.provide(layer), Effect.flip);

      for (const cause of [undefined, null, false, 0, '', accessor, revoked.proxy]) {
        resolve.mockRejectedValueOnce(cause);
        const result = yield* captureFailure;

        const failure = Match.value(result).pipe(
          Match.when(Match.instanceOf(EvidenceExternalError), (error) => error),
          Match.orElse(() => assert.fail('expected an external evidence failure')),
        );

        assert.isTrue(Object.hasOwn(failure, 'cause'));
        assert.strictEqual(failure.cause, cause);
        assert.strictEqual(unwrapEvidenceFailure(failure), cause);
      }
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);

it.effect('rejects unsafe paths and symlinks before invoking resolver', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const file = join(root, 'file');
      yield* fs.writeFileString(file, 'data');
      yield* fs.symlink(file, join(root, 'link'));

      const resolve = vi.fn<EvidenceAdapter['resolve']>().mockResolvedValue(null);

      const layer = testRepository({
        parse: (resource) => evidenceAdapter.parse(resource),
        resolve,
      });

      const result = yield* Effect.flip(resolveEvidenceEffect({ root, resource: 'repo://.git/config' }).pipe(Effect.provide(layer)));

      assert.strictEqual(errorMessage(result), 'Invalid evidence path');
      for (const resource of ['repo://.GiT/config', 'repo://dir/%2e%2e/file', 'repo://dir//file', 'repo://dir%5cfile']) {
        const failure = yield* Effect.flip(resolveEvidenceEffect({ root, resource }).pipe(Effect.provide(layer)));

        assert.strictEqual(errorMessage(failure), 'Invalid evidence path');
      }

      const malformed = yield* Effect.flip(resolveEvidenceEffect({ root, resource: 'repo://%FF' }).pipe(Effect.provide(layer)));

      assert.strictEqual(errorMessage(malformed), 'Invalid evidence path encoding');

      const link = yield* Effect.flip(safePathEffect({ root, parts: ['link'] }).pipe(Effect.provide(layer)));

      assert.strictEqual(errorMessage(link), 'Symlink path is not supported');
      expect(resolve).not.toHaveBeenCalled();

      const fragment = yield* Effect.flip(resolveEvidenceEffect({ root, resource: 'repo://file#L1-L2' }).pipe(Effect.provide(layer)));

      assert.strictEqual(errorMessage(fragment), 'Evidence file or line range cannot be resolved');
      expect(resolve).toHaveBeenCalledExactlyOnceWith(root, 'repo://file#L1-L2', undefined);
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);
