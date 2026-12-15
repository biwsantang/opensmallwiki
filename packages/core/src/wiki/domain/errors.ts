import { Literals, String, TaggedError } from 'effect/Schema';

export class ClaimsError extends TaggedError<ClaimsError, { readonly brand: unique symbol }>()('ClaimsError', {
  message: String,
  code: Literals(['invalid', 'uncertain']),
}) {}

export class InitError extends TaggedError<InitError, { readonly brand: unique symbol }>()('InitError', { message: String }) {}
