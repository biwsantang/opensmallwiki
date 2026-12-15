import { some } from 'effect/Array';
import { isTruthy } from 'effect/Predicate';
import * as Result from 'effect/Result';
import { includes, slice, split, toLowerCase } from 'effect/String';
import { ClaimsError } from './ClaimsError.js';
import type { Evidence } from './EvidenceTypes.js';

const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u;

export const evidencePath = (resource: string) =>
  Result.try({
    try: () => decodeURIComponent(split(slice(resource, 'repo://'.length), '#')[0]),
    catch: () => ClaimsError.make({ message: 'Invalid evidence path encoding', code: 'invalid' }),
  }).pipe(
    Result.filterOrFail(
      (path) =>
        !includes(path, '\\') &&
        !some(split(path, '/'), (part) => part.length === 0 || part === '.' || part === '..' || toLowerCase(part) === '.git'),
      () => ClaimsError.make({ message: 'Invalid evidence path', code: 'invalid' }),
    ),
  );

export const supportedEvidence = <Range>({
  item,
  adapter,
}: {
  item: Evidence;
  adapter: { parse(resource: string): { range?: Range }; parseLineVersion(version: string): boolean };
}): boolean =>
  Result.getOrElse(
    Result.try(() =>
      isTruthy(adapter.parse(item.resource).range) ? adapter.parseLineVersion(item.version) : evidencePattern.test(item.version),
    ),
    () => false,
  );
