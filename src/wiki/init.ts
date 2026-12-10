import { randomUUID } from "node:crypto"
import { rename, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { Effect, FileSystem, Option } from "effect"

const start = "<!-- OPENWIKI:START -->"
const end = "<!-- OPENWIKI:END -->"
const legacyStart = "<!-- OPENSMALLWIKI:START -->"
const legacyEnd = "<!-- OPENSMALLWIKI:END -->"
const blocks = {
  "AGENTS.md": `${start}\nWhen repository context is needed, consult the relevant pages under openwiki/ and verify important details against source. Start with openwiki/quickstart.md or openwiki/index.md when available.\n${end}`,
  "CLAUDE.md": `${start}\n@AGENTS.md\n${end}`,
}
type InstructionName = keyof typeof blocks

const hasCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code

const planInstruction = Effect.fn("planInstruction")(function* (
  root: string,
  name: InstructionName,
  create: boolean,
) {
  const fs = yield* FileSystem.FileSystem
  const path = join(root, name)
  const info = yield* fs
    .lstat(path)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    )
  if (!info)
    return create
      ? { path, name, content: `${blocks[name]}\n`, created: true }
      : null
  if (
    info.type !== "File" ||
    Option.isNone(info.nlink) ||
    info.nlink.value !== 1n
  )
    return yield* Effect.fail(
      new Error(`${name} must be a regular file without hard links`),
    )
  const bytes = yield* fs.readFile(path)
  const old = yield* Effect.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: (error) => error,
  })
  function findBlock(beginMarker: string, endMarker: string) {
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
  // Marker errors are expected validation failures, not Effect defects.
  const markers = yield* Effect.try({
    try: () => ({
      current: findBlock(start, end),
      legacy: findBlock(legacyStart, legacyEnd),
    }),
    catch: (error) => error,
  })
  if (markers.current && markers.legacy)
    return yield* Effect.fail(
      new Error(`${name} has conflicting Wiki marker blocks`),
    )
  const block = markers.current ?? markers.legacy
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
})

export const initEffect = Effect.fn("init")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(resolve(path))
  const wiki = join(root, "openwiki")
  // Validate both instruction files before making any changes.
  const instructions = (yield* Effect.all(
    [
      planInstruction(root, "AGENTS.md", true),
      planInstruction(root, "CLAUDE.md", false),
    ],
    { concurrency: 2 },
  )).filter((item) => item !== null)
  yield* fs
    .makeDirectory(wiki)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "AlreadyExists"
          ? Effect.void
          : Effect.fail(error),
      ),
    )
  const info = yield* fs.lstat(wiki)
  if (info.type !== "Directory")
    return yield* Effect.fail(
      new Error("openwiki must be a directory, not a symlink"),
    )
  const created: string[] = [],
    preserved: string[] = [],
    updated: string[] = []
  for (const [name, content] of [
    ["index.md", "# Wiki\n"],
    ["INSTRUCTIONS.md", "# Wiki instructions\n"],
  ]) {
    const wasCreated = yield* fs
      .writeFileString(join(wiki, name), content, {
        flag: "wx",
      })
      .pipe(
        Effect.as(true),
        Effect.catch((error) =>
          error.reason._tag === "AlreadyExists"
            ? Effect.succeed(false)
            : Effect.fail(error),
        ),
      )
    ;(wasCreated ? created : preserved).push(`openwiki/${name}`)
  }
  for (const item of instructions) {
    if (item.created) {
      yield* fs.writeFileString(item.path, item.content, { flag: "wx" })
      created.push(item.name)
    } else if (!item.changed) preserved.push(item.name)
    else {
      const temp = join(root, `.opensmallwiki-${randomUUID()}.tmp`)
      // Keep the original cleanup and failure propagation semantics.
      yield* Effect.tryPromise({
        try: async () => {
          try {
            await writeFile(temp, item.content, { flag: "wx", mode: item.mode })
            await rename(temp, item.path)
          } finally {
            await unlink(temp).catch((error: unknown) => {
              if (!hasCode(error, "ENOENT")) throw error
            })
          }
        },
        catch: (error) => error,
      })
      updated.push(item.name)
    }
  }
  return { root, created, preserved, updated }
})
