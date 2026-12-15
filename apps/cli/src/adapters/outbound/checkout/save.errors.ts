import { identity } from 'effect/Function';
import * as Match from 'effect/Match';
import { Literals, TaggedError, Unknown } from 'effect/Schema';

export class SaveFailure extends TaggedError<SaveFailure, { readonly brand: unique symbol }>()('SaveFailure', {
  operation: Literals(['stage', 'stat']),
  cause: Unknown,
}) {}

export const unwrapSaveFailure = Match.type().pipe(
  Match.when(Match.instanceOf(SaveFailure), ({ cause }) => cause),
  Match.orElse(identity),
);
