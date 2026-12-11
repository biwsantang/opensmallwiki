import { Context, Effect, Option, pipe, Result } from "effect"
import { append, every, filter, findFirst, isArray, map } from "effect/Array"
import { between } from "effect/Number"
import { isNotNullish, isString } from "effect/Predicate"
import { has, toEntries } from "effect/Record"
import { is, Literals, makeFilter, String as StringSchema } from "effect/Schema"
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
import { isMap, parseDocument } from "yaml"
import { sha256Hex } from "../shared/sha256.js"
import { decodeUtf8 } from "../shared/utf8.js"
import { isRecord, nonemptyText } from "../shared/validation.js"
import { FrontmatterValidationError } from "./claims.errors.js"
import type {
  Frontmatter,
  MetadataClaim,
  ResourceAdapter,
  Verification,
} from "../types/claims.types.js"

export class RepositoryResources extends Context.Service<
  RepositoryResources,
  ResourceAdapter
>()("opensmallwiki/RepositoryResources") {}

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

const eventValid = (item: unknown): item is { by: string } =>
  isRecord(item) &&
  nonemptyText(item.by) &&
  (!has(item, "at") || isoDate(item.at))

const authoredFieldValidators = {
  description: nonemptyText,
  resource: nonemptyText,
  timestamp: nonemptyText,
  tags: (value: unknown) => isArray(value) && every(value, nonemptyText),
  generated: eventValid,
  status: is(Literals(["draft", "stable", "deprecated"])),
  stale_after: isoDate,
}

const invalidMapping = () =>
  FrontmatterValidationError.make({
    message: "Frontmatter must be a valid YAML mapping",
  })

function readFrontmatter(
  bytes: Uint8Array,
): Result.Result<Frontmatter, FrontmatterValidationError> {
  const content = decodeUtf8({ bytes, bom: "preserve" })

  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)

  if (match === null && /^---(?:\r?\n|$)/u.test(content)) {
    return Result.fail(
      FrontmatterValidationError.make({ message: "Unclosed YAML frontmatter" }),
    )
  }

  const body = match === null ? content : slice(content, match[0].length)

  const doc = parseDocument(match?.[1] ?? "{}", {
    schema: "core",
    uniqueKeys: true,
  })

  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return Result.fail(invalidMapping())
  }

  if (match === null) {
    doc.contents.flow = false
  }

  const fields: unknown = doc.toJS({ maxAliasCount: 100 })

  return isRecord(fields)
    ? Result.succeed({ body, doc, fields, hasFrontmatter: match !== null })
    : Result.fail(invalidMapping())
}

function projectPageIdentity({
  body,
  doc,
  fields,
  page,
}: Frontmatter & { page: string }) {
  const derivedType = !nonemptyText(fields.type)

  if (derivedType) {
    doc.set("type", "Reference")
    doc.set("openwiki_generated", true)
  }

  if (
    (derivedType && !has(fields, "title")) ||
    (has(fields, "title") && !nonemptyText(fields.title))
  ) {
    const heading = /^#\s+(.+?)\s*$/mu.exec(body)?.[1]

    const basename = replace(split(page, "/").at(-1) ?? "", /\.md$/iu, "")
    const name = trim(replaceAll(basename, /[-_]+/gu, " "))
    const fallbackTitle = toUpperCase(slice(name, 0, 1)) + slice(name, 1)
    doc.set("title", heading ?? fallbackTitle)
  }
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

function projectSources({
  doc,
  fields,
  claims,
  resourcesAdapter,
}: Pick<Frontmatter, "doc" | "fields"> & {
  claims: ReadonlyArray<MetadataClaim>
  resourcesAdapter: ResourceAdapter
}) {
  const authored = fields.sources
  if (
    has(fields, "sources") &&
    (!isArray(authored) ||
      !every(
        authored,
        (source) => isRecord(source) && nonemptyText(source.resource),
      ))
  ) {
    return Result.fail(
      FrontmatterValidationError.make({
        message: "Cannot safely preserve malformed sources frontmatter",
      }),
    )
  }

  const retainedSources = filter(
    filter(isArray(authored) ? authored : [], isRecord),
    (source) =>
      !(isString(source.id) && startsWith(source.id, "openwiki-source-")),
  )

  const retainedResources = new Set(
    map(retainedSources, (source) => source.resource),
  )
  const references = claims.flatMap((claim) =>
    map(claim.evidence, (item) =>
      resourcesAdapter.format({
        path: resourcesAdapter.parse(item.resource).path,
      }),
    ),
  )
  const newResources = filter(
    [...new Set(references)].sort(localeCompare),
    (resource) => !retainedResources.has(resource),
  )
  const projected = map(newResources, (resource) => ({
    id: `openwiki-source-${slice(sha256Hex(resource), 0, 24)}`,
    resource,
  }))

  setProjectedList({
    doc,
    key: "sources",
    items: [...retainedSources, ...projected],
  })
  return Result.succeed(undefined)
}

function projectVerification({
  doc,
  fields,
  event,
}: Pick<Frontmatter, "doc" | "fields"> & {
  event: Verification | undefined
}) {
  const verified = has(fields, "verified") ? fields.verified : []
  const authoredEvents = isArray(verified) ? verified : [verified]
  const validEvents = filter(authoredEvents, eventValid)

  if (validEvents.length !== authoredEvents.length) {
    return Result.fail(
      FrontmatterValidationError.make({
        message: "Cannot safely preserve malformed verified frontmatter",
      }),
    )
  }

  const retainedEvents = filter(
    validEvents,
    (item) => !/^(?:openwiki|opensmallwiki)\//u.test(item.by),
  )
  setProjectedList({
    doc,
    key: "verified",
    items: isNotNullish(event) ? append(retainedEvents, event) : retainedEvents,
  })
  return Result.succeed(undefined)
}

function project({
  bytes,
  page,
  claims,
  event,
  resourcesAdapter,
}: {
  bytes: Uint8Array
  page: string
  claims: ReadonlyArray<MetadataClaim>
  event: Verification | undefined
  resourcesAdapter: ResourceAdapter
}) {
  return Result.gen(function* () {
    const frontmatter = yield* readFrontmatter(bytes)
    projectPageIdentity({ ...frontmatter, page })
    yield* validateAuthoredFields(frontmatter)
    yield* projectSources({ ...frontmatter, claims, resourcesAdapter })
    yield* projectVerification({ ...frontmatter, event })

    const { body, doc, hasFrontmatter } = frontmatter
    return Buffer.from(
      `---\n${doc.toString({ lineWidth: 0 })}---\n${hasFrontmatter ? body : `\n${body}`}`,
    )
  })
}

export const projectMetadataEffect = Effect.fn("projectMetadata")(function* (
  bytes: Uint8Array,
  page: string,
  claims: ReadonlyArray<MetadataClaim>,
  event?: Verification,
) {
  const resources = yield* RepositoryResources
  const projected = yield* Effect.try({
    try: () =>
      project({ bytes, page, claims, event, resourcesAdapter: resources }),
    catch: (cause) => cause,
  })
  return yield* Effect.fromResult(projected)
})
