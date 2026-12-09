import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { parseJson } from "./json.js"
import {
  RepositoryEvidenceResolver,
  parseLineRangeVersion,
} from "./vendor/openwiki/resolver.js"
import { parseRepositoryEvidenceResource } from "./vendor/openwiki/resource.js"
import { OpenWikiIgnore } from "./vendor/openwiki/ignore.js"

const digest = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const text = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.trim() === value &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters in paths and identifiers.
  !/[\u0000-\u001f\u007f]/u.test(value)
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const keys = (value, allowed) =>
  object(value) && Object.keys(value).every((key) => allowed.includes(key))
const hashPattern = /^sha256:[a-f0-9]{64}$/u
const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u

class ClaimsError extends Error {
  constructor(message, code = "invalid") {
    super(message)
    this.code = code
  }
}

function pathParts(value) {
  if (
    !text(value) ||
    value.includes("\\") ||
    value
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || part.startsWith("."),
      )
  )
    throw new ClaimsError("Invalid path")
  return value.split("/")
}

function pageParts(page) {
  if (
    typeof page !== "string" ||
    !page.startsWith("/openwiki/") ||
    !page.endsWith(".md")
  )
    throw new ClaimsError("Page must be an /openwiki/... .md path")
  const parts = pathParts(page.slice("/openwiki/".length))
  if (
    ["index.md", "log.md", "instructions.md"].includes(
      parts.at(-1).toLowerCase(),
    )
  )
    throw new ClaimsError("Structural pages do not own Claims")
  return parts
}

// Reject symlinks in existing components. A single writer and a trusted local
// workspace are still required: these checks are not an atomic sandbox.
async function safePath(root, parts, allowMissing = false) {
  let path = root,
    missing = false
  for (const part of parts) {
    path = join(path, part)
    if (missing) continue
    try {
      if ((await lstat(path)).isSymbolicLink())
        throw new ClaimsError("Symlink path is not supported")
    } catch (error) {
      if (error.code === "ENOENT" && allowMissing) missing = true
      else throw error
    }
  }
  return path
}

function validateSidecar(value) {
  if (
    !keys(value, ["schemaVersion", "pageVersion", "claims", "verification"]) ||
    value.schemaVersion !== 1 ||
    typeof value.pageVersion !== "string" ||
    !hashPattern.test(value.pageVersion) ||
    !Array.isArray(value.claims)
  )
    throw new ClaimsError("Invalid sidecar")
  if (
    value.verification !== undefined &&
    (!keys(value.verification, ["by", "at"]) ||
      !text(value.verification.by) ||
      !text(value.verification.at))
  )
    throw new ClaimsError("Invalid verification")
  const ids = new Set()
  for (const claim of value.claims) {
    if (
      !keys(claim, ["id", "statement", "evidence"]) ||
      !text(claim.id) ||
      ids.has(claim.id) ||
      !text(claim.statement) ||
      !Array.isArray(claim.evidence) ||
      claim.evidence.length === 0
    )
      throw new ClaimsError("Invalid or duplicate Claim")
    ids.add(claim.id)
    const resources = new Set()
    for (const item of claim.evidence) {
      if (
        !keys(item, ["resource", "version"]) ||
        !text(item.resource) ||
        !text(item.version) ||
        resources.has(item.resource)
      )
        throw new ClaimsError("Invalid or duplicate evidence")
      resources.add(item.resource)
    }
  }
  return value
}

function supportedEvidence(item) {
  try {
    const parsed = parseRepositoryEvidenceResource(item.resource)
    return parsed.range
      ? Boolean(parseLineRangeVersion(item.version))
      : evidencePattern.test(item.version)
  } catch {
    return false
  }
}

