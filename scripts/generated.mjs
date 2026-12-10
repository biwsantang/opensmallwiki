import { createHash } from "node:crypto"
import { lstat, readFile, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

const digest = (value) => createHash("sha256").update(value).digest("hex")
const validName = (name) => /^[a-zA-Z0-9_-]+\.js$/u.test(name)

async function infoOrMissing(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
}

// Never overwrite or remove a file unless the previous manifest identifies its
// exact contents. This is a build convenience, not a filesystem security boundary.
export async function syncGenerated(directory, outputs) {
  const dirInfo = await lstat(directory)
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink())
    throw new Error("Generated output must be a real directory")
  const manifestPath = join(directory, "manifest.json")
  const manifestInfo = await infoOrMissing(manifestPath)
  if (manifestInfo && (!manifestInfo.isFile() || manifestInfo.nlink !== 1))
    throw new Error("Generated manifest must be a regular file")
  const previous = manifestInfo
    ? JSON.parse(await readFile(manifestPath, "utf8"))
    : { schemaVersion: 1, files: {} }
  if (
    previous.schemaVersion !== 1 ||
    !previous.files ||
    typeof previous.files !== "object" ||
    Array.isArray(previous.files) ||
    Object.entries(previous.files).some(
      ([name, hash]) =>
        !validName(name) ||
        typeof hash !== "string" ||
        !/^[a-f0-9]{64}$/u.test(hash),
    )
  )
    throw new Error("Invalid generated manifest")

  const next = new Map(
    [...outputs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
  if ([...next.keys()].some((name) => !validName(name)))
    throw new Error("Invalid generated output name")
  const existing = new Map()
  for (const [name, hash] of Object.entries(previous.files)) {
    const path = join(directory, name)
    const info = await infoOrMissing(path)
    if (!info) continue
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
      throw new Error(`Generated file is not a regular file: ${name}`)
    const contents = await readFile(path)
    if (digest(contents) !== hash)
      throw new Error(
        `Generated file was modified; preserve it before rebuilding: ${name}`,
      )
    existing.set(name, contents)
  }
  for (const name of next.keys()) {
    if (
      !(name in previous.files) &&
      (await infoOrMissing(join(directory, name)))
    )
      throw new Error(`Unmanaged file would be overwritten: ${name}`)
  }

  for (const [name, contents] of next) {
    if (existing.has(name) && Buffer.from(contents).equals(existing.get(name)))
      continue
    await writeFile(join(directory, name), contents, {
      flag: existing.has(name) ? "w" : "wx",
    })
  }
  for (const name of existing.keys())
    if (!next.has(name)) await unlink(join(directory, name))
  const manifest = `${JSON.stringify(
    {
      schemaVersion: 1,
      files: Object.fromEntries(
        [...next].map(([name, contents]) => [name, digest(contents)]),
      ),
    },
    null,
    2,
  )}\n`
  if (!manifestInfo || (await readFile(manifestPath, "utf8")) !== manifest)
    await writeFile(manifestPath, manifest, { flag: manifestInfo ? "w" : "wx" })
}
