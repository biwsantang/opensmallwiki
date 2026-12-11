import { TaggedError, Unknown } from "effect/Schema"

export class EvidenceExternalError extends TaggedError<
  EvidenceExternalError,
  { readonly brand: unique symbol }
>()("EvidenceExternalError", { cause: Unknown }) {}

export const isEvidenceExternalError = (
  error: unknown,
): error is EvidenceExternalError => error instanceof EvidenceExternalError
