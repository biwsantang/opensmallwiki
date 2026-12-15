import * as Context from 'effect/Context';
import { Literal, TaggedError, Unknown } from 'effect/Schema';
import type { Effect } from 'effect/Effect';
import type { FrontmatterValidationError } from '../../domain/model/ClaimsError.js';
import type { MetadataProjection } from '../../domain/model/ClaimTypes.js';

export class MetadataIOError extends TaggedError<MetadataIOError, { readonly brand: unique symbol }>()('MetadataIOError', {
  operation: Literal('project'),
  cause: Unknown,
}) {}

export class PageMetadataProjector extends Context.Service<
  PageMetadataProjector,
  { readonly project: (input: MetadataProjection) => Effect<Uint8Array, FrontmatterValidationError | MetadataIOError> }
>()('@opensmallwiki/core/wiki/application/ports/PageMetadataProjector') {}
