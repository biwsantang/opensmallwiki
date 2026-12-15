import { assert, it } from '@effect/vitest';
import { ClaimUpdates } from '@opensmallwiki/core';
import { WikiRead } from '@opensmallwiki/core/wiki/read';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { vi } from 'vitest';
import { main } from '../infrastructure/main.js';

const acquired = vi.hoisted(() => ({ read: 0, write: 0, init: 0, git: 0 }));

vi.mock('../infrastructure/cli.layer.js', async (load) => {
  const real = await load<typeof import('../infrastructure/cli.layer.js')>();
  return {
    ...real,
    cliReadLayer: Layer.effect(
      WikiRead,
      Effect.sync(() => {
        acquired.read++;
        return WikiRead.of({
          listPages: () => Effect.succeed({ scope: 'materialized', pages: [], issues: [] }),
          showClaims: () => Effect.die('unexpected show'),
          checkClaims: () => Effect.die('unexpected page check'),
          checkWiki: () => Effect.die('unexpected Wiki check'),
        });
      }),
    ),
    cliWriteLayer: () =>
      Layer.effect(
        ClaimUpdates,
        Effect.sync(() => {
          acquired.write++;
          return ClaimUpdates.of({ update: () => Effect.die('unexpected update') });
        }),
      ),
    cliInitLayer: Layer.effectDiscard(
      Effect.sync(() => {
        acquired.init++;
      }),
    ),
    cliGitLayer: Layer.effectDiscard(
      Effect.sync(() => {
        acquired.git++;
      }),
    ),
  };
});

it.effect('acquires only the selected command layer and decodes stdin before acquiring the writer', () =>
  Effect.gen(function* () {
    const manifest = new URL('../../../../package.json', import.meta.url);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stderr.mockRestore();
      }),
    );
    const stdin = {
      [Symbol.asyncIterator]() {
        const chunks = [Buffer.from('{')].values();
        return { next: () => Promise.resolve(chunks.next()) };
      },
    };
    assert.strictEqual(yield* main(manifest, { argv: ['--help'], stdin }), 0);
    assert.strictEqual(yield* main(manifest, { argv: ['--version'], stdin }), 0);
    assert.strictEqual(yield* main(manifest, { argv: ['show'], stdin }), 1);
    assert.strictEqual(yield* main(manifest, { argv: ['update', '--page', '/openwiki/a.md'], stdin }), 1);
    assert.deepStrictEqual(acquired, { read: 0, write: 0, init: 0, git: 0 });
    assert.strictEqual(yield* main(manifest, { argv: ['list', '--json'], stdin }), 0);
    assert.deepStrictEqual(acquired, { read: 1, write: 0, init: 0, git: 0 });
  }),
);
