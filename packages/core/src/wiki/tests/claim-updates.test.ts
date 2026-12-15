import { assert, it } from '@effect/vitest';
import { layerWebCrypto as digestLayer } from 'effect/crypto/Digest';
import { layerWebCrypto as randomLayer } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ClaimUpdates, makeClaimUpdatesLive } from '../application/ClaimUpdates.js';
import { PageMetadataProjector } from '../application/ports/PageMetadataProjector.js';
import { ClaimCommitter, ClaimSaveUncertain } from '../domain/ports/ClaimCommitter.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';

it.effect('binds update dependencies and propagates an uncertain commit without retrying', () => {
  const steps: string[] = [];
  const bytes = new TextEncoder().encode('# Page\n');
  const failure = ClaimSaveUncertain.make({ cause: new Error('rename failed') });
  const target = { root: 'snapshot', page: '/openwiki/a.md' };
  const committer = Layer.succeed(ClaimCommitter, {
    open: (requested) =>
      Effect.sync(() => {
        assert.deepStrictEqual(requested, target);
        steps.push('open');
        return {
          root: target.root,
          sidecar: null,
          readPage: Effect.sync(() => {
            steps.push('read');
            return bytes;
          }),
          commit: ({ currentPage, nextPage, sidecar }) =>
            Effect.sync(() => {
              steps.push('commit');
              assert.strictEqual(currentPage, bytes);
              assert.strictEqual(nextPage, bytes);
              assert.strictEqual(sidecar.schemaVersion, 1);
              assert.match(sidecar.pageVersion, /^sha256:[a-f0-9]{64}$/u);
            }).pipe(Effect.andThen(Effect.fail(failure))),
        };
      }),
  });
  const metadata = Layer.succeed(PageMetadataProjector, {
    project: (input) =>
      Effect.sync(() => {
        steps.push('project');
        assert.strictEqual(input.page, target.page);
        return input.bytes;
      }),
  });
  const evidence = Layer.succeed(EvidenceSource, {
    supports: () => assert.fail('no evidence to check'),
    observe: () => assert.fail('no evidence to resolve'),
  });
  const readVersion = Effect.sync(() => {
    steps.push('version');
    return 'test';
  });
  const layer = makeClaimUpdatesLive(readVersion).pipe(
    Layer.provide(Layer.mergeAll(committer, metadata, evidence, digestLayer, randomLayer)),
  );

  return Effect.gen(function* () {
    const updates = yield* ClaimUpdates;
    assert.deepStrictEqual(steps, []);
    const result = yield* Effect.flip(updates.update({ target, decisions: {} }));
    assert.strictEqual(result, failure);
    assert.deepStrictEqual(steps, ['open', 'version', 'read', 'project', 'commit']);
  }).pipe(Effect.provide(layer));
});
