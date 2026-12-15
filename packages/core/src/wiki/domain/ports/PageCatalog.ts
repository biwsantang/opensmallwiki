import * as Context from 'effect/Context';
import { String, TaggedError, Unknown } from 'effect/Schema';
import type { Effect } from 'effect/Effect';
import type { WikiIssue } from '../model/WikiTypes.js';

export interface PageInventory {
  readonly root: string;
  readonly pages: readonly string[];
  readonly issues: readonly WikiIssue[];
}

export class PageCatalogFailure extends TaggedError<PageCatalogFailure, { readonly brand: unique symbol }>()('PageCatalogFailure', {
  cause: Unknown,
}) {}

export class WikiError extends TaggedError<WikiError, { readonly brand: unique symbol }>()('WikiError', { message: String }) {}

export class PageCatalog extends Context.Service<PageCatalog, { discover(root: string): Effect<PageInventory, PageCatalogFailure> }>()(
  '@opensmallwiki/core/wiki/domain/ports/PageCatalog',
) {}
