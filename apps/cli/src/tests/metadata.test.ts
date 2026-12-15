import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { assert, it } from '@effect/vitest';
import { map } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { Digest } from 'effect/crypto/Digest';
import { pipe } from 'effect/Function';
import * as Schema from 'effect/Schema';
import * as EffectString from 'effect/String';
import { parse } from 'yaml';
import { FrontmatterValidationError } from '@opensmallwiki/core/claims/error';
import { projectMetadata as project } from '../adapters/outbound/checkout/YamlPageMetadata.js';
import type { MetadataProjection, ResourceAdapter } from '@opensmallwiki/core/wiki/page-metadata';

const projectMetadata = (input: MetadataProjection, resources: ResourceAdapter) =>
  Effect.flatMap(Digest, (digest) => project(input, resources, digest));

const resources: ResourceAdapter = {
  parse: (resource) => ({
    path: EffectString.split(EffectString.slice(resource, 7), '#')[0],
  }),
  format: ({ path }) => `repo://${path}`,
};

it.effect('projects unique file resources while retaining authored metadata', () =>
  Effect.gen(function* () {
    const page = Buffer.from(
      '---\ntype: Reference\ntitle: Example\nsources:\n  - id: manual\n    resource: repo://other.js\nverified:\n  - by: human\n    at: 2026-01-01T00:00:00Z\n---\n# Body\n',
    );

    const output = yield* Effect.provide(
      projectMetadata(
        {
          bytes: page,
          page: '/openwiki/example.md',
          claims: [
            {
              evidence: [{ resource: 'repo://src/a.js#L1-L2' }, { resource: 'repo://src/a.js#L5-L6' }],
            },
          ],
          event: {
            by: 'opensmallwiki/0.1.0',
            at: '2026-01-01T00:00:00Z',
          },
        },
        resources,
      ),
      layerDigest,
    );

    const text = output.toString('utf8');

    const frontmatter = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        sources: Schema.Array(Schema.Struct({ id: Schema.String, resource: Schema.String })),
        verified: Schema.Array(Schema.Struct({ by: Schema.String })),
      }),
    )(parse(EffectString.split(text, '---\n')[1]));

    assert.equal(frontmatter.sources.length, 2);
    assert.equal(frontmatter.sources[0].id, 'manual');
    assert.equal(frontmatter.sources[1].resource, 'repo://src/a.js');
    assert.match(frontmatter.sources[1].id, /^openwiki-source-[a-f0-9]{24}$/u);
    assert.deepStrictEqual(
      map(frontmatter.verified, (event) => event.by),
      ['human', 'opensmallwiki/0.1.0'],
    );
    assert.ok(EffectString.endsWith(text, '# Body\n'));
  }),
);

it.effect('rejects malformed sources before resolving resources', () =>
  Effect.gen(function* () {
    const unavailable: ResourceAdapter = {
      parse: () => assert.fail('Resources must not be resolved'),
      format: () => assert.fail('Resources must not be formatted'),
    };

    const failure = yield* pipe(
      projectMetadata(
        {
          bytes: Buffer.from('---\nsources: null\nverified: null\n---\n# Body\n'),
          page: '/openwiki/example.md',
          claims: [{ evidence: [{ resource: 'repo://src/a.js' }] }],
        },
        unavailable,
      ),
      Effect.provide(layerDigest),
      Effect.flip,
    );

    assert.instanceOf(failure, FrontmatterValidationError);
    assert.instanceOf(failure, Error);
    assert.equal(failure.message, 'Cannot safely preserve malformed sources frontmatter');
  }),
);

it.effect('preserves the original resource failure before checking verified', () =>
  Effect.gen(function* () {
    let messageReads = 0;

    const cause = Object.defineProperty({}, 'message', {
      get() {
        messageReads++;
        assert.fail('message must not be read during projection');
      },
    });

    const failingResources: ResourceAdapter = {
      parse: () => {
        throw cause;
      },
      format: ({ path }) => `repo://${path}`,
    };

    const failure = yield* pipe(
      projectMetadata(
        {
          bytes: Buffer.from('---\nverified: null\n---\n# Body\n'),
          page: '/openwiki/example.md',
          claims: [{ evidence: [{ resource: 'repo://src/a.js' }] }],
        },
        failingResources,
      ),
      Effect.provide(layerDigest),
      Effect.flip,
    );

    assert.strictEqual(failure._tag, 'MetadataIOError');
    assert.strictEqual(failure.cause, cause);
    assert.equal(messageReads, 0);
  }),
);
