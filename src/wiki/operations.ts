import { Effect, Layer, pipe } from "effect"
import { claimsPageReader } from "../claims/operations.js"
import { nodeFiles } from "../effect/node-files.js"
import { originalPlatformError } from "../shared/platform-error.js"
import { OpenWikiIgnore } from "../vendor/openwiki/ignore.js"
import { changesEffect } from "./changes.js"
import { initEffect } from "./init.js"
import { checkWikiEffect, listWikiEffect, WikiPages } from "./wiki.js"
import type { FileSystem, Path } from "effect"

const wikiPages = Layer.effect(
  WikiPages,
  Effect.gen(function* () {
    const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    return WikiPages.of({
      show: (root, page) =>
        claimsPageReader.show(root, page).pipe(Effect.provideContext(files)),
      check: (root, page) =>
        claimsPageReader.check(root, page).pipe(Effect.provideContext(files)),
    })
  }),
)

export const wikiServices = wikiPages.pipe(Layer.provideMerge(nodeFiles))

export const changes = (root: string, baseline: string) =>
  pipe(
    changesEffect({
      root,
      baseline,
      loadIgnore: (path) => OpenWikiIgnore.load(path),
    }),
    Effect.provide(nodeFiles),
    Effect.mapError(originalPlatformError),
  )

export const initWikiProgram = (path: string) =>
  initEffect(path).pipe(
    Effect.provide(nodeFiles),
    Effect.mapError(originalPlatformError),
  )

export const checkWikiProgram = (root: string) =>
  checkWikiEffect(root).pipe(
    Effect.provide(wikiServices),
    Effect.mapError(originalPlatformError),
  )

export const listWikiProgram = (root: string) =>
  listWikiEffect(root).pipe(
    Effect.provide(wikiServices),
    Effect.mapError(originalPlatformError),
  )