async function resolveEvidence(root, resource, previousVersion) {
  const rawPath = resource.slice("repo://".length).split("#")[0]
  let decoded
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    throw new ClaimsError("Invalid evidence path encoding")
  }
  if (
    decoded.includes("\\") ||
    decoded
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git",
      )
  )
    throw new ClaimsError("Invalid evidence path")
  const parsed = parseRepositoryEvidenceResource(resource)
  // Preserve the local no-symlink-components rule in addition to upstream's
  // physical path checks.
  await safePath(root, parsed.path.split("/"))
  const openWikiIgnore = await OpenWikiIgnore.load(root)
  const result = await new RepositoryEvidenceResolver({
    rootDir: root,
    openWikiIgnore,
  }).resolve(resource, previousVersion)
  if (!result)
    throw new ClaimsError("Evidence file or line range cannot be resolved")
  return result.evidence
}

async function location(rootInput, page) {
  const root = await realpath(resolve(rootInput))
  const parts = pageParts(page)
  const markdown = await safePath(root, ["openwiki", ...parts])
  if (!(await lstat(markdown)).isFile())
    throw new ClaimsError("Page is not a regular file")
  const sidecar = await safePath(
    root,
    [
      "openwiki",
      ".claims",
      ...parts.slice(0, -1),
      `${parts.at(-1).slice(0, -3)}.json`,
    ],
    true,
  )
  return { root, markdown, sidecar }
}

async function readSidecar(path) {
  try {
    if (!(await lstat(path)).isFile())
      throw new ClaimsError("Sidecar must be a regular file")
    const bytes = await readFile(path)
    return validateSidecar(
      parseJson(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      ),
    )
  } catch (error) {
    if (error.code === "ENOENT") return null
    if (error instanceof ClaimsError) throw error
    throw new ClaimsError(`Cannot read sidecar: ${error.message}`)
  }
}

export async function show(root, page) {
  const paths = await location(root, page)
  return { page, sidecar: await readSidecar(paths.sidecar) }
}

async function evidenceIssues(root, claims) {
  const issues = []
  for (const claim of claims) {
    for (const item of claim.evidence) {
      if (!supportedEvidence(item)) {
        issues.push({
          code: "evidence_version_unsupported",
          claimId: claim.id,
          resource: item.resource,
        })
        continue
      }
      try {
        if (
          (await resolveEvidence(root, item.resource, item.version)).version !==
          item.version
        )
          issues.push({
            code: "evidence_changed",
            claimId: claim.id,
            resource: item.resource,
          })
      } catch (error) {
        issues.push({
          code: "evidence_unresolved",
          claimId: claim.id,
          resource: item.resource,
          message: error.message,
        })
      }
    }
  }
  return issues
}

export async function check(root, page) {
  const paths = await location(root, page)
  const sidecar = await readSidecar(paths.sidecar)
  if (!sidecar)
    return { page, status: "issues", issues: [{ code: "sidecar_missing" }] }
  const issues = await evidenceIssues(paths.root, sidecar.claims)
  if (digest(await readFile(paths.markdown)) !== sidecar.pageVersion)
    issues.unshift({ code: "page_changed" })
  return { page, status: issues.length ? "issues" : "ok", issues }
}

