import * as Effect from 'effect/Effect';
import { WikiRead } from '@opensmallwiki/core/wiki/read';

export const wikiReadCommands = {
  list: (root: string) => Effect.flatMap(WikiRead, (wiki) => wiki.listPages(root)),
  checkAll: (root: string) => Effect.flatMap(WikiRead, (wiki) => wiki.checkWiki(root)),
  show: (root: string, page: string) => Effect.flatMap(WikiRead, (wiki) => wiki.showClaims({ root, page })),
  check: (root: string, page: string) => Effect.flatMap(WikiRead, (wiki) => wiki.checkClaims({ root, page })),
};
