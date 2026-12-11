import { Context, Effect, Option, pipe, Result } from "effect"
import {
  append,
  every,
  filter,
  findFirst,
  forEach,
  isArray,
  map,
} from "effect/Array"
import { match as matchBoolean } from "effect/Boolean"
import { constVoid, flow } from "effect/Function"
import { between } from "effect/Number"
import { compose, isNotNullish, isString } from "effect/Predicate"
import { has, toEntries } from "effect/Record"
import {
  decodeUnknownResult,
  is,
  Literals,
  makeFilter,
  String as StringSchema,
} from "effect/Schema"
import {
  localeCompare,
  replace,
  replaceAll,
  slice,
  split,
  startsWith,
  toUpperCase,
  trim,
} from "effect/String"
import { Document, isMap, parseDocument } from "yaml"
import { sha256Hex } from "../shared/sha256.js"
import { decodeUtf8 } from "../shared/utf8.js"
import {
  isRecord,
  nonemptyText,
  objectRecordSchema,
} from "../shared/validation.js"
import { FrontmatterValidationError, MetadataIOError } from "./claims.errors.js"
import type {
  Frontmatter,
  MetadataClaim,
  MetadataProjection,
  ResourceAdapter,
  Verification,
} from "../types/claims.types.js"

export class RepositoryResources extends Context.Service<
  RepositoryResources,
  ResourceAdapter
>()("@opensmallwiki/core/claims/metadata/RepositoryResources") {}

const isoTimestamp =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
const daysByMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

const isoDate = is(
  StringSchema.check(
    makeFilter((value: string) =>
      pipe(
        isoTimestamp.exec(value),
        Option.fromNullOr,
        Option.exists(([, yearText, monthText, dayText]) => {
          const year = Number(yearText)
          const month = Number(monthText)
          const day = Number(dayText)
          const leapYear =
            year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
          const lastDay =
            daysByMonth[month - 1] + (month === 2 && leapYear ? 1 : 0)

          return (
            between(month, { minimum: 1, maximum: 12 }) &&
            day >= 1 &&
            day <= lastDay
          )
        }),
      ),
    ),
  ),
)

const eventValid = compose(
  isRecord,
  (item): item is typeof item & { by: string } =>
    nonemptyText(item.by) && (!has(item, "at") || isoDate(item.at)),
)

const authoredFieldValidators = {
  description: nonemptyText,
  resource: nonemptyText,
  timestamp: nonemptyText,
  tags: compose(every(nonemptyText))(isArray),
  generated: eventValid,
  status: is(Literals(["draft", "stable", "deprecated"])),
  stale_after: isoDate,
}

const invalidMapping = () =>
  FrontmatterValidationError.make({
    message: "Frontmatter must be a valid YAML mapping",
  })

const decodeFrontmatterFields = flow(
  decodeUnknownResult(objectRecordSchema),
  Result.mapError(invalidMapping),
)

function readFrontmatter({
  bytes,
}: {
  bytes: Uint8Array
}): Result.Result<Frontmatter, FrontmatterValidationError> {
  const content = decodeUtf8({ bytes, bom: "preserve" })
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)

  return Result.gen(function* () {
    yield* Result.liftPredicate(
      match,
      (header) => header !== null || !/^---(?:\r?\n|$)/u.test(content),
      () =>
        FrontmatterValidationError.make({
          message: "Unclosed YAML frontmatter",
        }),
    )
    const body = match === null ? content : slice(content, match[0].length)

    const options = { schema: "core", uniqueKeys: true }
    const doc =
      match === null
        ? new Document({}, options)
        : parseDocument(match[1], options)
    yield* Result.liftPredicate(
      doc,
      (document) => document.errors.length === 0 && isMap(document.contents),
      invalidMapping,
    )

    const fields = yield* decodeFrontmatterFields(
      doc.toJS({ maxAliasCount: 100 }),
    )
    return { body, doc, fields, hasFrontmatter: match !== null }
  })
}

function projectPageIdentity({
  body,
  doc,
  fields,
  page,
}: Frontmatter & { page: string }) {
  const derivedType = !nonemptyText(fields.type)

  matchBoolean(derivedType, {
    onFalse: constVoid,
    onTrue: () => {
      doc.set("type", "Reference")
      doc.set("openwiki_generated", true)
    },
  })

  const needsTitle =
    (derivedType && !has(fields, "title")) ||
    (has(fields, "title") && !nonemptyText(fields.title))

  matchBoolean(needsTitle, {
    onFalse: constVoid,
    onTrue: () => {
      const heading = /^#\s+(.+?)\s*$/mu.exec(body)?.[1]
      const basename = replace(split(page, "/").at(-1) ?? "", /\.md$/iu, "")
      const name = trim(replaceAll(basename, /[-_]+/gu, " "))
      const fallbackTitle = toUpperCase(slice(name, 0, 1)) + slice(name, 1)
      doc.set("title", heading ?? fallbackTitle)
    },
  })
}

