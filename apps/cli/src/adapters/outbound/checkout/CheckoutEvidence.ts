import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import { isTruthy } from 'effect/Predicate';
import { split } from 'effect/String';
import { errorMessage } from '@opensmallwiki/shared-utils/platform-error';
import { evidencePath, supportedEvidence } from '@opensmallwiki/core/wiki/checkout-format';
import { EvidenceObservationFailure, EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { EvidenceExternalError, unwrapEvidenceFailure } from './EvidenceErrors.js';
import { checkoutPaths } from './CheckoutSidecar.js';
import type { Evidence } from '@opensmallwiki/core/wiki/checkout-format';

export { supportedEvidence } from '@opensmallwiki/core/wiki/checkout-format';
export type { Evidence } from '@opensmallwiki/core/wiki/checkout-format';

export interface EvidenceAdapter<Range = unknown> {
  parse(resource: string): { path: string; range?: Range };
  parseLineVersion(version: string): boolean;
  resolve(root: string, resource: string, previousVersion?: string): Promise<Evidence | null>;
  error(message: string): Error;
}

export class EvidenceRepository extends Context.Service<EvidenceRepository, EvidenceAdapter>()(
  '@opensmallwiki/core/evidence/evidence/EvidenceRepository',
) {}

const resolveEvidence = Effect.fn('resolveEvidence')(function* (
  {
    root,
    resource,
    previousVersion,
  }: {
    root: string;
    resource: string;
    previousVersion?: string;
  },
  adapter: EvidenceRepository['Service'],
  safePath: Effect.Success<typeof checkoutPaths>['safePath'],
) {
  yield* Effect.fromResult(evidencePath(resource)).pipe(Effect.mapError(({ message }) => adapter.error(message)));

  const parsed = yield* Effect.try({
    try: () => adapter.parse(resource),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  });

  yield* safePath({ root, parts: split(parsed.path, '/') });

  const resolving = Effect.tryPromise({
    try: () => adapter.resolve(root, resource, previousVersion),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  });

  return yield* Effect.filterOrFail(
    resolving,
    (evidence): evidence is Evidence => isTruthy(evidence),
    () => adapter.error('Evidence file or line range cannot be resolved'),
  );
});

export const resolveEvidenceEffect = Effect.fnUntraced(function* (input: Parameters<typeof resolveEvidence>[0]) {
  const adapter = yield* EvidenceRepository;
  const { safePath } = yield* checkoutPaths;
  return yield* resolveEvidence(input, adapter, safePath);
});

export const checkoutEvidenceSource = Effect.gen(function* () {
  const adapter = yield* EvidenceRepository;
  const { safePath } = yield* checkoutPaths;
  return EvidenceSource.of({
    supports: (item) => supportedEvidence({ item, adapter }),
    observe: (input) =>
      resolveEvidence(input, adapter, safePath).pipe(
        Effect.mapError((failure) => {
          const cause = unwrapEvidenceFailure(failure);
          return EvidenceObservationFailure.make({ cause, detail: errorMessage(cause) });
        }),
      ),
  });
});
