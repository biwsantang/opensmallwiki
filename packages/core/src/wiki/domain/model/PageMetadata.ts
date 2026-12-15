import { append, every, filter, findFirst, forEach, isArray, map } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import { between } from 'effect/Number';
import * as Option from 'effect/Option';
import { compose, isNotNullish, isString } from 'effect/Predicate';
import { has, toEntries } from 'effect/Record';
import * as Result from 'effect/Result';
import { is, Literals, makeFilter, String as StringSchema } from 'effect/Schema';
import { localeCompare, replace, replaceAll, slice, split, startsWith, toUpperCase, trim } from 'effect/String';
import { isRecord, nonemptyText } from '../../../shared/validation.js';
import { FrontmatterValidationError } from './FrontmatterValidationError.js';
import type { Verification } from './ClaimTypes.js';

export interface MetadataClaim {
  evidence: readonly { resource: string }[];
}

export interface ResourceAdapter {
  parse(resource: string): { path: string };
  format(resource: { path: string }): string;
}

type Fields = Readonly<Record<string, unknown>>;

type MetadataEdit =
  | { readonly key: 'type' | 'title' | 'openwiki_generated' | 'sources' | 'verified'; readonly value: string | boolean | readonly object[] }
  | { readonly key: 'sources' | 'verified'; readonly value?: never };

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

function projectPageIdentity({ body, fields, page }: { body: string; fields: Fields; page: string }): MetadataEdit[] {
  const derivedType = !nonemptyText(fields.type);
  const edits: MetadataEdit[] = [];

  if (derivedType) {
    edits.push({ key: 'type', value: 'Reference' }, { key: 'openwiki_generated', value: true });
  }

  if ((derivedType && !has(fields, 'title')) || (has(fields, 'title') && !nonemptyText(fields.title))) {
    const heading = /^#\s+(.+?)\s*$/mu.exec(body)?.[1];
    const basename = replace(split(page, '/').at(-1) ?? '', /\.md$/iu, '');
    const name = trim(replaceAll(basename, /[-_]+/gu, ' '));
    const fallbackTitle = toUpperCase(slice(name, 0, 1)) + slice(name, 1);
    edits.push({ key: 'title', value: heading ?? fallbackTitle });
  }
  return edits;
}

function validateAuthoredFields(fields: Fields) {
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

function projectedList(key: 'sources' | 'verified', items: readonly object[]): MetadataEdit {
  return items.length > 0 ? { key, value: items } : { key };
}

const projectSources = Effect.fnUntraced(function* ({
  fields,
  claims,
  resourcesAdapter,
  hash,
}: {
  fields: Fields;
  claims: readonly MetadataClaim[];
  resourcesAdapter: ResourceAdapter;
  hash: (resource: string) => Effect.Effect<string>;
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
      Effect.map(hash(resource), (digest) => ({
        id: `openwiki-source-${slice(digest, 0, 24)}`,
        resource,
      })),
    { concurrency: 1 },
  );

  return projectedList('sources', [...retainedSources, ...projected]);
});

function projectVerification(fields: Fields, event: Verification | undefined) {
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
    Result.map((validEvents) => {
      const retainedEvents = filter(validEvents, (item) => !/^(?:openwiki|opensmallwiki)\//u.test(item.by));

      return projectedList('verified', isNotNullish(event) ? append(retainedEvents, event) : retainedEvents);
    }),
  );
}

// OKF compatibility references: source IDs, verification records, and authored fields.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/claim-sources.ts#L38
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/claims-verification.ts#L35
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/okf/frontmatter.ts#L118
export const projectMetadataFields = Effect.fnUntraced(function* ({
  body,
  fields,
  page,
  claims,
  event,
  resourcesAdapter,
  hash,
}: {
  body: string;
  fields: Fields;
  page: string;
  claims: readonly MetadataClaim[];
  event?: Verification;
  resourcesAdapter: ResourceAdapter;
  hash: (resource: string) => Effect.Effect<string>;
}) {
  const identity = projectPageIdentity({ body, fields, page });
  yield* Effect.fromResult(validateAuthoredFields(fields));
  const sources = yield* projectSources({ fields, claims, resourcesAdapter, hash });
  const verification = yield* Effect.fromResult(projectVerification(fields, event));
  return [...identity, sources, verification];
});
