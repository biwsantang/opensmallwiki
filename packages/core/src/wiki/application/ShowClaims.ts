import * as Effect from 'effect/Effect';
import { ClaimReader } from '../domain/ports/ClaimReader.js';
import type { ClaimsPageTarget } from '../domain/model/ClaimTypes.js';

export const showClaims = Effect.fn('showClaims')(function* (target: ClaimsPageTarget) {
  const reader = yield* ClaimReader;
  const { sidecar } = yield* reader.open(target);
  return { page: target.page, sidecar };
});
