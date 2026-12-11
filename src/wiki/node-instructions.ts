import { hasProperty, isObjectOrArray } from "effect/Predicate"
import { open, rename, unlink } from "node:fs/promises"

export async function replaceInstruction({
  temporaryPath,
  targetPath,
  content,
  mode,
}: {
  temporaryPath: string
  targetPath: string
  content: string
  mode: number
}): Promise<void> {
  const handle = await open(temporaryPath, "wx", mode)
  try {
    try {
      await handle.writeFile(content)
    } finally {
      await handle.close()
    }
    await rename(temporaryPath, targetPath)
  } catch (error) {
    await unlink(temporaryPath).catch((cleanupError: unknown) => {
      if (
        !isObjectOrArray(cleanupError) ||
        !hasProperty(cleanupError, "code") ||
        cleanupError.code !== "ENOENT"
      ) {
        throw cleanupError
      }
    })
    throw error
  }
}
