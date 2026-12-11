import { Context, Effect, FileSystem, Match, Path, pipe } from "effect"
import { flatMap, flatten, join, map } from "effect/Array"
import { isTruthy } from "effect/Predicate"
import { endsWith, localeCompare, replace, startsWith } from "effect/String"
import { nullIfNotFound } from "../shared/platform-error.js"
import { isStructuralPage } from "../shared/validation.js"
import { WikiError } from "./wiki.errors.js"
import type {
  WikiIssue,
  WikiPageListing,
  WikiPageReader,
} from "../types/wiki.types.js"
import type { PlatformError } from "effect/PlatformError"

export class WikiPages extends Context.Service<WikiPages, WikiPageReader>()(
  "@opensmallwiki/core/wiki/wiki/WikiPages",
) {}

const message = Match.type().pipe(
  Match.when(Match.instanceOf(Error), (error) => error.message),
  Match.orElse(() => undefined),
)

const discover = Effect.fn("discover")(function* ({
  rootInput,
}: {
  rootInput: string
}) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const root = yield* fs.realPath(rootInput)
  const wiki = paths.join(root, "openwiki")
  yield* Effect.filterOrFail(
    fs.lstat(wiki),
    (info) => info.type === "Directory",
    () =>
      WikiError.make({
        message: "openwiki must be a directory, not a symlink",
      }),
  )

  const pages: Array<string> = []
  const issues: Array<WikiIssue> = []
  const sidecars: Array<string> = []

  const visitEntry = Effect.fnUntraced(function* ({
    entry,
    dir,
    parts,
    kind,
  }: {
    entry: FileSystem.DirectoryEntry
    dir: string
    parts: Array<string>
    kind: "pages" | "sidecars"
  }) {
    const sidecarsOnly = kind === "sidecars"
    const next = [...parts, entry.name]

    yield* Match.value(entry.type).pipe(
      Match.when("SymbolicLink", () => {
        issues.push({ code: "symlink_skipped", path: join(next, "/") })
        return Effect.void
      }),
      Match.when("Directory", () =>
        walk({ dir: paths.join(dir, entry.name), parts: next, kind }),
      ),
      Match.orElse(() =>
        Effect.when(
          Effect.sync(() => {
            const found = sidecarsOnly ? sidecars : pages
            return entry.type === "File"
              ? found.push(join(next, "/"))
              : issues.push({
                  code: "unsupported_file_type",
                  path: join(sidecarsOnly ? [".claims", ...next] : next, "/"),
                })
          }),
          Effect.sync(
            () =>
              endsWith(entry.name, sidecarsOnly ? ".json" : ".md") &&
              (sidecarsOnly || !isStructuralPage({ filename: entry.name })),
          ),
        ),
      ),
    )
  })

  const walk = Effect.fn("walkWiki")(function* ({
    dir,
    parts,
    kind,
  }: {
    dir: string
    parts: Array<string>
    kind: "pages" | "sidecars"
  }): Effect.fn.Return<void, PlatformError> {
    const entries = yield* fs.readDirectoryEntries(dir)
    for (const entry of entries) {
      yield* startsWith(entry.name, ".")
        ? Effect.void
        : visitEntry({ entry, dir, parts, kind })
    }
  })

  yield* walk({ dir: wiki, parts: [], kind: "pages" })
  const claimsPath = paths.join(wiki, ".claims")

  const claimsInfo = yield* nullIfNotFound(fs.lstat(claimsPath))
  const hasClaimsDirectory = claimsInfo?.type === "Directory"
  yield* hasClaimsDirectory
    ? walk({ dir: claimsPath, parts: [], kind: "sidecars" })
    : Effect.void

  const pageNames = new Set(pages)
  const orphanIssues = flatMap(sidecars, (sidecar) => {
    const name = replace(sidecar, /\.json$/u, ".md")
    return pageNames.has(name)
      ? []
      : [{ code: "orphan_sidecar", page: `/openwiki/${name}` }]
  })

  return {
    root,
    pages,
    issues: [
      ...issues,
      ...(claimsInfo !== null && !hasClaimsDirectory
        ? [{ code: "invalid_claims_directory" }]
        : []),
      ...orphanIssues,
    ],
  }
})

export const listWikiEffect = Effect.fn("listWiki")(function* ({
  rootInput,
}: {
  rootInput: string
}) {
  const { root, pages, issues } = yield* discover({ rootInput })
  const reader = yield* WikiPages
  const results = yield* Effect.forEach(
    pages,
    (name) => {
      const page = `/openwiki/${name}`
      return Effect.match(reader.show(root, page), {
        onSuccess: ({ sidecar }) => ({
          listing: {
            page,
            sidecar: isTruthy(sidecar) ? "present" : "missing",
            claims: sidecar?.claims.length ?? null,
          } satisfies WikiPageListing,
          issues: [],
        }),
        onFailure: ({ cause }) => ({
          listing: {
            page,
            sidecar: "invalid",
            claims: null,
          } satisfies WikiPageListing,
          issues: [{ code: "page_read_error", page, message: message(cause) }],
        }),
      })
    },
    { concurrency: 1 },
  )
  const listings = map(results, (result) => result.listing)
  listings.sort((a, b) => localeCompare(a.page, b.page))

  return {
    scope: "materialized" as const,
    pages: listings,
    issues: [...issues, ...flatMap(results, (result) => result.issues)],
  }
})

export const checkWikiEffect = Effect.fn("checkWiki")(function* ({
  rootInput,
}: {
  rootInput: string
}) {
  const { root, pages, issues } = yield* discover({ rootInput })
  const reader = yield* WikiPages

  const pageIssues = yield* Effect.forEach(
    pages,
    (name) => {
      const page = `/openwiki/${name}`
      return Effect.match(reader.check(root, page), {
        onSuccess: (result) =>
          Array.from(result.issues, (issue) => ({ page, ...issue })),
        onFailure: ({ cause }) => [
          { code: "page_check_error", page, message: message(cause) },
        ],
      })
    },
    { concurrency: 1 },
  )
  const allIssues = [...issues, ...flatten(pageIssues)]
  const status = pipe(
    Match.value({ issues: allIssues.length, pages: pages.length }),
    Match.when(
      ({ issues: count }) => count > 0,
      () => "issues" as const,
    ),
    Match.when({ pages: 0 }, () => "empty" as const),
    Match.orElse(() => "ok" as const),
  )

  return {
    status,
    pagesChecked: pages.length,
    issues: allIssues,
  }
})
