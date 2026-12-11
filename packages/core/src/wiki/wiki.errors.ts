import {
  Int,
  Literals,
  NullOr,
  String,
  TaggedError,
  Unknown,
} from 'effect/Schema';

export class ChangesError extends TaggedError<
  ChangesError,
  { readonly brand: unique symbol }
>()('ChangesError', { message: String }) {}

export class ChangesExternalError extends TaggedError<
  ChangesExternalError,
  { readonly brand: unique symbol }
>()('ChangesExternalError', {
  operation: Literals(['git', 'decode', 'ignore']),
  cause: Unknown,
}) {}

export class GitExitError extends TaggedError<
  GitExitError,
  { readonly brand: unique symbol }
>()('GitExitError', {
  message: String,
  status: NullOr(Int),
  signal: NullOr(String),
  stderr: String,
}) {}

export class GitOutputLimitError extends TaggedError<
  GitOutputLimitError,
  { readonly brand: unique symbol }
>()('GitOutputLimitError', {
  message: String,
  stream: Literals(['stdout', 'stderr']),
}) {}

export class InitError extends TaggedError<
  InitError,
  { readonly brand: unique symbol }
>()('InitError', { message: String }) {}

export class InstructionIOError extends TaggedError<
  InstructionIOError,
  { readonly brand: unique symbol }
>()('InstructionIOError', {
  operation: Literals([
    'decode',
    'open',
    'write',
    'close',
    'rename',
    'cleanup',
  ]),
  cause: Unknown,
}) {}

export class WikiError extends TaggedError<
  WikiError,
  { readonly brand: unique symbol }
>()('WikiError', { message: String }) {}

export class WikiOperationFailure extends TaggedError<
  WikiOperationFailure,
  { readonly brand: unique symbol }
>()('WikiOperationFailure', {
  operation: Literals(['changes', 'init', 'check', 'list']),
  cause: Unknown,
}) {}
