import { append, every, filter, findFirst, forEach, isArray, map } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import { constVoid, pipe } from 'effect/Function';
import { between } from 'effect/Number';
import * as Option from 'effect/Option';
import { compose, isNotNullish, isString } from 'effect/Predicate';
import { has, toEntries } from 'effect/Record';
import * as Result from 'effect/Result';
import { is, Literals, makeFilter, String as StringSchema } from 'effect/Schema';
import { localeCompare, replace, replaceAll, slice, split, startsWith, toUpperCase, trim } from 'effect/String';
import { sha256Hex } from '../../../shared/sha256.js';
import { isRecord, nonemptyText } from '../../../shared/validation.js';
import { FrontmatterValidationError } from './ClaimsError.js';
import type * as ClaimsTypes from './ClaimTypes.js';

export class RepositoryResources extends Context.Service<RepositoryResources, ClaimsTypes.ResourceAdapter>()(
  '@opensmallwiki/core/claims/metadata/RepositoryResources',
) {}

const daysByMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isoDate = is(
  StringSchema.check(
    makeFilter((value: string) =>
      pipe(
        /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value),
        Option.fromNullOr,
        Option.exists(([, yearText, monthText, dayText]) => {
          const year = Number(yearText);
          const month = Number(monthText);
          const day = Number(dayText);

          const lastDay = daysByMonth[month - 1] + (month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 1 : 0);

          return between(month, { minimum: 1, maximum: 12 }) && day >= 1 && day <= lastDay;
        }),
      ),
    ),
  ),
);

const eventValid = compose(
  isRecord,
  (item): item is typeof item & { by: string } => nonemptyText(item.by) && (!has(item, 'at') || isoDate(item.at)),
);

const authoredFieldValidators = {
  description: nonemptyText,
  resource: nonemptyText,
  timestamp: nonemptyText,
  tags: compose(every(nonemptyText))(isArray),
  generated: eventValid,
  status: is(Literals(['draft', 'stable', 'deprecated'])),
  stale_after: isoDate,
};

function projectPageIdentity({ body, doc, fields, page }: ClaimsTypes.Frontmatter & { page: string }) {
  const derivedType = !nonemptyText(fields.type);

  matchBoolean(derivedType, {
    onFalse: constVoid,
    onTrue: () => {
      doc.set('type', 'Reference');
      doc.set('openwiki_generated', true);
    },
  });

  matchBoolean((derivedType && !has(fields, 'title')) || (has(fields, 'title') && !nonemptyText(fields.title)), {
    onFalse: constVoid,
    onTrue: () => {
      const heading = /^#\s+(.+?)\s*$/mu.exec(body)?.[1];
      const basename = replace(split(page, '/').at(-1) ?? '', /\.md$/iu, '');
      const name = trim(replaceAll(basename, /[-_]+/gu, ' '));
      const fallbackTitle = toUpperCase(slice(name, 0, 1)) + slice(name, 1);
      doc.set('title', heading ?? fallbackTitle);
    },
  });
}

function validateAuthoredFields({ fields }: Pick<ClaimsTypes.Frontmatter, 'fields'>) {
  return Option.match(
    findFirst(toEntries(authoredFieldValidators), ([key, valid]) => has(fields, key) && !valid(fields[key])),
    {
      onNone: () => Result.succeed(undefined),
      onSome: ([key]) =>
        Result.fail(
          FrontmatterValidationError.make({
            message: `Invalid ${key} frontmatter; repair it before updating`,
          }),
        ),
    },
  );
}

function setProjectedList({
  doc,
  key,
  items,
}: Pick<ClaimsTypes.Frontmatter, 'doc'> & {
  key: 'sources' | 'verified';
  items: readonly object[];
}) {
  return items.length > 0 ? doc.set(key, items) : doc.delete(key);
}

const projectSources = Effect.fn('projectWikiSources')(function* ({
  doc,
  fields,
  claims,
  resourcesAdapter,
}: Pick<ClaimsTypes.Frontmatter, 'doc' | 'fields'> & {
  claims: readonly ClaimsTypes.MetadataClaim[];
  resourcesAdapter: ClaimsTypes.ResourceAdapter;
}) {
  const authored = fields.sources;
  yield* Effect.filterOrFail(
    Effect.succeed(authored),
    (sources) =>
      !has(fields, 'sources') || (isArray(sources) && every(sources, (source) => isRecord(source) && nonemptyText(source.resource))),
    () =>
      FrontmatterValidationError.make({
        message: 'Cannot safely preserve malformed sources frontmatter',
      }),
  );

  const retainedSources = filter(
    filter(isArray(authored) ? authored : [], isRecord),
    (source) => !(isString(source.id) && startsWith(source.id, 'openwiki-source-')),
  );

  const retainedResources = new Set(map(retainedSources, (source) => source.resource));

  const references = new Set<string>();
  forEach(claims, (claim) => {
    forEach(claim.evidence, (item) => {
      references.add(
        resourcesAdapter.format({
          path: resourcesAdapter.parse(item.resource).path,
        }),
      );
    });
  });

  const projected = yield* Effect.forEach(
    filter([...references].sort(localeCompare), (resource) => !retainedResources.has(resource)),
    (resource) =>
      Effect.map(sha256Hex({ value: resource }), (digest) => ({
        id: `openwiki-source-${slice(digest, 0, 24)}`,
        resource,
      })),
    { concurrency: 1 },
  );

  setProjectedList({
    doc,
    key: 'sources',
    items: [...retainedSources, ...projected],
  });
});

function projectVerification({
  doc,
  fields,
  event,
}: Pick<ClaimsTypes.Frontmatter, 'doc' | 'fields'> & {
  event: ClaimsTypes.Verification | undefined;
}) {
  const verified = has(fields, 'verified') ? fields.verified : [];
  const authoredEvents = isArray(verified) ? verified : [verified];
  return Result.succeed(filter(authoredEvents, eventValid)).pipe(
    Result.filterOrFail(
      (validEvents) => validEvents.length === authoredEvents.length,
      () =>
        FrontmatterValidationError.make({
          message: 'Cannot safely preserve malformed verified frontmatter',
        }),
    ),
    Result.tap((validEvents) => {
      const retainedEvents = filter(validEvents, (item) => !/^(?:openwiki|opensmallwiki)\//u.test(item.by));

      setProjectedList({
        doc,
        key: 'verified',
        items: isNotNullish(event) ? append(retainedEvents, event) : retainedEvents,
      });
    }),
  );
}

// OKF compatibility references: source IDs, verification records, and authored fields.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/claim-sources.ts#L38
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/claims-verification.ts#L35
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/frontmatter.ts#L118
export const projectMetadataFields = Effect.fn('projectMetadataFields')(function* ({
  frontmatter,
  page,
  claims,
  event,
  resourcesAdapter,
}: Omit<ClaimsTypes.MetadataProjection, 'bytes'> & {
  frontmatter: ClaimsTypes.Frontmatter;
  resourcesAdapter: ClaimsTypes.ResourceAdapter;
}) {
  projectPageIdentity({ ...frontmatter, page });
  yield* Effect.fromResult(validateAuthoredFields(frontmatter));
  yield* projectSources({
    ...frontmatter,
    claims,
    resourcesAdapter,
  });
  yield* Effect.fromResult(projectVerification({ ...frontmatter, event }));
});
export type { MetadataClaim, MetadataProjection, ResourceAdapter, Verification, StoredClaim } from './ClaimTypes.js';
