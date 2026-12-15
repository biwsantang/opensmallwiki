import { isArray } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { isString } from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { claimText, hasOnlyKeys } from '../../../shared/validation.js';
import type { Sidecar } from './ClaimTypes.js';

export class SidecarValidationError extends Schema.TaggedError<SidecarValidationError, { readonly brand: unique symbol }>()(
  'SidecarValidationError',
  { message: Schema.String },
) {}

const hasSidecarKeys = hasOnlyKeys({ allowed: ['schemaVersion', 'pageVersion', 'claims', 'verification'] });
const hasVerificationKeys = hasOnlyKeys({ allowed: ['by', 'at'] });
const hasClaimKeys = hasOnlyKeys({ allowed: ['id', 'statement', 'evidence'] });
const hasEvidenceKeys = hasOnlyKeys({ allowed: ['resource', 'version'] });

const decodeSidecarEnvelope = Schema.decodeUnknownEffect(
  Schema.declare(
    (candidate): candidate is Sidecar =>
      hasSidecarKeys(candidate) &&
      candidate.schemaVersion === 1 &&
      isString(candidate.pageVersion) &&
      /^sha256:[a-f0-9]{64}$/u.test(candidate.pageVersion) &&
      isArray(candidate.claims),
  ),
);

export const validateSidecar = Effect.fn('validateSidecar')(
  decodeSidecarEnvelope,
  Effect.mapError(() => SidecarValidationError.make({ message: 'Invalid sidecar' })),
  Effect.flatMap((sidecar) => {
    const validated = Result.gen(function* () {
      yield* Result.filterOrFail(
        Result.succeed(sidecar),
        (candidate) =>
          candidate.verification === undefined ||
          (hasVerificationKeys(candidate.verification) && claimText(candidate.verification.by) && claimText(candidate.verification.at)),
        () => SidecarValidationError.make({ message: 'Invalid verification' }),
      );

      const ids = new Set<string>();

      for (const claim of sidecar.claims) {
        yield* Result.filterOrFail(
          Result.succeed(claim),
          (candidate) =>
            hasClaimKeys(candidate) &&
            claimText(candidate.id) &&
            !ids.has(candidate.id) &&
            claimText(candidate.statement) &&
            isArray(candidate.evidence) &&
            candidate.evidence.length > 0,
          () => SidecarValidationError.make({ message: 'Invalid or duplicate Claim' }),
        );
        ids.add(claim.id);
        const resources = new Set<string>();

        for (const item of claim.evidence) {
          yield* Result.filterOrFail(
            Result.succeed(item),
            (candidate) =>
              hasEvidenceKeys(candidate) &&
              claimText(candidate.resource) &&
              claimText(candidate.version) &&
              !resources.has(candidate.resource),
            () => SidecarValidationError.make({ message: 'Invalid or duplicate evidence' }),
          );
          resources.add(item.resource);
        }
      }

      return sidecar;
    });

    return Effect.fromResult(validated);
  }),
);
