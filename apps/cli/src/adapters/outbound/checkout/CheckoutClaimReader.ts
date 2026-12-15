import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { Digest, sha256 } from 'effect/crypto/Digest';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { ClaimReader, ClaimReadFailure } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { checkoutPaths, readSidecar } from './CheckoutSidecar.js';

const readFailure = (cause: unknown) => ClaimReadFailure.make({ cause: originalPlatformError(cause) });

export const checkoutClaimReader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest;
  const { locate } = yield* checkoutPaths;
  return ClaimReader.of({
    open: Effect.fnUntraced(function* (target) {
      const paths = yield* locate(target);
      const sidecar = yield* readSidecar(fs, paths.sidecar);
      const readPageVersion = fs.readFile(paths.markdown).pipe(
        Effect.flatMap((value) => digest.digestHex(sha256, value)),
        Effect.map((digest) => `sha256:${digest}`),
        Effect.mapError(readFailure),
      );
      return { root: paths.root, sidecar, readPageVersion };
    }, Effect.mapError(readFailure)),
  });
});
