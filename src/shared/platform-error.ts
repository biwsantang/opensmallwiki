import { PlatformError } from "effect"

// Keep host error messages and errno codes at public boundaries while retaining
// Effect's typed PlatformError inside platform operations.
export const originalPlatformError = (error: unknown): unknown =>
  PlatformError.isPlatformError(error) && error.cause !== undefined
    ? error.cause
    : error

export const errorMessage = (error: unknown): string | undefined => {
  const original = originalPlatformError(error)
  return original !== null &&
    typeof original === "object" &&
    "message" in original &&
    typeof original.message === "string"
    ? original.message
    : undefined
}
