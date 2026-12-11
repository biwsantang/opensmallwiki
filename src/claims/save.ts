import { Context, Effect, Layer } from "effect"
import { SaveFailure } from "./claims.errors.js"
import { nodeSaveFiles } from "./node-save-files.js"
import type {
  SaveFileOperations,
  SaveInput,
  SaveStage,
} from "../types/claims.types.js"

export { isSaveFailure } from "./claims.errors.js"

export class SaveFiles extends Context.Service<SaveFiles, SaveFileOperations>()(
  "opensmallwiki/SaveFiles",
) {}

export const liveSaveFiles = Layer.succeed(SaveFiles, nodeSaveFiles)

export const saveEffect = Effect.fn("saveClaims")(function* (input: SaveInput) {
  const files = yield* SaveFiles
  const sidecarTemp = `${input.sidecar}.${files.uuid()}.tmp`
  const pageTemp = `${input.markdown}.${files.uuid()}.tmp`
  const prepared: Array<string> = []

  const stage = Effect.fn("stageClaimsFile")(function* ({
    path,
    content,
    mode,
  }: SaveStage) {
    const writeExit = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => files.open(path, "wx", mode),
        catch: (cause) => SaveFailure.make({ operation: "stage", cause }),
      }),
      (handle) => {
        prepared.push(path)
        return Effect.exit(
          Effect.tryPromise({
            try: () => handle.writeFile(content),
            catch: (cause) => SaveFailure.make({ operation: "stage", cause }),
          }),
        )
      },
      (handle) =>
        Effect.tryPromise({
          try: () => handle.close(),
          catch: (cause) => SaveFailure.make({ operation: "stage", cause }),
        }),
    )
    yield* writeExit
  })

  const renamePrepared = ({
    path,
    target,
  }: {
    path: string
    target: "markdown" | "sidecar"
  }) =>
    Effect.tryPromise({
      try: () => files.rename(path, input[target]),
      catch: (error) =>
        SaveFailure.make({
          operation: "commit",
          cause: input.uncertain(error),
        }),
    })

  const replacePage = Effect.gen(function* () {
    const info = yield* Effect.tryPromise({
      try: () => files.lstat(input.markdown),
      catch: (cause) => SaveFailure.make({ operation: "stat", cause }),
    })

    yield* stage({
      path: pageTemp,
      content: input.nextPage,
      mode: info.mode & 0o777,
    })
    yield* renamePrepared({ path: pageTemp, target: "markdown" })
  })

  const cleanup = Effect.forEach(
    prepared,
    (path) =>
      // SAFETY: Ignore rejected unlink promises, including files already renamed.
      Effect.promise(() => files.unlink(path).catch(() => undefined)),
    { concurrency: 1, discard: true },
  )

  const save = Effect.gen(function* () {
    yield* stage({ path: sidecarTemp, content: input.sidecarContent })
    yield* Effect.when(
      replacePage,
      Effect.sync(() => !input.nextPage.equals(input.currentPage)),
    )
    yield* renamePrepared({ path: sidecarTemp, target: "sidecar" })
  })
  yield* save.pipe(Effect.ensuring(cleanup), Effect.uninterruptible)
})
