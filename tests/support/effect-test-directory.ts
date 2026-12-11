import { Effect, FileSystem, Path } from "effect"
import { testDirectoryParent } from "./temporary-directory.js"

export const scopedTestDirectory = Effect.fn("scopedTestDirectory")(function* ({
  prefix,
}: {
  prefix: string
}) {
  const fs = yield* FileSystem.FileSystem
  const { join } = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({
    prefix,
    directory: testDirectoryParent(),
  })
  return { root, fs, join }
})
