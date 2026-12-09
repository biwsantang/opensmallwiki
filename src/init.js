import { randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises"
import { join, resolve } from "node:path"

const start = "<!-- OPENWIKI:START -->"
const end = "<!-- OPENWIKI:END -->"
const legacyStart = "<!-- OPENSMALLWIKI:START -->"
const legacyEnd = "<!-- OPENSMALLWIKI:END -->"
const blocks = {
  "AGENTS.md": `${start}\nWhen repository context is needed, consult the relevant pages under openwiki/ and verify important details against source. Start with openwiki/quickstart.md or openwiki/index.md when available.\n${end}`,
  "CLAUDE.md": `${start}\n@AGENTS.md\n${end}`,
}

async function planInstruction(root, name, create) {
  const path = join(root, name)
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    return create
      ? { path, name, content: `${blocks[name]}\n`, created: true }
      : null
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
    throw new Error(`${name} must be a regular file without hard links`)
  const old = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await readFile(path),
  )
  function findBlock(beginMarker, endMarker) {
    const begin = old.indexOf(beginMarker),
      finish = old.indexOf(endMarker)
    if (
      (begin === -1) !== (finish === -1) ||
      (begin !== -1 &&
        (finish < begin ||
          old.indexOf(beginMarker, begin + beginMarker.length) !== -1 ||
          old.indexOf(endMarker, finish + endMarker.length) !== -1))
    )
      throw new Error(`${name} has malformed or duplicate Wiki markers`)
    return begin === -1 ? null : { begin, end: finish + endMarker.length }
  }
  const current = findBlock(start, end),
    legacy = findBlock(legacyStart, legacyEnd)
  if (current && legacy)
    throw new Error(`${name} has conflicting Wiki marker blocks`)
  const block = current ?? legacy
  const content = !block
    ? `${old}${old && !old.endsWith("\n") ? "\n" : ""}${blocks[name]}\n`
    : `${old.slice(0, block.begin)}${blocks[name]}${old.slice(block.end)}`
  return {
    path,
    name,
    content,
    changed: content !== old,
    mode: info.mode & 0o777,
  }
}

export async function init(path) {
  const root = await realpath(resolve(path)),
    wiki = join(root, "openwiki")
  // Validate both instruction files before making any changes.
  const instructions = (
    await Promise.all([
      planInstruction(root, "AGENTS.md", true),
      planInstruction(root, "CLAUDE.md", false),
    ])
  ).filter(Boolean)
  try {
    await mkdir(wiki)
  } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
  const info = await lstat(wiki)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("openwiki must be a directory, not a symlink")
  const created = [],
    preserved = [],
    updated = []
  for (const [name, content] of [
    ["index.md", "# Wiki\n"],
    ["INSTRUCTIONS.md", "# Wiki instructions\n"],
  ]) {
    try {
      await writeFile(join(wiki, name), content, { flag: "wx" })
      created.push(`openwiki/${name}`)
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      preserved.push(`openwiki/${name}`)
    }
  }
  for (const item of instructions) {
    if (item.created) {
      await writeFile(item.path, item.content, { flag: "wx" })
      created.push(item.name)
    } else if (!item.changed) preserved.push(item.name)
    else {
      const temp = join(root, `.opensmallwiki-${randomUUID()}.tmp`)
      try {
        await writeFile(temp, item.content, { flag: "wx", mode: item.mode })
        await rename(temp, item.path)
      } finally {
        await unlink(temp).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
      }
      updated.push(item.name)
    }
  }
  return { root, created, preserved, updated }
}
