import { String, TaggedError } from "effect/Schema"

export class ChangesError extends TaggedError<
  ChangesError,
  { readonly brand: unique symbol }
>()("ChangesError", { message: String }) {}

export class InitError extends TaggedError<
  InitError,
  { readonly brand: unique symbol }
>()("InitError", { message: String }) {}

export class WikiError extends TaggedError<
  WikiError,
  { readonly brand: unique symbol }
>()("WikiError", { message: String }) {}
