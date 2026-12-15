import { initNonEmpty, lastNonEmpty, some } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { isString } from 'effect/Predicate';
import { endsWith, includes, slice, split, startsWith } from 'effect/String';
import { ClaimsError } from './ClaimsError.js';
import { claimText, isStructuralPage } from '../../../shared/validation.js';
import type { NonEmptyArray } from 'effect/Array';

const invalidPage = (message: string) => ClaimsError.make({ message, code: 'invalid' });

export const pagePartsEffect = Effect.fn('pageParts')(function* ({
  page,
}: {
  page: string;
}): Effect.fn.Return<NonEmptyArray<string>, ClaimsError> {
  const validPage = yield* Effect.succeed(page).pipe(
    Effect.filterOrFail(
      (value) => isString(value) && startsWith(value, '/openwiki/') && endsWith(value, '.md'),
      () => invalidPage('Page must be an /openwiki/... .md path'),
    ),
  );

  const invalidPath = () => invalidPage('Invalid path');
  return yield* Effect.succeed(slice(validPage, '/openwiki/'.length)).pipe(
    Effect.filterOrFail((path) => claimText(path) && !includes(path, '\\'), invalidPath),
    Effect.map(split('/')),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) => !some(segments, (part) => part.length === 0 || startsWith(part, '.')),
      invalidPath,
    ),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) => !isStructuralPage({ filename: lastNonEmpty(segments) }),
      () => invalidPage('Structural pages do not own Claims'),
    ),
  );
});

export const claimSidecarParts = (page: NonEmptyArray<string>) => [
  'openwiki',
  '.claims',
  ...initNonEmpty(page),
  `${slice(lastNonEmpty(page), 0, -3)}.json`,
];
