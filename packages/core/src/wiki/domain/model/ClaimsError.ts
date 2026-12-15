import { Literals, String, TaggedError } from 'effect/Schema';

export class SidecarValidationError extends TaggedError<SidecarValidationError, { readonly brand: unique symbol }>()(
  'SidecarValidationError',
  { message: String },
) {}

export class FrontmatterValidationError extends TaggedError<FrontmatterValidationError, { readonly brand: unique symbol }>()(
  'FrontmatterValidationError',
  { message: String },
) {}

export class ClaimsError extends TaggedError<ClaimsError, { readonly brand: unique symbol }>()('ClaimsError', {
  message: String,
  code: Literals(['invalid', 'uncertain']),
}) {}
