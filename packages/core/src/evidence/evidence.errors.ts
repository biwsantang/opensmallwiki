import { Match } from "effect"
import { identity } from "effect/Function"
import { TaggedError, Unknown } from "effect/Schema"

export class EvidenceExternalError extends TaggedError<
  EvidenceExternalError,
  { readonly brand: unique symbol }
>()("EvidenceExternalError", { cause: Unknown }) {}

export const unwrapEvidenceFailure = Match.type().pipe(
  Match.when(Match.instanceOf(EvidenceExternalError), ({ cause }) => cause),
  Match.orElse(identity),
)
