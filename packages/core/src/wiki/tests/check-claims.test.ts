import { assert, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { WikiRead, WikiReadLive } from '../application/WikiRead.js';
import { ClaimReader } from '../domain/ports/ClaimReader.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import { PageCatalog } from '../domain/ports/PageCatalog.js';

it.effect('checks a claim snapshot without a filesystem or a GitHub provider', () => {
  const version = 'sha256:old';
  const target = { root: 'snapshot', page: '/openwiki/a.md' };
  const stored = { resource: 'repo://evidence.txt', version: 'repo-file-v1:sha256:old' };
  const order: string[] = [];
  const reader = Layer.succeed(ClaimReader, {
    open: () =>
      Effect.succeed({
        root: 'canonical-snapshot',
        sidecar: {
          schemaVersion: 1,
          claims: [{ id: 'a', statement: 'A finding', evidence: [stored] }],
          pageVersion: version,
        },
        readPageVersion: Effect.sync(() => {
          order.push('page');
          return 'sha256:new';
        }),
      }),
  });
  const evidence = Layer.succeed(EvidenceSource, {
    supports: () => true,
    observe: ({ root, resource, previousVersion }) =>
      Effect.sync(() => {
        assert.strictEqual(root, 'canonical-snapshot');
        assert.strictEqual(previousVersion, stored.version);
        order.push('evidence');
        return { resource, version: 'repo-file-v1:sha256:new' };
      }),
  });

  return Effect.gen(function* () {
    const wiki = yield* WikiRead;
    const report = yield* wiki.checkClaims(target);
    assert.deepStrictEqual(order, ['evidence', 'page']);
    assert.deepStrictEqual(report, {
      page: target.page,
      status: 'issues',
      issues: [{ code: 'page_changed' }, { code: 'evidence_changed', claimId: 'a', resource: stored.resource }],
    });
  }).pipe(
    Effect.provide(
      WikiReadLive.pipe(
        Layer.provide(Layer.mergeAll(reader, evidence, Layer.succeed(PageCatalog, { discover: () => Effect.die('unexpected discovery') }))),
      ),
    ),
  );
});
