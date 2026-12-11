import { Effect, Schema } from "effect"
import { isArray, join, map } from "effect/Array"
import { isString } from "effect/Predicate"
import { keys } from "effect/Record"
import { randomUUID } from "node:crypto"
import {
  evidenceIssuesEffect,
  EvidenceRepository,
  resolveEvidenceEffect,
  supportedEvidence,
} from "../evidence/evidence.js"
import { claimText, hasOnlyKeys } from "../shared/validation.js"
import type { ClaimDecision, StoredClaim } from "../types/claims.types.js"
import type { EvidenceAdapter } from "../types/evidence.types.js"

const decisionInput = Schema.Struct({
  claims: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  confirmedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  retractedClaimIds: Schema.Unknown.pipe(Schema.Array, Schema.optional),
})

const decisionFields = keys(decisionInput.fields)
const isDecisionInput = Schema.is(decisionInput)

export const validDecisions = (
  input: unknown,
): input is typeof decisionInput.Type =>
  hasOnlyKeys(input, decisionFields) && isDecisionInput(input)

export const validateDecisionsEffect = ({
  input,
  adapter,
}: {
  input: unknown
  adapter: EvidenceAdapter
}) =>
  Effect.filterOrFail(Effect.succeed(input), validDecisions, () =>
    adapter.error(
      "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
    ),
  )

const isClaimDecision = (input: unknown): input is ClaimDecision =>
  hasOnlyKeys(input, ["id", "statement", "evidence"]) &&
  (input.id === undefined || claimText(input.id)) &&
  claimText(input.statement) &&
  isArray(input.evidence) &&
  input.evidence.length !== 0

const resolveDecisionEvidence = Effect.fnUntraced(function* ({
  root,
  evidence,
}: {
  root: string
  evidence: ReadonlyArray<unknown>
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
        (value) => hasOnlyKeys(value, ["resource"]),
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

export const applyDecisionsEffect = Effect.fn("applyClaimDecisions")(
  function* ({
    root,
    oldClaims,
    input,
  }: {
    root: string
    oldClaims: ReadonlyArray<StoredClaim>
    input: unknown
  }) {
    const adapter = yield* EvidenceRepository
    const decisions = yield* validateDecisionsEffect({ input, adapter })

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
        isClaimDecision,
        () => adapter.error("Invalid Claim decision"),
      )

      const isAdd = decision.id === undefined
      const id = yield* Effect.filterOrFail(
        Effect.succeed(isAdd ? randomUUID() : decision.id),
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

    const resultClaims = [...claims.values()]
    yield* Effect.filterOrFail(
      evidenceIssuesEffect({ root, claims: resultClaims }),
      (issues) => issues.length === 0,
      (issues) => {
        const descriptions = map(
          issues,
          (issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`,
        )
        const detail = join(descriptions, "; ")
        return adapter.error(
          `Cannot update: resulting Claims have evidence issues: ${detail}`,
        )
      },
    )

    return { claims: resultClaims, summary }
  },
)
