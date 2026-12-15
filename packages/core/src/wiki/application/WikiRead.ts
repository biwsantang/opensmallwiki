import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ClaimReader } from '../domain/ports/ClaimReader.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import { PageCatalog } from '../domain/ports/PageCatalog.js';
import { checkClaims } from './CheckClaims.js';
import { checkWiki } from './CheckWiki.js';
import { listPages } from './ListPages.js';
import { showClaims } from './ShowClaims.js';
import type { ClaimsPageTarget } from '../domain/model/ClaimTypes.js';

interface WikiReadShape {
  readonly listPages: (root: string) => ReturnType<typeof listPages>;
  readonly checkWiki: (root: string) => ReturnType<typeof checkWiki>;
  readonly showClaims: (target: ClaimsPageTarget) => ReturnType<typeof showClaims>;
  readonly checkClaims: (target: ClaimsPageTarget) => ReturnType<typeof checkClaims>;
}

export class WikiRead extends Context.Service<WikiRead, WikiReadShape>()('@opensmallwiki/core/wiki/application/WikiRead') {}

export const WikiReadLive = Layer.effect(
  WikiRead,
  Effect.gen(function* () {
    const catalog = yield* PageCatalog;
    const reader = yield* ClaimReader;
    const evidence = yield* EvidenceSource;
    const checkPage: WikiReadShape['checkClaims'] = (target) => checkClaims(target, reader, evidence);
    const showPage: WikiReadShape['showClaims'] = (target) => showClaims(target, reader);
    return WikiRead.of({
      listPages: (root) => listPages(root, catalog, showPage),
      checkWiki: (root) => checkWiki(root, catalog, checkPage),
      showClaims: showPage,
      checkClaims: checkPage,
    });
  }),
);