export async function update(root, page, decisions, onSummary = () => {}) {
  if (
    !keys(decisions, ["claims", "confirmedClaimIds", "retractedClaimIds"]) ||
    ["claims", "confirmedClaimIds", "retractedClaimIds"].some(
      (key) => decisions[key] !== undefined && !Array.isArray(decisions[key]),
    )
  )
    throw new ClaimsError(
      "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
    )
  const paths = await location(root, page)
  const old = await readSidecar(paths.sidecar)
  const claims = new Map((old?.claims ?? []).map((claim) => [claim.id, claim]))
  const touched = new Set()
  const summary = { added: [], revised: [], confirmed: [], retracted: [] }
  async function build(input) {
    if (
      !keys(input, ["id", "statement", "evidence"]) ||
      (input.id !== undefined && !text(input.id)) ||
      !text(input.statement) ||
      !Array.isArray(input.evidence) ||
      input.evidence.length === 0
    )
      throw new ClaimsError("Invalid Claim decision")
    const isAdd = input.id === undefined
    const id = input.id ?? randomUUID()
    if (touched.has(id) || (isAdd ? claims.has(id) : !claims.has(id)))
      throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    const seen = new Set(),
      evidence = []
    for (const item of input.evidence) {
      if (!keys(item, ["resource"])) throw new ClaimsError("Invalid evidence")
      const { resource } = item
      if (!text(resource) || seen.has(resource))
        throw new ClaimsError("Invalid or duplicate evidence resource")
      const resolved = await resolveEvidence(paths.root, resource)
      if (seen.has(resolved.resource))
        throw new ClaimsError("Invalid or duplicate evidence resource")
      seen.add(resolved.resource)
      evidence.push(resolved)
    }
    claims.set(id, { id, statement: input.statement, evidence })
    summary[isAdd ? "added" : "revised"].push(id)
  }
  for (const item of decisions.claims ?? []) await build(item)
  for (const id of decisions.confirmedClaimIds ?? []) {
    if (!text(id) || touched.has(id) || !claims.has(id))
      throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    const claim = claims.get(id),
      evidence = []
    for (const item of claim.evidence) {
      if (!supportedEvidence(item))
        throw new ClaimsError("Unsupported evidence version")
      evidence.push(
        await resolveEvidence(paths.root, item.resource, item.version),
      )
    }
    claims.set(id, { ...claim, evidence })
    summary.confirmed.push(id)
  }
  for (const id of decisions.retractedClaimIds ?? []) {
    if (!text(id) || touched.has(id) || !claims.has(id))
      throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    claims.delete(id)
    summary.retracted.push(id)
  }
  const issues = await evidenceIssues(paths.root, [...claims.values()])
  if (issues.length) {
    const detail = issues
      .map((issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`)
      .join("; ")
    throw new ClaimsError(
      `Cannot update: resulting Claims have evidence issues: ${detail}`,
    )
  }
  const resultClaims = [...claims.values()]
  const packageVersion = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ).version
  const verification = resultClaims.length
    ? { by: `opensmallwiki/${packageVersion}`, at: new Date().toISOString() }
    : undefined
  const { projectMetadata } = await import("./metadata.js")
  const currentPage = await readFile(paths.markdown)
  const nextPage = projectMetadata(
    currentPage,
    page,
    resultClaims,
    verification,
  )
  const sidecar = {
    schemaVersion: 1,
    pageVersion: digest(nextPage),
    claims: resultClaims,
    ...(verification ? { verification } : {}),
  }
  await mkdir(dirname(paths.sidecar), { recursive: true })
  await safePath(paths.root, [
    "openwiki",
    ".claims",
    ...pageParts(page).slice(0, -1),
  ])
  const sidecarTemp = `${paths.sidecar}.${randomUUID()}.tmp`
  const pageTemp = `${paths.markdown}.${randomUUID()}.tmp`
  const prepared = []
  try {
    const handle = await open(sidecarTemp, "wx")
    prepared.push(sidecarTemp)
    try {
      await handle.writeFile(`${JSON.stringify(sidecar, null, 2)}\n`)
    } finally {
      await handle.close()
    }
    if (!nextPage.equals(currentPage)) {
      const info = await lstat(paths.markdown)
      const pageHandle = await open(pageTemp, "wx", info.mode & 0o777)
      prepared.push(pageTemp)
      try {
        await pageHandle.writeFile(nextPage)
      } finally {
        await pageHandle.close()
      }
    }
    try {
      if (prepared.includes(pageTemp)) await rename(pageTemp, paths.markdown)
      await rename(sidecarTemp, paths.sidecar)
    } catch (error) {
      throw new ClaimsError(
        `Save outcome uncertain; inspect page and sidecar before retrying: ${error.message}`,
        "uncertain",
      )
    }
  } finally {
    for (const temporary of prepared) await unlink(temporary).catch(() => {})
  }
  onSummary(summary)
  return { page, sidecar }
}
