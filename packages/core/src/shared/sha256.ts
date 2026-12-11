import { Digest, sha256 } from 'effect/crypto/Digest';
import * as Effect from 'effect/Effect';
import { isString } from 'effect/Predicate';

const utf8 = new TextEncoder();

export const sha256Hex = Effect.fn('sha256Hex')(function* ({
  value,
}: {
  value: string | Uint8Array;
}) {
  const digest = yield* Digest;
  return yield* digest.digestHex(sha256, isString(value) ? utf8.encode(value) : value);
});
