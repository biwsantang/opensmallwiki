import { checkWiki, listPages } from '@opensmallwiki/core/wiki/read';
import * as Effect from 'effect/Effect';
import { WikiOperationFailure } from '../WikiErrors.js';

export const checkWikiProgram = ({ root }: { root: string }) =>
  checkWiki({ rootInput: root }).pipe(Effect.mapError(({ cause }) => WikiOperationFailure.make({ operation: 'check', cause })));

export const listWikiProgram = ({ root }: { root: string }) =>
  listPages({ rootInput: root }).pipe(Effect.mapError(({ cause }) => WikiOperationFailure.make({ operation: 'list', cause })));
