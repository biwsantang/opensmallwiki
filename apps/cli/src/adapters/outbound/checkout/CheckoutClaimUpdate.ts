import { parsePackageVersion } from '@opensmallwiki/shared-utils/json';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import { checkoutEvidenceSource } from './CheckoutEvidence.js';
import { updateClaims } from '@opensmallwiki/core';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { PackageVersionError } from './ClaimsErrors.js';
import type { ClaimsPageTarget } from '@opensmallwiki/core/wiki/checkout-format';
import type { StoredClaim, Verification } from '@opensmallwiki/core/wiki/page-metadata';

export interface UpdateAdapter<ProjectionError, ProjectionServices = never> {
  packageJsonUrl: URL;
  projectMetadata(
    currentPage: Buffer,
    page: string,
    claims: StoredClaim[],
    verification: Verification | undefined,
  ): Effect.Effect<Buffer, ProjectionError, ProjectionServices>;
  uncertain: (error: unknown) => Error;
}

const readVersion = Effect.fn('readPackageVersion')(function* (url: URL) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packagePath = yield* Effect.mapError(path.fromFileUrl(url), (error) => PackageVersionError.make({ cause: error.cause }));
  const packageJson = yield* fs.readFileString(packagePath);
  return yield* Effect.mapError(parsePackageVersion({ text: packageJson }), ({ cause }) => PackageVersionError.make({ cause }));
});

export const updateEffect = <ProjectionError, ProjectionServices>({
  root,
  page,
  decisions,
  adapter,
}: ClaimsPageTarget & {
  decisions: unknown;
  adapter: UpdateAdapter<ProjectionError, ProjectionServices>;
}) =>
  updateClaims({
    target: { root, page },
    decisions,
    readVersion: readVersion(adapter.packageJsonUrl),
    projectMetadata: (bytes, name, claims, verification) => adapter.projectMetadata(Buffer.from(bytes), name, claims, verification),
    uncertain: adapter.uncertain,
  }).pipe(Effect.provideServiceEffect(EvidenceSource, checkoutEvidenceSource));
