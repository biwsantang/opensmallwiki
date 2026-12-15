import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { assert, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as PlatformError from 'effect/PlatformError';
import { SchemaError } from 'effect/Schema';
import { TestClock } from 'effect/testing';
import { pathToFileURL } from 'node:url';
import { wikiReadCommands } from '../adapters/inbound/terminal/WikiReadCommands.js';
import { EvidenceRepository } from '../adapters/outbound/checkout/CheckoutEvidence.js';
import { isRecord } from '@opensmallwiki/core/validation';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { cliWriteLayer, wikiReadLayer } from '../infrastructure/CliLayer.js';
import { ClaimReader } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { updateCommand } from '../adapters/inbound/terminal/ClaimUpdateCommand.js';
import { SaveFiles } from '../adapters/outbound/checkout/CheckoutClaimCommitter.js';

const updateServices = Layer.mergeAll(nodeFileSystem, nodePath, layerDigest);
const update = (manifest: URL, root: string, decisions: unknown) =>
  updateCommand(root, '/openwiki/a.md', decisions).pipe(Effect.provide(cliWriteLayer(manifest)));

it('uses path-based Effect service identifiers', () => {
  assert.equal(SaveFiles.key, '@opensmallwiki/core/claims/save/SaveFiles');
  assert.equal(EvidenceRepository.key, '@opensmallwiki/core/evidence/evidence/EvidenceRepository');
  assert.equal(ClaimReader.key, '@opensmallwiki/core/wiki/domain/ports/ClaimReader');
});

it.effect('keeps platform errors typed until the Claims reader boundary', () =>
  Effect.provide(
    Effect.gen(function* () {
      const cause = new Error('host realpath failure');

      const platform = PlatformError.systemError({
        _tag: 'PermissionDenied',
        module: 'FileSystem',
        method: 'realPath',
        pathOrDescriptor: '/root',
        cause,
      });

      const fs = FileSystem.makeNoop({
        realPath: () => Effect.fail(platform),
      });

      const target = { root: '/root', page: '/openwiki/a.md' };

      for (const read of [
        Effect.asVoid(wikiReadCommands.show(target.root, target.page)),
        Effect.asVoid(wikiReadCommands.check(target.root, target.page)),
      ]) {
        const failure = yield* Effect.flip(read.pipe(Effect.provide(wikiReadLayer), Effect.provideService(FileSystem.FileSystem, fs)));
        assert.strictEqual(failure._tag, 'ClaimReadFailure');
        assert.strictEqual(failure.cause, cause);
      }
    }),
    Layer.merge(nodePath, layerDigest),
  ),
);

it.effect('preserves package loading failures before writing the Wiki', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory({
        prefix: 'package-error-',
      });

      const wiki = join(root, 'openwiki');
      const page = join(wiki, 'a.md');
      const manifest = join(root, 'package.json');
      yield* fs.makeDirectory(wiki);
      yield* fs.writeFileString(page, '# Original\n');
      yield* fs.writeFileString(manifest, '{');

      const invalidUrlFailure = yield* Effect.flip(update(new URL('https://example.com/package.json'), root, {}));

      assert.strictEqual(invalidUrlFailure.source, 'service');
      const invalidUrl = invalidUrlFailure.cause;
      assert.ok(invalidUrl instanceof TypeError);
      assert.strictEqual(isRecord(invalidUrl) && invalidUrl.code, 'ERR_INVALID_URL_SCHEME');
      const invalidJson = yield* Effect.flip(update(pathToFileURL(manifest), root, {}));

      assert.ok(invalidJson.cause instanceof SchemaError);
      yield* fs.writeFileString(manifest, 'null');

      const nullJsonFailure = yield* Effect.flip(update(pathToFileURL(manifest), root, {}));

      const nullJson = nullJsonFailure.cause;
      assert.ok(nullJson instanceof TypeError);
      assert.match(nullJson.message, /Cannot read properties of null/u);
      const pageContent = yield* fs.readFileString(page);
      assert.strictEqual(pageContent, '# Original\n');
      const wikiFiles = yield* fs.readDirectory(wiki);
      assert.deepStrictEqual(wikiFiles, ['a.md']);
    }),
    updateServices,
  ),
);

it.effect.each([
  { json: '{"version":"1.2.3"}', expected: '1.2.3' },
  { json: '{"version":7}', expected: '7' },
  { json: '{"version":null}', expected: 'null' },
  { json: '{"version":["a","b"]}', expected: 'a,b' },
  { json: '{"version":{"a":1}}', expected: '[object Object]' },
  { json: '{}', expected: 'undefined' },
  { json: '"primitive"', expected: 'undefined' },
  { json: '42', expected: 'undefined' },
])('preserves package version coercion for $json', ({ json, expected }) =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory({
        prefix: 'package-values-',
      });

      const wiki = join(root, 'openwiki');
      const manifest = join(root, 'package.json');
      yield* fs.makeDirectory(wiki);
      yield* fs.writeFileString(join(root, 'source.txt'), 'source');
      yield* fs.writeFileString(manifest, json);
      yield* fs.writeFileString(join(wiki, 'a.md'), '# Original\n');
      yield* TestClock.setTime(1_767_225_600_123);

      const result = yield* update(pathToFileURL(manifest), root, {
        claims: [
          {
            statement: 'Claim',
            evidence: [{ resource: 'repo://source.txt' }],
          },
        ],
      });

      assert.deepStrictEqual(result.result.sidecar.verification, {
        by: `opensmallwiki/${expected}`,
        at: '2026-01-01T00:00:00.123Z',
      });
    }),
    updateServices,
  ),
);
