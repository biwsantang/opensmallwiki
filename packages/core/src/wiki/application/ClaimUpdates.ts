import * as Context from 'effect/Context';
import { Digest, sha256 } from 'effect/crypto/Digest';
import { SecureRandom } from 'effect/crypto/SecureRandom';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { TaggedError, Unknown } from 'effect/Schema';
import { ClaimCommitter } from '../domain/ports/ClaimCommitter.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import { applyDecisionsEffect, validateDecisionsEffect } from './ClaimDecisions.js';
import { PageMetadataProjector } from './ports/PageMetadataProjector.js';
import type { ClaimsError, FrontmatterValidationError } from '../domain/model/ClaimsError.js';
import type { ClaimsPageTarget, Sidecar } from '../domain/model/ClaimTypes.js';
import type { ClaimCommitFailure, ClaimSaveUncertain } from '../domain/ports/ClaimCommitter.js';
import type { EvidenceObservationFailure } from '../domain/ports/EvidenceSource.js';
import type { MetadataIOError } from './ports/PageMetadataProjector.js';

export class ClaimVersionFailure extends TaggedError<ClaimVersionFailure, { readonly brand: unique symbol }>()('ClaimVersionFailure', {
  cause: Unknown,
}) {}

interface UpdateInput {
  readonly target: ClaimsPageTarget;
  readonly decisions: unknown;
}

interface UpdateResult {
  readonly result: { readonly page: string; readonly sidecar: Sidecar };
  readonly summary: Record<'added' | 'revised' | 'confirmed' | 'retracted', string[]>;
}

type UpdateFailure =
  | ClaimsError
  | FrontmatterValidationError
  | ClaimCommitFailure
  | ClaimSaveUncertain
  | EvidenceObservationFailure
  | MetadataIOError
  | ClaimVersionFailure;

interface ClaimUpdatesShape {
  readonly update: (input: UpdateInput) => Effect.Effect<UpdateResult, UpdateFailure>;
}

export class ClaimUpdates extends Context.Service<ClaimUpdates, ClaimUpdatesShape>()('@opensmallwiki/core/wiki/application/ClaimUpdates') {}

export const makeClaimUpdatesLive = (readVersion: Effect.Effect<unknown, ClaimVersionFailure>) =>
  Layer.effect(
    ClaimUpdates,
    Effect.gen(function* () {
      const committer = yield* ClaimCommitter;
      const evidence = yield* EvidenceSource;
      const random = yield* SecureRandom;
      const digest = yield* Digest;
      const metadata = yield* PageMetadataProjector;
      const newId = random.uuidV4();

      const update: ClaimUpdatesShape['update'] = Effect.fn('ClaimUpdates.update')(function* ({ target, decisions }) {
        const validated = yield* validateDecisionsEffect(decisions);
        const page = yield* committer.open(target);
        const { claims, summary } = yield* applyDecisionsEffect(
          { root: page.root, oldClaims: page.sidecar?.claims ?? [], input: validated },
          evidence,
          newId,
        );

        const version = yield* readVersion;
        const verification =
          claims.length === 0
            ? undefined
            : { by: `opensmallwiki/${String(version)}`, at: yield* Effect.map(DateTime.now, DateTime.formatIso) };

        const currentPage = yield* page.readPage;
        const nextPage = yield* metadata.project({ bytes: currentPage, page: target.page, claims, event: verification });
        const hash = yield* digest.digestHex(sha256, nextPage);
        const fields: Sidecar = { schemaVersion: 1, pageVersion: `sha256:${hash}`, claims };
        const sidecar = verification === undefined ? fields : { ...fields, verification };
        yield* page.commit({ currentPage, nextPage, sidecar });

        return { result: { page: target.page, sidecar }, summary };
      });

      return ClaimUpdates.of({ update });
    }),
  );
