import { FrontmatterValidationError } from '@opensmallwiki/core/claims/error';
import { MetadataIOError, PageMetadataProjector } from '@opensmallwiki/core/wiki/ports/page-metadata-projector';
import { objectRecordSchema } from '@opensmallwiki/core/validation';
import { projectMetadataFields } from '@opensmallwiki/core/wiki/page-metadata';
import { formatRepositoryEvidenceResource, parseRepositoryEvidenceResource } from '@opensmallwiki/core/wiki/checkout-format';
import { decodeUtf8 } from '@opensmallwiki/shared-utils/utf8';
import * as Effect from 'effect/Effect';
import { Digest, sha256 } from 'effect/crypto/Digest';
import * as Layer from 'effect/Layer';
import { flow } from 'effect/Function';
import * as Result from 'effect/Result';
import { decodeUnknownResult } from 'effect/Schema';
import { slice } from 'effect/String';
import { Document, isMap, parseDocument } from 'yaml';
import type { MetadataProjection, ResourceAdapter } from '@opensmallwiki/core/wiki/page-metadata';

const invalidMapping = () => FrontmatterValidationError.make({ message: 'Frontmatter must be a valid YAML mapping' });
const decodeFrontmatterFields = flow(decodeUnknownResult(objectRecordSchema), Result.mapError(invalidMapping));
const utf8 = new TextEncoder();

function readFrontmatter({ bytes }: { bytes: Uint8Array }) {
  const content = decodeUtf8({ bytes, bom: 'preserve' });
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content);

  return Result.gen(function* () {
    yield* Result.liftPredicate(
      match,
      (header) => header !== null || !/^---(?:\r?\n|$)/u.test(content),
      () => FrontmatterValidationError.make({ message: 'Unclosed YAML frontmatter' }),
    );
    const body = match === null ? content : slice(content, match[0].length);
    const options = { schema: 'core', uniqueKeys: true };
    const doc = match === null ? new Document({}, options) : parseDocument(match[1], options);
    yield* Result.liftPredicate(doc, (document) => document.errors.length === 0 && isMap(document.contents), invalidMapping);
    const fields = yield* decodeFrontmatterFields(doc.toJS({ maxAliasCount: 100 }));
    return { body, doc, fields, hasFrontmatter: match !== null };
  });
}

export const projectMetadata = Effect.fn('projectMetadata')(
  function* ({ bytes, page, claims, event }: MetadataProjection, resourcesAdapter: ResourceAdapter, digest: Digest['Service']) {
    const { body, doc, fields, hasFrontmatter } = yield* Effect.fromResult(readFrontmatter({ bytes }));
    const edits = yield* projectMetadataFields({
      body,
      fields,
      page,
      claims,
      event,
      resourcesAdapter,
      hash: (resource) => digest.digestHex(sha256, utf8.encode(resource)),
    });
    for (const { key, value } of edits) {
      if (value === undefined) doc.delete(key);
      else doc.set(key, value);
    }
    return Buffer.from(`---\n${doc.toString({ lineWidth: 0 })}---\n${hasFrontmatter ? body : `\n${body}`}`);
  },
  Effect.catchDefect((cause) => MetadataIOError.make({ operation: 'project', cause })),
);

export const YamlPageMetadataLive = Layer.effect(
  PageMetadataProjector,
  Effect.gen(function* () {
    const digest = yield* Digest;
    const resources = { parse: parseRepositoryEvidenceResource, format: formatRepositoryEvidenceResource };
    return PageMetadataProjector.of({
      project: (input) => projectMetadata(input, resources, digest),
    });
  }),
);
