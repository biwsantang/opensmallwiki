import { String, TaggedError } from 'effect/Schema';

export class FrontmatterValidationError extends TaggedError<FrontmatterValidationError, { readonly brand: unique symbol }>()(
  'FrontmatterValidationError',
  { message: String },
) {}
