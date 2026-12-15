import { flatten } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import type { ClaimReader } from '../domain/ports/ClaimReader.js';
import type { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import type { ClaimsIssue, ClaimsPageTarget } from '../domain/model/ClaimTypes.js';
import type { EvidenceClaim, EvidenceIssue } from '../domain/model/EvidenceTypes.js';

export const checkEvidence = Effect.fn('checkEvidence')(function* (
  { root, claims }: { root: string; claims: readonly EvidenceClaim[] },
  source: EvidenceSource['Service'],
) {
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

export const checkClaims = Effect.fn('WikiRead.checkClaims')(function* (
  target: ClaimsPageTarget,
  reader: ClaimReader['Service'],
  source: EvidenceSource['Service'],
) {
  const { root, sidecar, readPageVersion } = yield* reader.open(target);
  if (sidecar === null) {
    return { page: target.page, status: 'issues' as const, issues: [{ code: 'sidecar_missing' }] satisfies ClaimsIssue[] };
  }

  const evidenceIssues = yield* checkEvidence({ root, claims: sidecar.claims }, source);
  const version = yield* readPageVersion;
  const issues: ClaimsIssue[] = version === sidecar.pageVersion ? evidenceIssues : [{ code: 'page_changed' }, ...evidenceIssues];
  return { page: target.page, status: issues.length === 0 ? ('ok' as const) : ('issues' as const), issues };
});
