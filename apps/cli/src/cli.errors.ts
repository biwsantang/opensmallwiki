import { Literals, String, TaggedError, Unknown } from 'effect/Schema';

export class CliArgumentError extends TaggedError<
  CliArgumentError,
  { readonly brand: unique symbol }
>()('CliArgumentError', { message: String }) {}

export class CliInputLimitError extends TaggedError<
  CliInputLimitError,
  { readonly brand: unique symbol }
>()('CliInputLimitError', { message: String }) {}

export class CliCommandFailure extends TaggedError<
  CliCommandFailure,
  { readonly brand: unique symbol }
>()('CliCommandFailure', {
  source: Literals(['stdin', 'service', 'output']),
  cause: Unknown,
}) {}
