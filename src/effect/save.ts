import { randomUUID } from "node:crypto"
import { lstat, open, rename, unlink } from "node:fs/promises"
import { Context, Effect, Layer } from "effect"

type Files = {
  open: typeof open
  lstat: typeof lstat
  rename: typeof rename
  unlink: typeof unlink
  uuid: () => string
}

export class SaveFiles extends Context.Service<SaveFiles, Files>()(
  "opensmallwiki/SaveFiles",
) {}

export const liveSaveFiles = Layer.succeed(
  SaveFiles,
  SaveFiles.of({ open, lstat, rename, unlink, uuid: randomUUID }),
)

const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (error) => error })

type SaveInput = {
  markdown: string
  sidecar: string
  currentPage: Buffer
  nextPage: Buffer
  sidecarContent: string
  uncertain: (error: unknown) => Error
}

// Two files cannot be committed atomically. Stage both before attempting any
// rename and report every rename failure as uncertain without retrying.
export const saveEffect = Effect.fn("saveClaims")(function* (input: SaveInput) {
  const files = yield* SaveFiles
  const sidecarTemp = `${input.sidecar}.${files.uuid()}.tmp`
  const pageTemp = `${input.markdown}.${files.uuid()}.tmp`
  const prepared: string[] = []
  const stage = (path: string, content: string | Buffer, mode?: number) =>
    io(async () => {
      const handle = await files.open(path, "wx", mode)
      prepared.push(path)
      try {
        await handle.writeFile(content)
      } finally {
        await handle.close()
      }
    })
  yield* Effect.gen(function* () {
    yield* stage(sidecarTemp, input.sidecarContent)
    if (!input.nextPage.equals(input.currentPage)) {
      const info = yield* io(() => files.lstat(input.markdown))
      yield* stage(pageTemp, input.nextPage, info.mode & 0o777)
    }
    yield* io(async () => {
      if (prepared.includes(pageTemp))
        await files.rename(pageTemp, input.markdown)
      await files.rename(sidecarTemp, input.sidecar)
    }).pipe(Effect.mapError(input.uncertain))
  }).pipe(
    Effect.ensuring(
      Effect.promise(async () => {
        for (const path of prepared) await files.unlink(path).catch(() => {})
      }),
    ),
    // The Node filesystem promises cannot be cancelled safely. Do not run
    // cleanup concurrently with an interrupted, still-running write or rename.
    Effect.uninterruptible,
  )
})
