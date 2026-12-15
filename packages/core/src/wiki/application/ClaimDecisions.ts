import { isArray, join, map } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { and, isString } from 'effect/Predicate';
import { keys } from 'effect/Record';
import * as Schema from 'effect/Schema';
import { ClaimsError } from '../domain/errors.js';
import { claimText, hasOnlyKeys } from '../../shared/validation.js';
import type { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import { checkEvidence } from './EvidenceChecks.js';
import type { StoredClaim } from '../domain/model/ClaimTypes.js';
import type { Evidence } from '../domain/model/EvidenceTypes.js';
import type { EvidenceObservationFailure } from '../domain/ports/EvidenceSource.js';
import type { $Array, Unknown } from 'effect/Schema';

interface ClaimDecision {
  id?: string;
  statement: string;
  evidence: $Array<Unknown>['Type'];
}

const decisionInput = Schema.Struct({
  claims: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  confirmedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  retractedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
});

const hasDecisionKeys = hasOnlyKeys({ allowed: keys(decisionInput.fields) });
const isDecisionInput = Schema.is(decisionInput);
const hasClaimKeys = hasOnlyKeys({ allowed: ['id', 'statement', 'evidence'] });
const hasResourceKey = hasOnlyKeys({ allowed: ['resource'] });

export const validDecisions = and(hasDecisionKeys, isDecisionInput);

const decodeDecisions = Schema.decodeUnknownEffect(Schema.Unknown.pipe(Schema.refine(validDecisions)));

const invalidClaims = (message: string) => ClaimsError.make({ message, code: 'invalid' });

export const validateDecisionsEffect = Effect.fn('validateClaimDecisions')(
  decodeDecisions,
  Effect.mapError(() => invalidClaims('Expected claims, confirmedClaimIds and retractedClaimIds arrays')),
);

const resolveDecisionEvidence = Effect.fnUntraced(function* (
  { root, evidence }: { root: string; evidence: ClaimDecision['evidence'] },
  source: EvidenceSource['Service'],
) {
  const seen = new Set<string>();

  const duplicate = () => invalidClaims('Invalid or duplicate evidence resource');

  return yield* Effect.forEach(
    evidence,
    Effect.fnUntraced(function* (candidate) {
      const item = yield* Effect.filterOrFail(Effect.succeed(candidate), hasResourceKey, () => invalidClaims('Invalid evidence'));

      const resource = yield* Effect.filterOrFail(
        Effect.succeed(item.resource),
        (value): value is string => claimText(value) && !seen.has(value),
        duplicate,
      );

      const resolved = yield* Effect.filterOrFail(source.observe({ root, resource }), (value) => !seen.has(value.resource), duplicate);

      seen.add(resolved.resource);

      return resolved;
    }),
    { concurrency: 1 },
  );
});

const checkResultingClaims = Effect.fn('checkResultingClaims')(function* (
  { root, claims }: { root: string; claims: StoredClaim[] },
  source: EvidenceSource['Service'],
) {
  yield* Effect.filterOrFail(
    checkEvidence({ root, claims }, source),
    (issues) => issues.length === 0,
    (issues) => {
      const descriptions = map(issues, (issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`);

      return invalidClaims(`Cannot update: resulting Claims have evidence issues: ${join(descriptions, '; ')}`);
    },
  );

  return claims;
});

export const applyDecisionsEffect = Effect.fn('applyClaimDecisions')(function* (
  {
    root,
    oldClaims,
    input,
  }: {
    root: string;
    oldClaims: readonly StoredClaim[];
    input: typeof decisionInput.Type;
  },
  source: EvidenceSource['Service'],
  newId: Effect.Effect<string>,
) {
  const decisions = yield* validateDecisionsEffect(input);

  const claims = new Map(map(oldClaims, (claim) => [claim.id, claim] as const));

  const touched = new Set<string>();

  const summary: Record<'added' | 'revised' | 'confirmed' | 'retracted', string[]> = {
    added: [],
    revised: [],
    confirmed: [],
    retracted: [],
  };

  const invalidId = () => invalidClaims('Duplicate decision or unknown Claim ID');

  for (const candidate of decisions.claims ?? []) {
    const decision = yield* Effect.filterOrFail(
      Effect.succeed(candidate),
      (entry): entry is ClaimDecision =>
        hasClaimKeys(entry) &&
        (entry.id === undefined || claimText(entry.id)) &&
        claimText(entry.statement) &&
        isArray(entry.evidence) &&
        entry.evidence.length !== 0,
      () => invalidClaims('Invalid Claim decision'),
    );

    const isAdd = decision.id === undefined;

    const candidateId = isAdd ? yield* newId : decision.id;

    const id = yield* Effect.filterOrFail(
      Effect.succeed(candidateId),
      (value): value is string => isString(value) && !touched.has(value) && claims.has(value) !== isAdd,
      invalidId,
    );

    touched.add(id);

    const evidence = yield* resolveDecisionEvidence(
      {
        root,
        evidence: decision.evidence,
      },
      source,
    );

    claims.set(id, {
      id,
      statement: decision.statement,
      evidence,
    });
    summary[isAdd ? 'added' : 'revised'].push(id);
  }

  for (const candidate of decisions.confirmedClaimIds ?? []) {
    const id = yield* Effect.filterOrFail(
      Effect.succeed(candidate),
      (value): value is string => claimText(value) && !touched.has(value),
      invalidId,
    );

    const claim = yield* Effect.filterOrFail(Effect.succeed(claims.get(id)), (value) => value !== undefined, invalidId);

    touched.add(id);

    const evidence = yield* Effect.forEach(
      claim.evidence,
      (item): Effect.Effect<Evidence, ClaimsError | EvidenceObservationFailure> =>
        source.supports(item)
          ? source.observe({ root, resource: item.resource, previousVersion: item.version })
          : Effect.fail(invalidClaims('Unsupported evidence version')),
      { concurrency: 1 },
    );

    claims.set(id, { ...claim, evidence });
    summary.confirmed.push(id);
  }

  for (const candidate of decisions.retractedClaimIds ?? []) {
    const id = yield* Effect.filterOrFail(
      Effect.succeed(candidate),
      (value): value is string => claimText(value) && !touched.has(value) && claims.has(value),
      invalidId,
    );

    touched.add(id);
    claims.delete(id);
    summary.retracted.push(id);
  }

  return {
    claims: yield* checkResultingClaims(
      {
        root,
        claims: [...claims.values()],
      },
      source,
    ),
    summary,
  };
});
