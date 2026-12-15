import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { checkClaims, showClaims } from '@opensmallwiki/core';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { sha256Hex } from '@opensmallwiki/core/sha256';
import { ClaimReader, ClaimReadFailure } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { checkoutEvidenceSource } from './CheckoutEvidence.js';
import { locationEffect, readSidecarEffect } from './CheckoutSidecar.js';
import { createEvidenceAdapter } from './CheckoutEvidenceFiles.js';
import type { EvidenceRepository } from './CheckoutEvidence.js';
import type { ClaimsPageTarget } from '@opensmallwiki/core/wiki/checkout-format';
import type { Digest } from 'effect/crypto/Digest';
import type { Path } from 'effect/Path';

export const evidenceAdapter = createEvidenceAdapter({
  error: (message) => ClaimsError.make({ message, code: 'invalid' }),
});

const readFailure = (cause: unknown) => ClaimReadFailure.make({ cause: originalPlatformError(cause) });

export const checkoutClaimReader = Effect.gen(function* () {
  const platform = yield* Effect.context<EvidenceRepository | FileSystem.FileSystem | Path | Digest>();
  const fs = yield* FileSystem.FileSystem;
  return ClaimReader.of({
    open: Effect.fnUntraced(
      function* (target) {
        const paths = yield* locationEffect(target);
        const sidecar = yield* readSidecarEffect({ path: paths.sidecar });
        const readPageVersion = fs.readFile(paths.markdown).pipe(
          Effect.flatMap((value) => sha256Hex({ value })),
          Effect.map((digest) => `sha256:${digest}`),
          Effect.provideContext(platform),
          Effect.mapError(readFailure),
        );
        return { root: paths.root, sidecar, readPageVersion };
      },
      Effect.provideContext(platform),
      Effect.mapError(readFailure),
    ),
  });
});

export const showEffect = (target: ClaimsPageTarget) =>
  showClaims(target).pipe(Effect.provideServiceEffect(ClaimReader, checkoutClaimReader));

export const checkEffect = (target: ClaimsPageTarget) =>
  checkClaims(target).pipe(
    Effect.provideServiceEffect(ClaimReader, checkoutClaimReader),
    Effect.provideServiceEffect(EvidenceSource, checkoutEvidenceSource),
  );
