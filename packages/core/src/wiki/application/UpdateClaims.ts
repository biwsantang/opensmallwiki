import { match as matchBoolean } from 'effect/Boolean';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import { sha256Hex } from '../../shared/sha256.js';
import { ClaimCommitter } from '../domain/ports/ClaimCommitter.js';
import { applyDecisionsEffect, validateDecisionsEffect } from './ClaimDecisions.js';
import type { ClaimsPageTarget, Sidecar, StoredClaim, Verification } from '../domain/model/ClaimTypes.js';

export const updateClaims = Effect.fn('updateClaims')(function* <ProjectionError, ProjectionServices, VersionError, VersionServices>({
  target,
  decisions,
  readVersion,
  projectMetadata,
  uncertain,
}: {
  target: ClaimsPageTarget;
  decisions: unknown;
  readVersion: Effect.Effect<unknown, VersionError, VersionServices>;
  projectMetadata: (
    bytes: Uint8Array,
    page: string,
    claims: StoredClaim[],
    verification: Verification | undefined,
  ) => Effect.Effect<Uint8Array, ProjectionError, ProjectionServices>;
  uncertain: (cause: unknown) => Error;
}) {
  const validated = yield* validateDecisionsEffect(decisions);
  const committer = yield* ClaimCommitter;
  const page = yield* committer.open(target);

  const { claims, summary } = yield* applyDecisionsEffect({
    root: page.root,
    oldClaims: page.sidecar?.claims ?? [],
    input: validated,
  });

  const version = yield* readVersion;
  const verification = yield* matchBoolean(claims.length > 0, {
    onFalse: () => Effect.undefined,
    onTrue: () =>
      Effect.gen(function* () {
        return {
          by: `opensmallwiki/${String(version)}`,
          at: yield* Effect.map(DateTime.now, DateTime.formatIso),
        };
      }),
  });

  const currentPage = yield* page.readPage;
  const nextPage = yield* projectMetadata(currentPage, target.page, claims, verification);
  const digest = yield* sha256Hex({ value: nextPage });

  const fields: Sidecar = {
    schemaVersion: 1,
    pageVersion: `sha256:${digest}`,
    claims,
  };
  const sidecar = verification === undefined ? fields : { ...fields, verification };

  yield* page.commit({ currentPage, nextPage, sidecar, uncertain });

  return { result: { page: target.page, sidecar }, summary };
});
