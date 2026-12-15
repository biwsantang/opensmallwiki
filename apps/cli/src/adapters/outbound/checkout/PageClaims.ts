import * as Effect from 'effect/Effect';
import { ClaimsOperationFailure } from './ClaimsErrors.js';
import { EvidenceRepository } from './CheckoutEvidence.js';
import { checkEffect, evidenceAdapter, showEffect } from './CheckoutClaimReader.js';

export const claimsPageReader = {
  show: (root: string, page: string) =>
    showEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(({ cause }) =>
        ClaimsOperationFailure.make({
          operation: 'show',
          cause,
        }),
      ),
    ),
  check: (root: string, page: string) =>
    checkEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(({ cause }) =>
        ClaimsOperationFailure.make({
          operation: 'check',
          cause,
        }),
      ),
    ),
};
