import * as Context from 'effect/Context';
import { String, TaggedError, UndefinedOr, Unknown } from 'effect/Schema';
import type { Effect } from 'effect/Effect';
import type { Evidence } from '../model/EvidenceTypes.js';

export class EvidenceObservationFailure extends TaggedError<EvidenceObservationFailure, { readonly brand: unique symbol }>()(
  'EvidenceObservationFailure',
  { cause: Unknown, detail: UndefinedOr(String) },
) {}

export interface EvidenceObservation {
  readonly root: string;
  readonly resource: string;
  readonly previousVersion?: string;
}

export class EvidenceSource extends Context.Service<
  EvidenceSource,
  {
    supports(item: Evidence): boolean;
    observe(input: EvidenceObservation): Effect<Evidence, EvidenceObservationFailure>;
  }
>()('@opensmallwiki/core/wiki/domain/ports/EvidenceSource') {}
