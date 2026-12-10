// The source projection follows OpenWiki v0.9.0's OKF claim-sources and
// claims-verification conventions; see vendor/openwiki/NOTICE and LICENSE.
import { createHash } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { isMap, parseDocument } from "yaml"

type Claim = { evidence: { resource: string }[] }
type Verification = { by: string; at: string }
type ResourceAdapter = {
  parse(resource: string): { path: string }
  format(resource: { path: string }): string
}

export class RepositoryResources extends Context.Service<
  RepositoryResources,
  ResourceAdapter
>()("opensmallwiki/RepositoryResources") {}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0
const own = (value: object, key: string) => Object.hasOwn(value, key)
const isoDate = (value: unknown) => {
  if (typeof value !== "string") return false
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/u.exec(
      value,
    )
  if (!m) return false
  const [
    ,
    y,
    month,
    day,
    hour,
    minute,
    second,
    offsetHour = "0",
    offsetMinute = "0",
  ] = m
  const year = Number(y),
    mon = Number(month),
    d = Number(day)
  const days =
    mon === 2
      ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
        ? 29
        : 28
      : [4, 6, 9, 11].includes(mon)
        ? 30
        : 31
  return (
    mon >= 1 &&
    mon <= 12 &&
    d >= 1 &&
    d <= days &&
    Number(hour) <= 23 &&
    Number(minute) <= 59 &&
    Number(second) <= 59 &&
    Number(offsetHour) <= 23 &&
    Number(offsetMinute) <= 59
  )
}
const eventValid = (
  item: unknown,
): item is Record<string, unknown> & { by: string } =>
  record(item) && nonempty(item.by) && (!own(item, "at") || isoDate(item.at))

function project(
  bytes: Uint8Array,
  page: string,
  claims: Claim[],
  event: Verification | undefined,
  resourcesAdapter: ResourceAdapter,
): Buffer {
  const content = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes)
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)
  if (!match && /^---(?:\r?\n|$)/u.test(content))
    throw new Error("Unclosed YAML frontmatter")
  const body = match ? content.slice(match[0].length) : content
  const doc = parseDocument(match ? match[1] : "{}", {
    schema: "core",
    uniqueKeys: true,
  })
  if (doc.errors.length || !isMap(doc.contents))
    throw new Error("Frontmatter must be a valid YAML mapping")
  if (!match) doc.contents.flow = false
  const fields = doc.toJS({ maxAliasCount: 100 })
  if (!record(fields))
    throw new Error("Frontmatter must be a valid YAML mapping")
  const derivedType = !nonempty(fields.type)
  if (derivedType) {
    doc.set("type", "Reference")
    doc.set("openwiki_generated", true)
  }
  if (
    (derivedType && !own(fields, "title")) ||
    (own(fields, "title") && !nonempty(fields.title))
  ) {
    const heading = /^#\s+(.+?)\s*$/mu.exec(body)?.[1]
    const name = (page.split("/").at(-1) ?? "")
      .replace(/\.md$/iu, "")
      .replace(/[-_]+/gu, " ")
      .trim()
    doc.set("title", heading ?? name.charAt(0).toUpperCase() + name.slice(1))
  }
  // OpenWiki removes invalid recognized optional fields; fail instead of
  // silently discarding authored metadata.
  for (const key of ["description", "resource", "timestamp"])
    if (own(fields, key) && !nonempty(fields[key]))
      throw new Error(`Invalid ${key} frontmatter; repair it before updating`)
  if (
    own(fields, "tags") &&
    (!Array.isArray(fields.tags) || fields.tags.some((tag) => !nonempty(tag)))
  )
    throw new Error("Invalid tags frontmatter; repair it before updating")
  if (own(fields, "generated") && !eventValid(fields.generated))
    throw new Error("Invalid generated frontmatter; repair it before updating")
  if (
    own(fields, "status") &&
    (typeof fields.status !== "string" ||
      !["draft", "stable", "deprecated"].includes(fields.status))
  )
    throw new Error("Invalid status frontmatter; repair it before updating")
  if (own(fields, "stale_after") && !isoDate(fields.stale_after))
    throw new Error(
      "Invalid stale_after frontmatter; repair it before updating",
    )
  if (
    own(fields, "sources") &&
    (!Array.isArray(fields.sources) ||
      fields.sources.some(
        (source) => !record(source) || !nonempty(source.resource),
      ))
  )
    throw new Error("Cannot safely preserve malformed sources frontmatter")
  const retainedSources = (
    Array.isArray(fields.sources) ? fields.sources : []
  ).filter(
    (source: Record<string, unknown>) =>
      !(
        typeof source.id === "string" &&
        source.id.startsWith("openwiki-source-")
      ),
  )
  const retainedResources = new Set(
    retainedSources.map((source: Record<string, unknown>) => source.resource),
  )
  const resources = [
    ...new Set(
      claims.flatMap((claim) =>
        claim.evidence.map((item) =>
          resourcesAdapter.format({
            path: resourcesAdapter.parse(item.resource).path,
          }),
        ),
      ),
    ),
  ].sort((a, b) => a.localeCompare(b))
  const projected = resources
    .filter((resource) => !retainedResources.has(resource))
    .map((resource) => ({
      id: `openwiki-source-${createHash("sha256").update(resource).digest("hex").slice(0, 24)}`,
      resource,
    }))
  const sources = [...retainedSources, ...projected]
  if (sources.length) doc.set("sources", sources)
  else doc.delete("sources")
  const currentEvents = !own(fields, "verified")
    ? []
    : Array.isArray(fields.verified)
      ? fields.verified
      : [fields.verified]
  if (currentEvents.some((item) => !eventValid(item)))
    throw new Error("Cannot safely preserve malformed verified frontmatter")
  const events = currentEvents
    .filter(eventValid)
    .filter((item) => !/^(?:openwiki|opensmallwiki)\//u.test(item.by))
  if (event) events.push(event)
  if (events.length) doc.set("verified", events)
  else doc.delete("verified")
  return Buffer.from(
    `---\n${doc.toString({ lineWidth: 0 })}---\n${match ? body : `\n${body}`}`,
  )
}

export const projectMetadataEffect = Effect.fn("projectMetadata")(function* (
  bytes: Uint8Array,
  page: string,
  claims: Claim[],
  event?: Verification,
) {
  const resources = yield* RepositoryResources
  return yield* Effect.try({
    try: () => project(bytes, page, claims, event, resources),
    catch: (error) => error,
  })
})

// Temporary boundary while the surrounding claims implementation remains JS.
export async function runProjectMetadata(
  bytes: Uint8Array,
  page: string,
  claims: Claim[],
  event: Verification | undefined,
  resources: ResourceAdapter,
): Promise<Buffer> {
  const result = await Effect.runPromise(
    projectMetadataEffect(bytes, page, claims, event).pipe(
      Effect.provide(Layer.succeed(RepositoryResources, resources)),
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  )
  if (!result.ok) throw result.error
  return result.value
}
