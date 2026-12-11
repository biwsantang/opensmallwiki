import { identity } from 'effect/Function';
import * as Match from 'effect/Match';
import {
  is,
  Literal,
  Literals,
  String,
  TaggedError,
  Unknown,
} from 'effect/Schema';

export class PackageVersionError extends TaggedError<
  PackageVersionError,
  { readonly brand: unique symbol }
>()('PackageVersionError', { cause: Unknown }) {}

export class ClaimsOperationFailure extends TaggedError<
  ClaimsOperationFailure,
  { readonly brand: unique symbol }
>()('ClaimsOperationFailure', {
  operation: Literals(['show', 'check', 'update']),
  cause: Unknown,
}) {}

export class SaveFailure extends TaggedError<
  SaveFailure,
  { readonly brand: unique symbol }
>()('SaveFailure', {
  operation: Literals(['stage', 'stat', 'commit']),
  cause: Unknown,
}) {}

export class SidecarValidationError extends TaggedError<
  SidecarValidationError,
  { readonly brand: unique symbol }
>()('SidecarValidationError', { message: String }) {}

export class FrontmatterValidationError extends TaggedError<
  FrontmatterValidationError,
  { readonly brand: unique symbol }
>()('FrontmatterValidationError', { message: String }) {}

export class MetadataIOError extends TaggedError<
  MetadataIOError,
  { readonly brand: unique symbol }
>()('MetadataIOError', {
  operation: Literal('project'),
  cause: Unknown,
}) {}

export const isMetadataIOError = is(MetadataIOError);

export const unwrapSaveFailure = Match.type().pipe(
  Match.when(Match.instanceOf(SaveFailure), ({ cause }) => cause),
  Match.orElse(identity),
);
