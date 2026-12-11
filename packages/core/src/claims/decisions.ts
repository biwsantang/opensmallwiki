import { Effect, Schema } from "effect"
import { isArray, join, map } from "effect/Array"
import { SecureRandom } from "effect/crypto/SecureRandom"
import { and, isString } from "effect/Predicate"
import { keys } from "effect/Record"
import {
  evidenceIssuesEffect,
  EvidenceRepository,
  resolveEvidenceEffect,
  supportedEvidence,
} from "../evidence/evidence.js"
import { claimText, hasOnlyKeys } from "../shared/validation.js"
import type { ClaimDecision, StoredClaim } from "../types/claims.types.js"

const decisionInput = Schema.Struct({
  claims: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  confirmedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  retractedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
})

const hasDecisionKeys = hasOnlyKeys({ allowed: keys(decisionInput.fields) })
const isDecisionInput = Schema.is(decisionInput)
const hasClaimKeys = hasOnlyKeys({ allowed: ["id", "statement", "evidence"] })
const hasResourceKey = hasOnlyKeys({ allowed: ["resource"] })

export const validDecisions = and(hasDecisionKeys, isDecisionInput)

const decodeDecisions = Schema.decodeUnknownEffect(
  Schema.Unknown.pipe(Schema.refine(validDecisions)),
)

export const validateDecisionsEffect = Effect.fn("validateClaimDecisions")(
  decodeDecisions,
  Effect.catchTag("SchemaError", () =>
    Effect.flatMap(EvidenceRepository, (adapter) =>
      Effect.fail(
        adapter.error(
          "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
        ),
      ),
    ),
  ),
)

const resolveDecisionEvidence = Effect.fnUntraced(function* ({
  root,
  evidence,
}: {
  root: string
  evidence: ClaimDecision["evidence"]
}) {
  const adapter = yield* EvidenceRepository
  const seen = new Set<string>()
  const duplicate = () =>
    adapter.error("Invalid or duplicate evidence resource")

  return yield* Effect.forEach(
    evidence,
    Effect.fnUntraced(function* (candidate) {
      const item = yield* Effect.filterOrFail(
        Effect.succeed(candidate),
        hasResourceKey,
        () => adapter.error("Invalid evidence"),
      )
      const resource = yield* Effect.filterOrFail(
        Effect.succeed(item.resource),
        (value): value is string => claimText(value) && !seen.has(value),
        duplicate,
      )
      const resolved = yield* Effect.filterOrFail(
        resolveEvidenceEffect({ root, resource }),
        (value) => !seen.has(value.resource),
        duplicate,
      )
      seen.add(resolved.resource)
      return resolved
    }),
    { concurrency: 1 },
  )
})

const checkResultingClaims = Effect.fn("checkResultingClaims")(function* ({
  root,
  claims,
}: {
  root: string
  claims: Array<StoredClaim>
}) {
  const adapter = yield* EvidenceRepository
  yield* Effect.filterOrFail(
    evidenceIssuesEffect({ root, claims }),
    (issues) => issues.length === 0,
    (issues) => {
      const descriptions = map(
        issues,
        (issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`,
      )
      return adapter.error(
        `Cannot update: resulting Claims have evidence issues: ${join(descriptions, "; ")}`,
      )
    },
  )
  return claims
})

export const applyDecisionsEffect = Effect.fn("applyClaimDecisions")(
  function* ({
    root,
    oldClaims,
    input,
  }: {
    root: string
    oldClaims: ReadonlyArray<StoredClaim>
    input: typeof decisionInput.Type
  }) {
    const adapter = yield* EvidenceRepository
    const decisions = yield* validateDecisionsEffect(input)

    const claims = new Map(
      map(oldClaims, (claim) => [claim.id, claim] as const),
    )
    const touched = new Set<string>()
    const summary: Record<
      "added" | "revised" | "confirmed" | "retracted",
      Array<string>
    > = {
      added: [],
      revised: [],
      confirmed: [],
      retracted: [],
    }
    const invalidId = () =>
      adapter.error("Duplicate decision or unknown Claim ID")

    for (const candidate of decisions.claims ?? []) {
      const decision = yield* Effect.filterOrFail(
        Effect.succeed(candidate),
        (entry): entry is ClaimDecision =>
          hasClaimKeys(entry) &&
          (entry.id === undefined || claimText(entry.id)) &&
          claimText(entry.statement) &&
          isArray(entry.evidence) &&
          entry.evidence.length !== 0,
        () => adapter.error("Invalid Claim decision"),
      )

      const isAdd = decision.id === undefined
      const candidateId = isAdd
        ? yield* Effect.flatMap(SecureRandom, (random) => random.uuidV4())
        : decision.id
      const id = yield* Effect.filterOrFail(
        Effect.succeed(candidateId),
        (value): value is string =>
          isString(value) && !touched.has(value) && claims.has(value) !== isAdd,
        invalidId,
      )
      touched.add(id)
      const evidence = yield* resolveDecisionEvidence({
        root,
        evidence: decision.evidence,
      })
      claims.set(id, {
        id,
        statement: decision.statement,
        evidence,
      })
      summary[isAdd ? "added" : "revised"].push(id)
    }

    for (const candidate of decisions.confirmedClaimIds ?? []) {
      const id = yield* Effect.filterOrFail(
        Effect.succeed(candidate),
        (value): value is string => claimText(value) && !touched.has(value),
        invalidId,
      )
      const claim = yield* Effect.filterOrFail(
        Effect.succeed(claims.get(id)),
        (value) => value !== undefined,
        invalidId,
      )
      touched.add(id)
      const evidence = yield* Effect.forEach(
        claim.evidence,
        (item) =>
          supportedEvidence({ item, adapter })
            ? resolveEvidenceEffect({
                root,
                resource: item.resource,
                previousVersion: item.version,
              })
            : Effect.fail(adapter.error("Unsupported evidence version")),
        { concurrency: 1 },
      )
      claims.set(id, { ...claim, evidence })
      summary.confirmed.push(id)
    }

    for (const candidate of decisions.retractedClaimIds ?? []) {
      const id = yield* Effect.filterOrFail(
        Effect.succeed(candidate),
        (value): value is string =>
          claimText(value) && !touched.has(value) && claims.has(value),
        invalidId,
      )
      touched.add(id)
      claims.delete(id)
      summary.retracted.push(id)
    }

    return {
      claims: yield* checkResultingClaims({
        root,
        claims: [...claims.values()],
      }),
      summary,
    }
  },
)
