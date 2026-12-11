import { catchIf, succeed } from "effect/Effect"
import { isPlatformError } from "effect/PlatformError"
import { hasProperty, isObjectOrArray, isString } from "effect/Predicate"
import type { Effect } from "effect/Effect"
import type { PlatformError } from "effect/PlatformError"

export function nullIfNotFound<A, R>(operation: Effect<A, PlatformError, R>) {
  return catchIf(
    operation,
    (error) => error.reason._tag === "NotFound",
    () => succeed(null),
  )
}

export const originalPlatformError = (error: unknown): unknown =>
  isPlatformError(error) && error.cause !== undefined ? error.cause : error

export const errorMessage = (error: unknown): string | undefined => {
  const original = originalPlatformError(error)
  return isObjectOrArray(original) &&
    hasProperty(original, "message") &&
    isString(original.message)
    ? original.message
    : undefined
}
