import { ClaimUpdates } from '@opensmallwiki/core';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { formatPropertyValue, readProperty } from '@opensmallwiki/shared-utils/property';
import * as Effect from 'effect/Effect';
import { CliCommandFailure } from './TerminalErrors.js';
import { unwrapSaveFailure } from '../../outbound/checkout/SaveFailure.js';

export const updateCommand = Effect.fn('updateClaimCommand')(
  function* (root: string, page: string, decisions: unknown) {
    const claims = yield* ClaimUpdates;
    return yield* claims.update({ target: { root, page }, decisions });
  },
  Effect.mapError((failure) => {
    if (failure._tag === 'ClaimSaveUncertain') {
      const message = readProperty({ source: failure.cause, key: 'message', required: true });
      return CliCommandFailure.make({
        source: 'service',
        cause: ClaimsError.make({
          message: `Save outcome uncertain; inspect page and sidecar before retrying: ${formatPropertyValue(message)}`,
          code: 'uncertain',
        }),
      });
    }

    const cause = failure._tag === 'ClaimsError' || failure._tag === 'FrontmatterValidationError' ? failure : failure.cause;
    return CliCommandFailure.make({ source: 'service', cause: originalPlatformError(unwrapSaveFailure(cause)) });
  }),
);
