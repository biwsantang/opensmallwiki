import { String, TaggedError } from "effect/Schema"

export class CliArgumentError extends TaggedError<
  CliArgumentError,
  { readonly brand: unique symbol }
>()("CliArgumentError", { message: String }) {}

export class CliInputLimitError extends TaggedError<
  CliInputLimitError,
  { readonly brand: unique symbol }
>()("CliInputLimitError", { message: String }) {}
