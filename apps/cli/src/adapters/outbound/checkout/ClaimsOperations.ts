import * as Effect from 'effect/Effect';
import { identity, pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import { claimsPageReader } from './PageClaims.js';
import { evidenceAdapter } from './CheckoutClaimReader.js';
import { EvidenceRepository } from './CheckoutEvidence.js';
import { unwrapEvidenceFailure } from './EvidenceErrors.js';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { EvidenceObservationFailure } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { ClaimCommitFailure } from '@opensmallwiki/core/wiki/ports/claim-committer';
import { formatPropertyValue, readProperty } from '@opensmallwiki/shared-utils/property';
import { ClaimsOperationFailure, isMetadataIOError, PackageVersionError, unwrapSaveFailure } from './ClaimsErrors.js';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { RepositoryResources } from '@opensmallwiki/core/wiki/page-metadata';
import { updateEffect } from './CheckoutClaimUpdate.js';
import { projectMetadata } from './YamlPageMetadata.js';
import { formatRepositoryEvidenceResource, parseRepositoryEvidenceResource } from '@opensmallwiki/core/wiki/checkout-format';
import type { UpdateAdapter } from './CheckoutClaimUpdate.js';
import type { FrontmatterValidationError } from '@opensmallwiki/core/claims/error';
import type { MetadataIOError } from './ClaimsErrors.js';
import type { Digest } from 'effect/crypto/Digest';

export function createClaimsOperations(packageJsonUrl: URL) {
  const adapter: UpdateAdapter<FrontmatterValidationError | MetadataIOError, Digest> = {
    packageJsonUrl,
    projectMetadata: (bytes, page, claims, event) =>
      pipe(
        projectMetadata({
          bytes,
          page,
          claims,
          event,
        }),
        Effect.provideService(RepositoryResources, {
          parse: parseRepositoryEvidenceResource,
          format: formatRepositoryEvidenceResource,
        }),
      ),
    uncertain: (error) => {
      const message = readProperty({
        source: error,
        key: 'message',
        required: true,
      });

      return ClaimsError.make({
        message: `Save outcome uncertain; inspect page and sidecar before retrying: ${formatPropertyValue(message)}`,
        code: 'uncertain',
      });
    },
  };

  const update = (root: string, page: string, decisions: Parameters<typeof updateEffect>[0]['decisions']) =>
    pipe(
      updateEffect({
        root,
        page,
        decisions,
        adapter,
      }),
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError((error) => {
        const version = pipe(
          isMetadataIOError(error) ? error.cause : error,
          Match.value,
          Match.when(Match.instanceOf(PackageVersionError), ({ cause }) => cause),
          Match.when(Match.instanceOf(EvidenceObservationFailure), ({ cause }) => cause),
          Match.when(Match.instanceOf(ClaimCommitFailure), ({ cause }) => cause),
          Match.orElse(identity),
        );

        return ClaimsOperationFailure.make({
          operation: 'update',
          cause: pipe(version, unwrapEvidenceFailure, unwrapSaveFailure, originalPlatformError),
        });
      }),
    );

  return { ...claimsPageReader, update };
}
