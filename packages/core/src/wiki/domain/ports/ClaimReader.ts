import * as Context from 'effect/Context';
import { TaggedError, Unknown } from 'effect/Schema';
import type { Effect } from 'effect/Effect';
import type { ClaimsPageTarget, Sidecar } from '../model/ClaimTypes.js';

export class ClaimReadFailure extends TaggedError<ClaimReadFailure, { readonly brand: unique symbol }>()('ClaimReadFailure', {
  cause: Unknown,
}) {}

export interface ReadClaimPage {
  readonly root: string;
  readonly sidecar: Sidecar | null;
  readonly readPageVersion: Effect<string, ClaimReadFailure>;
}

export class ClaimReader extends Context.Service<
  ClaimReader,
  { open(target: ClaimsPageTarget): Effect<ReadClaimPage, ClaimReadFailure> }
>()('@opensmallwiki/core/wiki/domain/ports/ClaimReader') {}
