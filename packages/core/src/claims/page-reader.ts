import * as Effect from 'effect/Effect';
import { EvidenceRepository } from '../evidence/evidence.js';
import { originalPlatformError } from '../shared/platform-error.js';
import { ClaimsOperationFailure } from './claims.errors.js';
import { checkEffect, evidenceAdapter, showEffect } from './claims.js';

export const claimsPageReader = {
  show: (root: string, page: string) =>
    showEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError((error) =>
        ClaimsOperationFailure.make({
          operation: 'show',
          cause: originalPlatformError(error),
        }),
      ),
    ),
  check: (root: string, page: string) =>
    checkEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError((error) =>
        ClaimsOperationFailure.make({
          operation: 'check',
          cause: originalPlatformError(error),
        }),
      ),
    ),
};
