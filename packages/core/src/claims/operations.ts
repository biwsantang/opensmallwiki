import * as Effect from 'effect/Effect';
import { identity, pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import { unwrapEvidenceFailure } from '../evidence/evidence.errors.js';
import { EvidenceRepository } from '../evidence/evidence.js';
import { originalPlatformError } from '../shared/platform-error.js';
import { formatPropertyValue, readProperty } from '../shared/property.js';
import {
  formatRepositoryEvidenceResource,
  parseRepositoryEvidenceResource,
} from '../vendor/openwiki/resource.js';
import {
  ClaimsOperationFailure,
  isMetadataIOError,
  PackageVersionError,
  unwrapSaveFailure,
} from './claims.errors.js';
import { evidenceAdapter, updateEffect } from './claims.js';
import { ClaimsError } from './error.js';
import { projectMetadata, RepositoryResources } from './metadata.js';
import { claimsPageReader } from './page-reader.js';
import type { UpdateAdapter } from '../types/claims.types.js';
import type {
  FrontmatterValidationError,
  MetadataIOError,
} from './claims.errors.js';
import type { Digest } from 'effect/crypto/Digest';

export function createClaimsOperations(packageJsonUrl: URL) {
  const adapter: UpdateAdapter<
    FrontmatterValidationError | MetadataIOError,
    Digest
  > = {
    packageJsonUrl,
    projectMetadata: (bytes, page, claims, event) => pipe(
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

  const update = (
    root: string,
    page: string,
    decisions: Parameters<typeof updateEffect>[0]['decisions'],
  ) => pipe(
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
        Match.orElse(identity),
      );

      return ClaimsOperationFailure.make({
        operation: 'update',
        cause: pipe(
          version,
          unwrapEvidenceFailure,
          unwrapSaveFailure,
          originalPlatformError,
        ),
      });
    }),
  );

  return { ...claimsPageReader, update };
}
