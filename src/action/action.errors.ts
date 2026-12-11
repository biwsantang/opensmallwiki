import { TaggedError } from "effect/Data"
import { originalPlatformError } from "../shared/platform-error.js"

export class ActionInputError extends TaggedError("ActionInputError")<{
  message: string
  cause?: unknown
}> {}

export class CommentDeliveryError extends TaggedError("CommentDeliveryError")<{
  message: string
  cause?: unknown
}> {}

export const actionErrorMessage = (error: unknown) => {
  const original = originalPlatformError(error)
  return original instanceof Error ? original.message : String(original)
}
