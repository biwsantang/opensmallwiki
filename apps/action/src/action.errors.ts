import { originalPlatformError } from '@opensmallwiki/core/platform-error';
import { flow } from 'effect/Function';
import * as Match from 'effect/Match';
import {
  optionalKey,
  TaggedError,
  String as Text,
  Unknown,
} from 'effect/Schema';

export class ActionInputError extends TaggedError<
  ActionInputError,
  { readonly brand: unique symbol }
>()('ActionInputError', {
  message: Text,
  cause: optionalKey(Unknown),
}) {}

export class CommentDeliveryError extends TaggedError<
  CommentDeliveryError,
  { readonly brand: unique symbol }
>()('CommentDeliveryError', {
  message: Text,
  cause: optionalKey(Unknown),
}) {}

export const actionErrorMessage = flow(
  originalPlatformError,
  Match.type().pipe(
    Match.when(Match.instanceOf(Error), (error) => error.message),
    Match.orElse(String),
  ),
);
