import { randomUUID } from "node:crypto"
import { Effect, Schema } from "effect"
import {
  type Evidence,
  evidenceIssuesEffect,
  EvidenceRepository,
  resolveEvidenceEffect,
  supportedEvidence,
} from "../evidence/evidence.js"
import { claimText, hasOnlyKeys } from "../shared/validation.js"

type StoredClaim = { id: string; statement: string; evidence: Evidence[] }

const decisionFields = ["claims", "confirmedClaimIds", "retractedClaimIds"]
const decisionInput = Schema.Struct({
  claims: Schema.optional(Schema.Array(Schema.Unknown)),
  confirmedClaimIds: Schema.optional(Schema.Array(Schema.Unknown)),
  retractedClaimIds: Schema.optional(Schema.Array(Schema.Unknown)),
})
const isDecisionInput = Schema.is(decisionInput)

// Reject bad input before looking up the page, preserving error ordering.
export const validDecisions = (input: unknown) =>
  hasOnlyKeys(input, decisionFields) && isDecisionInput(input)

export const applyDecisionsEffect = Effect.fn("applyClaimDecisions")(function* (
  root: string,
  oldClaims: StoredClaim[],
  decisions: unknown,
) {
  const adapter = yield* EvidenceRepository
  if (!validDecisions(decisions))
    return yield* Effect.fail(
      adapter.error(
        "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
      ),
    )
  // validDecisions has checked both the exact field set and this schema.
  const inputDecisions = decisions as typeof decisionInput.Type
  const claims = new Map(oldClaims.map((claim) => [claim.id, claim]))
  const touched = new Set<string>()
  const summary: Record<
    "added" | "revised" | "confirmed" | "retracted",
    string[]
  > = {
    added: [],
    revised: [],
    confirmed: [],
    retracted: [],
  }
  for (const input of inputDecisions.claims ?? []) {
    if (
      !hasOnlyKeys(input, ["id", "statement", "evidence"]) ||
      (input.id !== undefined && !claimText(input.id)) ||
      !claimText(input.statement) ||
      !Array.isArray(input.evidence) ||
      input.evidence.length === 0
    )
      return yield* Effect.fail(adapter.error("Invalid Claim decision"))
    const isAdd = input.id === undefined
    const id = isAdd ? randomUUID() : (input.id as string)
    if (touched.has(id) || (isAdd ? claims.has(id) : !claims.has(id)))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    const seen = new Set<string>()
    const evidence: Evidence[] = []
    for (const item of input.evidence) {
      if (!hasOnlyKeys(item, ["resource"]))
        return yield* Effect.fail(adapter.error("Invalid evidence"))
      const { resource } = item
      if (!claimText(resource) || seen.has(resource))
        return yield* Effect.fail(
          adapter.error("Invalid or duplicate evidence resource"),
        )
      const resolved = yield* resolveEvidenceEffect(root, resource)
      if (seen.has(resolved.resource))
        return yield* Effect.fail(
          adapter.error("Invalid or duplicate evidence resource"),
        )
      seen.add(resolved.resource)
      evidence.push(resolved)
    }
    claims.set(id, { id, statement: input.statement, evidence })
    summary[isAdd ? "added" : "revised"].push(id)
  }
  for (const id of inputDecisions.confirmedClaimIds ?? []) {
    if (!claimText(id) || touched.has(id))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    const claim = claims.get(id)
    if (!claim)
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    const evidence: Evidence[] = []
    for (const item of claim.evidence) {
      if (!supportedEvidence(item, adapter))
        return yield* Effect.fail(adapter.error("Unsupported evidence version"))
      evidence.push(
        yield* resolveEvidenceEffect(root, item.resource, item.version),
      )
    }
    claims.set(id, { ...claim, evidence })
    summary.confirmed.push(id)
  }
  for (const id of inputDecisions.retractedClaimIds ?? []) {
    if (!claimText(id) || touched.has(id) || !claims.has(id))
      return yield* Effect.fail(
        adapter.error("Duplicate decision or unknown Claim ID"),
      )
    touched.add(id)
    claims.delete(id)
    summary.retracted.push(id)
  }
  const resultClaims = [...claims.values()]
  const issues = yield* evidenceIssuesEffect(root, resultClaims)
  if (issues.length) {
    const detail = issues
      .map((issue) => `${issue.code}: ${issue.claimId} (${issue.resource})`)
      .join("; ")
    return yield* Effect.fail(
      adapter.error(
        `Cannot update: resulting Claims have evidence issues: ${detail}`,
      ),
    )
  }
  return { claims: resultClaims, summary }
})
