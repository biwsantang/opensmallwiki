import { randomUUID } from "node:crypto"
import { lstat, open, rename, unlink } from "node:fs/promises"
import type { SaveFileOperations } from "../types/claims.types.js"

export const nodeSaveFiles: SaveFileOperations = {
  open,
  lstat,
  rename,
  unlink,
  uuid: randomUUID,
}
