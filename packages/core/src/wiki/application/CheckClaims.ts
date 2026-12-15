import { flatten, prepend } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Result from 'effect/Result';
import { ClaimReader } from '../domain/ports/ClaimReader.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import type { ClaimsIssue, ClaimsPageTarget } from '../domain/model/ClaimTypes.js';
import type { EvidenceClaim, EvidenceIssue } from '../domain/model/EvidenceTypes.js';

export const checkEvidence = Effect.fn('checkEvidence')(function* ({ root, claims }: { root: string; claims: readonly EvidenceClaim[] }) {
  const source = yield* EvidenceSource;
  const byClaim = yield* Effect.forEach(
    claims,
    (claim) =>
      Effect.filterMapEffect(
        claim.evidence,
        (item) =>
          matchBoolean(source.supports(item), {
            onFalse: () =>
              Effect.succeed(
                Result.succeed<EvidenceIssue>({
                  code: 'evidence_version_unsupported',
                  claimId: claim.id,
                  resource: item.resource,
                }),
              ),
            onTrue: () =>
              Effect.match(source.observe({ root, resource: item.resource, previousVersion: item.version }), {
                onFailure: ({ detail }): Result.Result<EvidenceIssue, void> =>
                  Result.succeed({
                    code: 'evidence_unresolved',
                    claimId: claim.id,
                    resource: item.resource,
                    message: detail,
                  }),
                onSuccess: (observed): Result.Result<EvidenceIssue, void> =>
                  matchBoolean(observed.version === item.version, {
                    onTrue: () => Result.failVoid,
                    onFalse: () => Result.succeed({ code: 'evidence_changed', claimId: claim.id, resource: item.resource }),
                  }),
              }),
          }),
        { concurrency: 1 },
      ),
    { concurrency: 1 },
  );
  return flatten(byClaim);
});

export const checkClaims = Effect.fn('checkClaims')(function* (target: ClaimsPageTarget) {
  const reader = yield* ClaimReader;
  const { root, sidecar, readPageVersion } = yield* reader.open(target);

  const issues: ClaimsIssue[] = yield* Match.value(sidecar).pipe(
    Match.when(null, () => Effect.succeed([{ code: 'sidecar_missing' as const }])),
    Match.orElse((current) =>
      Effect.gen(function* () {
        const evidenceIssues = yield* checkEvidence({ root, claims: current.claims });
        const version = yield* readPageVersion;
        return version === current.pageVersion ? evidenceIssues : prepend(evidenceIssues, { code: 'page_changed' as const });
      }),
    ),
  );

  return { page: target.page, status: issues.length === 0 ? 'ok' : 'issues', issues };
});
