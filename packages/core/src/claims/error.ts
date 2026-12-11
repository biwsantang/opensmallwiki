import { Literals, String, TaggedError } from 'effect/Schema';

export class ClaimsError extends TaggedError<
  ClaimsError,
  { readonly brand: unique symbol }
>()('ClaimsError', {
  message: String,
  code: Literals(['invalid', 'uncertain']),
}) {}
