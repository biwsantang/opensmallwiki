import * as Effect from 'effect/Effect';
import type { ClaimReader } from '../domain/ports/ClaimReader.js';
import type { ClaimsPageTarget } from '../domain/model/ClaimTypes.js';

export const showClaims = Effect.fn('WikiRead.showClaims')(function* (target: ClaimsPageTarget, reader: ClaimReader['Service']) {
  const { sidecar } = yield* reader.open(target);
  return { page: target.page, sidecar };
});
