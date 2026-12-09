import { lstat, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import { check, show } from "./claims.js"

// Inspect only files present in this checkout. Never fetch missing Git objects.
async function discover(rootInput) {
  const root = await realpath(rootInput)
  const wiki = join(root, "openwiki")
  const info = await lstat(wiki)
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error("openwiki must be a directory, not a symlink")
  const pages = [],
    issues = [],
    sidecars = []
  async function walk(dir, parts, claims = false) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const next = [...parts, entry.name],
        path = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        issues.push({ code: "symlink_skipped", path: next.join("/") })
      } else if (entry.isDirectory()) await walk(path, next, claims)
      else if (
        entry.isFile() &&
        entry.name.endsWith(claims ? ".json" : ".md")
      ) {
        if (claims) sidecars.push(next)
        else if (
          !["index.md", "log.md", "instructions.md"].includes(
            entry.name.toLowerCase(),
          )
        )
          pages.push(next)
      } else if (
        !entry.isFile() &&
        entry.name.endsWith(claims ? ".json" : ".md") &&
        (claims ||
          !["index.md", "log.md", "instructions.md"].includes(
            entry.name.toLowerCase(),
          ))
      ) {
        issues.push({
          code: "unsupported_file_type",
          path: [...(claims ? [".claims"] : []), ...next].join("/"),
        })
      }
    }
  }
  await walk(wiki, [])
  const claimsPath = join(wiki, ".claims")
  try {
    const claimsInfo = await lstat(claimsPath)
    if (claimsInfo.isSymbolicLink() || !claimsInfo.isDirectory())
      issues.push({ code: "invalid_claims_directory" })
    else await walk(claimsPath, [], true)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  const pageNames = new Set(pages.map((parts) => parts.join("/")))
  for (const parts of sidecars) {
    const name = parts.join("/").replace(/\.json$/u, ".md")
    if (!pageNames.has(name))
      issues.push({ code: "orphan_sidecar", page: `/openwiki/${name}` })
  }
  return { root, pages, issues }
}

export async function listWiki(rootInput) {
  const { root, pages, issues } = await discover(rootInput)
  const results = []
  for (const parts of pages) {
    const page = `/openwiki/${parts.join("/")}`
    try {
      const { sidecar } = await show(root, page)
      results.push({
        page,
        sidecar: sidecar ? "present" : "missing",
        claims: sidecar?.claims.length ?? null,
      })
    } catch (error) {
      results.push({ page, sidecar: "invalid", claims: null })
      issues.push({ code: "page_read_error", page, message: error.message })
    }
  }
  results.sort((a, b) => a.page.localeCompare(b.page))
  return { scope: "materialized", pages: results, issues }
}

export async function checkWiki(rootInput) {
  const { root, pages, issues } = await discover(rootInput)
  for (const parts of pages) {
    const page = `/openwiki/${parts.join("/")}`
    try {
      const result = await check(root, page)
      for (const issue of result.issues) issues.push({ page, ...issue })
    } catch (error) {
      issues.push({ code: "page_check_error", page, message: error.message })
    }
  }
  return {
    status: issues.length ? "issues" : pages.length ? "ok" : "empty",
    pagesChecked: pages.length,
    issues,
  }
}
