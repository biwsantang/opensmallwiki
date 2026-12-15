import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import { isTruthy } from 'effect/Predicate';
import { split } from 'effect/String';
import { errorMessage, nullIfNotFound } from '@opensmallwiki/shared-utils/platform-error';
import { checkEvidence } from '@opensmallwiki/core';
import { evidencePath, supportedEvidence } from '@opensmallwiki/core/wiki/checkout-format';
import { EvidenceObservationFailure, EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { EvidenceExternalError, unwrapEvidenceFailure } from './EvidenceErrors.js';
import type { Evidence, EvidenceClaim } from '@opensmallwiki/core/wiki/checkout-format';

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

export const safePathEffect = Effect.fn('safePath')(function* ({
  root,
  parts,
  allowMissing = false,
}: {
  root: string;
  parts: readonly string[];
  allowMissing?: boolean;
}) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  let path = root;
  let missing = false;

  const inspect = Effect.fnUntraced(function* (candidate: string) {
    const stat = fs.lstat(candidate);
    return yield* Effect.filterOrFail(
      allowMissing ? nullIfNotFound(stat) : stat,
      (entry) => entry?.type !== 'SymbolicLink',
      () => adapter.error('Symlink path is not supported'),
    );
  });

  for (const part of parts) {
    path = paths.join(path, part);
    missing = missing || (yield* inspect(path)) === null;
  }

  return path;
});

export const resolveEvidenceEffect = Effect.fn('resolveEvidence')(function* ({
  root,
  resource,
  previousVersion,
}: {
  root: string;
  resource: string;
  previousVersion?: string;
}) {
  const adapter = yield* EvidenceRepository;
  yield* Effect.fromResult(evidencePath(resource)).pipe(Effect.mapError(({ message }) => adapter.error(message)));

  const parsed = yield* Effect.try({
    try: () => adapter.parse(resource),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  });

  yield* safePathEffect({ root, parts: split(parsed.path, '/') });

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

export const checkoutEvidenceSource = Effect.gen(function* () {
  const adapter = yield* EvidenceRepository;
  const platform = yield* Effect.context<EvidenceRepository | FileSystem.FileSystem | Path.Path>();
  return EvidenceSource.of({
    supports: (item) => supportedEvidence({ item, adapter }),
    observe: (input) =>
      resolveEvidenceEffect(input).pipe(
        Effect.provideContext(platform),
        Effect.mapError((failure) => {
          const cause = unwrapEvidenceFailure(failure);
          return EvidenceObservationFailure.make({ cause, detail: errorMessage(cause) });
        }),
      ),
  });
});

export const evidenceIssuesEffect = (input: { root: string; claims: readonly EvidenceClaim[] }) =>
  checkEvidence(input).pipe(Effect.provideServiceEffect(EvidenceSource, checkoutEvidenceSource));
