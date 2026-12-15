import * as Context from 'effect/Context';
import { TaggedError, Unknown } from 'effect/Schema';
import type { ClaimsPageTarget, Sidecar } from '../model/ClaimTypes.js';
import type { Effect } from 'effect/Effect';

export class ClaimCommitFailure extends TaggedError<ClaimCommitFailure, { readonly brand: unique symbol }>()('ClaimCommitFailure', {
  cause: Unknown,
}) {}

export interface ClaimUpdateTarget {
  readonly root: string;
  readonly sidecar: Sidecar | null;
  readonly readPage: Effect<Uint8Array, ClaimCommitFailure>;
  commit(input: {
    currentPage: Uint8Array;
    nextPage: Uint8Array;
    sidecar: Sidecar;
    uncertain: (cause: unknown) => Error;
  }): Effect<void, ClaimCommitFailure>;
}

export class ClaimCommitter extends Context.Service<
  ClaimCommitter,
  { open(target: ClaimsPageTarget): Effect<ClaimUpdateTarget, ClaimCommitFailure> }
>()('@opensmallwiki/core/wiki/domain/ports/ClaimCommitter') {}
