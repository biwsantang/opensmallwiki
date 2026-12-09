import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { parseJson } from "./json.js"

const digest = bytes => `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const text = value => typeof value === "string" && value.length > 0 && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value)
const object = value => value !== null && typeof value === "object" && !Array.isArray(value)
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key))
const hashPattern = /^sha256:[a-f0-9]{64}$/u
const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u

export class ClaimsError extends Error {
  constructor(message, code = "invalid") {
    super(message)
    this.code = code
  }
}

function pathParts(value) {
  if (!text(value) || value.includes("\\") || value.split("/").some(part => !part || part === "." || part === ".." || part.startsWith(".")))
    throw new ClaimsError("Invalid path")
  return value.split("/")
}

function pageParts(page) {
  if (typeof page !== "string" || !page.startsWith("/openwiki/") || !page.endsWith(".md"))
    throw new ClaimsError("Page must be an /openwiki/... .md path")
  const parts = pathParts(page.slice("/openwiki/".length))
  if (parts.length === 1 && ["index.md", "log.md", "instructions.md"].includes(parts[0].toLowerCase()))
    throw new ClaimsError("Structural pages do not own Claims")
  return parts
}

// Reject symlinks in existing components. A single writer and a trusted local
// workspace are still required: these checks are not an atomic sandbox.
async function safePath(root, parts, allowMissing = false) {
  let path = root, missing = false
  for (const part of parts) {
    path = join(path, part)
    if (missing) continue
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new ClaimsError("Symlink path is not supported")
    } catch (error) {
      if (error.code === "ENOENT" && allowMissing) missing = true
      else throw error
    }
  }
  return path
}

function validateSidecar(value) {
  if (!keys(value, ["schemaVersion", "pageVersion", "claims", "verification"]) ||
      value.schemaVersion !== 1 || typeof value.pageVersion !== "string" ||
      !hashPattern.test(value.pageVersion) || !Array.isArray(value.claims))
    throw new ClaimsError("Invalid sidecar")
  if (value.verification !== undefined && (!keys(value.verification, ["by", "at"]) ||
      !text(value.verification.by) || !text(value.verification.at)))
    throw new ClaimsError("Invalid verification")
  const ids = new Set()
  for (const claim of value.claims) {
    if (!keys(claim, ["id", "statement", "evidence"]) || !text(claim.id) || ids.has(claim.id) ||
        !text(claim.statement) || !Array.isArray(claim.evidence) || claim.evidence.length === 0)
      throw new ClaimsError("Invalid or duplicate Claim")
    ids.add(claim.id)
    const resources = new Set()
    for (const item of claim.evidence) {
      if (!keys(item, ["resource", "version"]) || !text(item.resource) || !text(item.version) ||
          resources.has(item.resource))
        throw new ClaimsError("Invalid or duplicate evidence")
      resources.add(item.resource)
    }
  }
  return value
}

function evidenceParts(resource) {
  if (typeof resource !== "string" || !resource.startsWith("repo://") || /[?#%]/u.test(resource))
    throw new ClaimsError("Only whole-file repo:// evidence is supported")
  const path = resource.slice("repo://".length)
  const parts = path.split("/")
  if (!text(path) || path.includes("\\") ||
      parts.some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
    throw new ClaimsError("Invalid evidence path")
  if (parts[0].toLowerCase() === "openwiki") throw new ClaimsError("Wiki files cannot be evidence")
  return parts
}

async function evidenceVersion(root, resource) {
  const path = await safePath(root, evidenceParts(resource))
  const info = await lstat(path)
  if (!info.isFile()) throw new ClaimsError("Evidence is not a regular file")
  return `repo-file-v1:${digest(await readFile(path))}`
}

async function location(rootInput, page) {
  const root = await realpath(resolve(rootInput))
  const parts = pageParts(page)
  const markdown = await safePath(root, ["openwiki", ...parts])
  if (!(await lstat(markdown)).isFile()) throw new ClaimsError("Page is not a regular file")
  const sidecar = await safePath(root, ["openwiki", ".claims", ...parts.slice(0, -1), `${parts.at(-1).slice(0, -3)}.json`], true)
  return { root, markdown, sidecar }
}

async function readSidecar(path) {
  try {
    if (!(await lstat(path)).isFile()) throw new ClaimsError("Sidecar must be a regular file")
    const bytes = await readFile(path)
    return validateSidecar(parseJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)))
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

export async function check(root, page) {
  const paths = await location(root, page)
  const sidecar = await readSidecar(paths.sidecar)
  if (!sidecar) return { page, status: "issues", issues: [{ code: "sidecar_missing" }] }
  const issues = []
  if (digest(await readFile(paths.markdown)) !== sidecar.pageVersion) issues.push({ code: "page_changed" })
  for (const claim of sidecar.claims) {
    for (const item of claim.evidence) {
      if (!evidencePattern.test(item.version)) {
        issues.push({ code: "evidence_version_unsupported", claimId: claim.id, resource: item.resource })
        continue
      }
      try {
        if (await evidenceVersion(paths.root, item.resource) !== item.version)
          issues.push({ code: "evidence_changed", claimId: claim.id, resource: item.resource })
      } catch (error) {
        issues.push({ code: "evidence_unresolved", claimId: claim.id, resource: item.resource, message: error.message })
      }
    }
  }
  return { page, status: issues.length ? "issues" : "ok", issues }
}

export async function update(root, page, decisions) {
  if (!keys(decisions, ["claims", "confirmedClaimIds", "retractedClaimIds"]) ||
      ["claims", "confirmedClaimIds", "retractedClaimIds"].some(key => decisions[key] !== undefined && !Array.isArray(decisions[key])))
    throw new ClaimsError("Expected claims, confirmedClaimIds and retractedClaimIds arrays")
  const paths = await location(root, page)
  const old = await readSidecar(paths.sidecar)
  const claims = new Map((old?.claims ?? []).map(claim => [claim.id, claim]))
  const touched = new Set()
  async function build(input) {
    if (!keys(input, ["id", "statement", "evidence"]) ||
        (input.id !== undefined && !text(input.id)) || !text(input.statement) ||
        !Array.isArray(input.evidence) || input.evidence.length === 0)
      throw new ClaimsError("Invalid Claim decision")
    const isAdd = input.id === undefined
    const id = input.id ?? randomUUID()
    if (touched.has(id) || (isAdd ? claims.has(id) : !claims.has(id)))
      throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    const seen = new Set(), evidence = []
    for (const item of input.evidence) {
      if (!keys(item, ["resource"])) throw new ClaimsError("Invalid evidence")
      const { resource } = item
      if (!text(resource) || seen.has(resource)) throw new ClaimsError("Invalid or duplicate evidence resource")
      seen.add(resource)
      evidence.push({ resource, version: await evidenceVersion(paths.root, resource) })
    }
    claims.set(id, { id, statement: input.statement, evidence })
  }
  for (const item of decisions.claims ?? []) await build(item)
  for (const id of decisions.confirmedClaimIds ?? []) {
    if (!text(id) || touched.has(id) || !claims.has(id)) throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    const claim = claims.get(id), evidence = []
    for (const item of claim.evidence) {
      if (!evidencePattern.test(item.version)) throw new ClaimsError("Unsupported evidence version")
      evidence.push({ resource: item.resource, version: await evidenceVersion(paths.root, item.resource) })
    }
    claims.set(id, { ...claim, evidence })
  }
  for (const id of decisions.retractedClaimIds ?? []) {
    if (!text(id) || touched.has(id) || !claims.has(id)) throw new ClaimsError("Duplicate decision or unknown Claim ID")
    touched.add(id)
    claims.delete(id)
  }
  // The page is edited independently, so no earlier verification event is
  // carried forward or invented by a Claims update.
  const sidecar = { schemaVersion: 1, pageVersion: digest(await readFile(paths.markdown)), claims: [...claims.values()] }
  await mkdir(dirname(paths.sidecar), { recursive: true })
  await safePath(paths.root, ["openwiki", ".claims", ...pageParts(page).slice(0, -1)])
  const temporary = `${paths.sidecar}.${randomUUID()}.tmp`
  let handle
  try {
    handle = await open(temporary, "wx")
    try {
      await handle.writeFile(`${JSON.stringify(sidecar, null, 2)}\n`)
    } finally {
      await handle.close()
    }
    try {
      await rename(temporary, paths.sidecar)
    } catch (error) {
      throw new ClaimsError(`Save outcome uncertain; inspect sidecar before retrying: ${error.message}`, "uncertain")
    }
  } finally {
    if (handle) await unlink(temporary).catch(() => {})
  }
  return { page, sidecar }
}