function validateAuthoredFields({ fields }: Pick<Frontmatter, "fields">) {
  const invalid = findFirst(
    toEntries(authoredFieldValidators),
    ([key, valid]) => has(fields, key) && !valid(fields[key]),
  )
  return Option.match(invalid, {
    onNone: () => Result.succeed(undefined),
    onSome: ([key]) =>
      Result.fail(
        FrontmatterValidationError.make({
          message: `Invalid ${key} frontmatter; repair it before updating`,
        }),
      ),
  })
}

function setProjectedList({
  doc,
  key,
  items,
}: Pick<Frontmatter, "doc"> & {
  key: "sources" | "verified"
  items: ReadonlyArray<object>
}) {
  return items.length > 0 ? doc.set(key, items) : doc.delete(key)
}

const projectSources = Effect.fn("projectWikiSources")(function* ({
  doc,
  fields,
  claims,
  resourcesAdapter,
}: Pick<Frontmatter, "doc" | "fields"> & {
  claims: ReadonlyArray<MetadataClaim>
  resourcesAdapter: ResourceAdapter
}) {
  const authored = fields.sources
  yield* Effect.filterOrFail(
    Effect.succeed(authored),
    (sources) =>
      !has(fields, "sources") ||
      (isArray(sources) &&
        every(
          sources,
          (source) => isRecord(source) && nonemptyText(source.resource),
        )),
    () =>
      FrontmatterValidationError.make({
        message: "Cannot safely preserve malformed sources frontmatter",
      }),
  )
  const retainedSources = filter(
    filter(isArray(authored) ? authored : [], isRecord),
    (source) =>
      !(isString(source.id) && startsWith(source.id, "openwiki-source-")),
  )

  const retainedResources = new Set(
    map(retainedSources, (source) => source.resource),
  )
  const references = new Set<string>()
  forEach(claims, (claim) => {
    forEach(claim.evidence, (item) => {
      references.add(
        resourcesAdapter.format({
          path: resourcesAdapter.parse(item.resource).path,
        }),
      )
    })
  })
  const newResources = filter(
    [...references].sort(localeCompare),
    (resource) => !retainedResources.has(resource),
  )
  const projected = yield* Effect.forEach(
    newResources,
    (resource) =>
      Effect.map(sha256Hex({ value: resource }), (digest) => ({
        id: `openwiki-source-${slice(digest, 0, 24)}`,
        resource,
      })),
    { concurrency: 1 },
  )

  setProjectedList({
    doc,
    key: "sources",
    items: [...retainedSources, ...projected],
  })
})

function projectVerification({
  doc,
  fields,
  event,
}: Pick<Frontmatter, "doc" | "fields"> & {
  event: Verification | undefined
}) {
  const verified = has(fields, "verified") ? fields.verified : []
  const authoredEvents = isArray(verified) ? verified : [verified]
  return Result.succeed(filter(authoredEvents, eventValid)).pipe(
    Result.filterOrFail(
      (validEvents) => validEvents.length === authoredEvents.length,
      () =>
        FrontmatterValidationError.make({
          message: "Cannot safely preserve malformed verified frontmatter",
        }),
    ),
    Result.tap((validEvents) => {
      const retainedEvents = filter(
        validEvents,
        (item) => !/^(?:openwiki|opensmallwiki)\//u.test(item.by),
      )
      setProjectedList({
        doc,
        key: "verified",
        items: isNotNullish(event)
          ? append(retainedEvents, event)
          : retainedEvents,
      })
    }),
  )
}

const project = Effect.fnUntraced(function* ({
  bytes,
  page,
  claims,
  event,
  resourcesAdapter,
}: MetadataProjection & { resourcesAdapter: ResourceAdapter }) {
  const frontmatter = yield* Effect.fromResult(readFrontmatter({ bytes }))
  projectPageIdentity({ ...frontmatter, page })
  yield* Effect.fromResult(validateAuthoredFields(frontmatter))
  yield* projectSources({ ...frontmatter, claims, resourcesAdapter })
  yield* Effect.fromResult(projectVerification({ ...frontmatter, event }))

  const { body, doc, hasFrontmatter } = frontmatter
  return Buffer.from(
    `---\n${doc.toString({ lineWidth: 0 })}---\n${hasFrontmatter ? body : `\n${body}`}`,
  )
})

export const projectMetadata = Effect.fn("projectMetadata")(function* (
  input: MetadataProjection,
) {
  const resources = yield* RepositoryResources
  const projection = Effect.suspend(() =>
    project({ ...input, resourcesAdapter: resources }),
  )
  return yield* projection.pipe(
    Effect.catchDefect((cause) =>
      MetadataIOError.make({ operation: "project", cause }),
    ),
  )
})

export const projectMetadataEffect = Effect.fn("projectMetadataEffect")(
  (
    bytes: Uint8Array,
    page: string,
    claims: ReadonlyArray<MetadataClaim>,
    event?: Verification,
  ) => projectMetadata({ bytes, page, claims, event }),
)
