import { lstat, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import { Context, Effect, Layer } from "effect"

type Issue = {
  code: string
  page?: string
  path?: string
  message?: string
  claimId?: string
  resource?: string
}
type PageReader = {
  check(root: string, page: string): Promise<{ issues: Issue[] }>
  show(
    root: string,
    page: string,
  ): Promise<{
    sidecar: { claims: unknown[] } | null
  }>
}
type PageResult = {
  page: string
  sidecar: "present" | "missing" | "invalid"
  claims: number | null
}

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

const fromPromise = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (error) => error })

// This interop layer will disappear as the page-level claims code migrates.
const pageLayer = (reader: PageReader) =>
  Layer.succeed(
    WikiPages,
    WikiPages.of({
      check: (root, page) => fromPromise(() => reader.check(root, page)),
      show: (root, page) => fromPromise(() => reader.show(root, page)),
    }),
  )

const message = (error: unknown) =>
  error instanceof Error ? error.message : undefined
const isMissing = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT"
const structural = (name: string) =>
  ["index.md", "log.md", "instructions.md"].includes(name.toLowerCase())

// Inspect only files present in this checkout. Never fetch missing Git objects.
const discover = Effect.fn("discover")(function* (rootInput: string) {
  const root = yield* fromPromise(() => realpath(rootInput))
  const wiki = join(root, "openwiki")
  const info = yield* fromPromise(() => lstat(wiki))
  if (info.isSymbolicLink() || !info.isDirectory())
    return yield* Effect.fail(
      new Error("openwiki must be a directory, not a symlink"),
    )
  const pages: string[][] = []
  const issues: Issue[] = []
  const sidecars: string[][] = []

  const walk = (
    dir: string,
    parts: string[],
    claims = false,
  ): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      const entries = yield* fromPromise(() =>
        readdir(dir, { withFileTypes: true }),
      )
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue
        const next = [...parts, entry.name]
        const path = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          issues.push({ code: "symlink_skipped", path: next.join("/") })
        } else if (entry.isDirectory()) {
          yield* walk(path, next, claims)
        } else if (
          entry.isFile() &&
          entry.name.endsWith(claims ? ".json" : ".md")
        ) {
          if (claims) sidecars.push(next)
          else if (!structural(entry.name)) pages.push(next)
        } else if (
          !entry.isFile() &&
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
  const claimsInfo = yield* fromPromise(() => lstat(claimsPath)).pipe(
    Effect.map((value) => ({ found: true as const, value })),
    Effect.catch((error) =>
      isMissing(error)
        ? Effect.succeed({ found: false as const })
        : Effect.fail(error),
    ),
  )
  if (claimsInfo.found) {
    if (claimsInfo.value.isSymbolicLink() || !claimsInfo.value.isDirectory())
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
    status: issues.length ? "issues" : pages.length ? "ok" : "empty",
    pagesChecked: pages.length,
    issues,
  }
})

// Temporary Promise boundary until callers also run in Effect.
async function run<A>(effect: Effect.Effect<A, unknown>) {
  const result = await Effect.runPromise(
    effect.pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  )
  if (!result.ok) throw result.error
  return result.value
}

export const runListWiki = (root: string, reader: PageReader) =>
  run(listWikiEffect(root).pipe(Effect.provide(pageLayer(reader))))

export const runCheckWiki = (root: string, reader: PageReader) =>
  run(checkWikiEffect(root).pipe(Effect.provide(pageLayer(reader))))
