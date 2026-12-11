import { catchIf, succeed } from 'effect/Effect';
import { constUndefined, flow, identity } from 'effect/Function';
import { type as matchType, orElse, when } from 'effect/Match';
import { isPlatformError } from 'effect/PlatformError';
import { and, hasProperty, isObjectOrArray, isString } from 'effect/Predicate';
import type { Effect } from 'effect/Effect';
import type { PlatformError } from 'effect/PlatformError';

export const originalPlatformError = matchType().pipe(
  when(isPlatformError, (error) => error.cause === undefined ? error : error.cause,
  ),
  orElse(identity),
);

export const errorMessage = flow(
  originalPlatformError,
  matchType().pipe(
    when(
      and(isObjectOrArray, hasProperty('message')),
      (original) => isString(original.message) ? original.message : undefined,
    ),
    orElse(constUndefined),
  ),
);

export function nullIfNotFound<A, R>(operation: Effect<A, PlatformError, R>) {
  return catchIf(
    operation,
    (error) => error.reason._tag === 'NotFound',
    () => succeed(null),
  );
}
