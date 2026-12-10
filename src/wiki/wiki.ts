import { join } from "node:path"
import { Context, Effect, FileSystem } from "effect"

type Issue = {
  code: string
  page?: string
  path?: string
  message?: string
  claimId?: string
  resource?: string
}
type PageResult = {
  page: string
  sidecar: "present" | "missing" | "invalid"
  claims: number | null
}
type Walk = (
  dir: string,
  parts: string[],
  claims?: boolean,
) => Effect.Effect<void, unknown>

export class WikiPages extends Context.Service<
  WikiPages,
  {
    check(
      root: string,
      page: string,
    ): Effect.Effect<{ issues: Issue[] }, unknown>
    show(
      root: string,
      page: string,
    ): Effect.Effect<
      {
        sidecar: { claims: unknown[] } | null
      },
      unknown
    >
  }
>()("opensmallwiki/WikiPages") {}

const message = (error: unknown) =>
  error instanceof Error ? error.message : undefined
const structural = (name: string) =>
  ["index.md", "log.md", "instructions.md"].includes(name.toLowerCase())

// Inspect only files present in this checkout. Never fetch missing Git objects.
const discover = Effect.fn("discover")(function* (rootInput: string) {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(rootInput)
  const wiki = join(root, "openwiki")
  const info = yield* fs.lstat(wiki)
  if (info.type !== "Directory")
    return yield* Effect.fail(
      new Error("openwiki must be a directory, not a symlink"),
    )
  const pages: string[][] = []
  const issues: Issue[] = []
  const sidecars: string[][] = []

  const walk: Walk = Effect.fn("walkWiki")(function* (
    dir: string,
    parts: string[],
    claims = false,
  ) {
    const entries = yield* fs.readDirectoryEntries(dir)
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const next = [...parts, entry.name]
      const path = join(dir, entry.name)
      if (entry.type === "SymbolicLink") {
        issues.push({ code: "symlink_skipped", path: next.join("/") })
      } else if (entry.type === "Directory") {
        yield* walk(path, next, claims)
      } else if (
        entry.type === "File" &&
        entry.name.endsWith(claims ? ".json" : ".md")
      ) {
        if (claims) sidecars.push(next)
        else if (!structural(entry.name)) pages.push(next)
      } else if (
        entry.type !== "File" &&
        entry.name.endsWith(claims ? ".json" : ".md") &&
        (claims || !structural(entry.name))
      ) {
        issues.push({
          code: "unsupported_file_type",
          path: [...(claims ? [".claims"] : []), ...next].join("/"),
        })
      }
    }
  })

  yield* walk(wiki, [])
  const claimsPath = join(wiki, ".claims")
  const claimsInfo = yield* fs.lstat(claimsPath).pipe(
    Effect.map((value) => ({ found: true as const, value })),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed({ found: false as const })
        : Effect.fail(error),
    ),
  )
  if (claimsInfo.found) {
    if (claimsInfo.value.type !== "Directory")
      issues.push({ code: "invalid_claims_directory" })
    else yield* walk(claimsPath, [], true)
  }
  const pageNames = new Set(pages.map((parts) => parts.join("/")))
  for (const parts of sidecars) {
    const name = parts.join("/").replace(/\.json$/u, ".md")
    if (!pageNames.has(name))
      issues.push({ code: "orphan_sidecar", page: `/openwiki/${name}` })
  }
  return { root, pages, issues }
})

export const listWikiEffect = Effect.fn("listWiki")(function* (
  rootInput: string,
) {
  const { root, pages, issues } = yield* discover(rootInput)
  const reader = yield* WikiPages
  const results: PageResult[] = []
  for (const parts of pages) {
    const page = `/openwiki/${parts.join("/")}`
    const result = yield* reader.show(root, page).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    )
    if (result.ok) {
      const sidecar = result.value.sidecar
      results.push({
        page,
        sidecar: sidecar ? "present" : "missing",
        claims: sidecar?.claims.length ?? null,
      })
    } else {
      results.push({ page, sidecar: "invalid", claims: null })
      issues.push({
        code: "page_read_error",
        page,
        message: message(result.error),
      })
    }
  }
  results.sort((a, b) => a.page.localeCompare(b.page))
  return { scope: "materialized" as const, pages: results, issues }
})

export const checkWikiEffect = Effect.fn("checkWiki")(function* (
  rootInput: string,
) {
  const { root, pages, issues } = yield* discover(rootInput)
  const reader = yield* WikiPages
  for (const parts of pages) {
    const page = `/openwiki/${parts.join("/")}`
    const result = yield* reader.check(root, page).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    )
    if (result.ok) {
      for (const issue of result.value.issues) issues.push({ page, ...issue })
    } else {
      issues.push({
        code: "page_check_error",
        page,
        message: message(result.error),
      })
    }
  }
  return {
    status: issues.length
      ? ("issues" as const)
      : pages.length
        ? ("ok" as const)
        : ("empty" as const),
    pagesChecked: pages.length,
    issues,
  }
})
