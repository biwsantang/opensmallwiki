import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect, FileSystem, Layer } from "effect"
import { claimsPageReader } from "../claims/operations.js"
import { originalPlatformError } from "../shared/platform-error.js"
import { OpenWikiIgnore } from "../vendor/openwiki/ignore.js"
import { changesEffect, originalChangesError } from "./changes.js"
import { initEffect } from "./init.js"
import { checkWikiEffect, listWikiEffect, WikiPages } from "./wiki.js"

// Capture the filesystem once when constructing the page service. Its methods
// then expose their actual errors without leaking dependencies to their callers.
const wikiPages = Layer.effect(
  WikiPages,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return WikiPages.of({
      show: (root, page) =>
        claimsPageReader
          .show(root, page)
          .pipe(Effect.provideService(FileSystem.FileSystem, fs)),
      check: (root, page) =>
        claimsPageReader
          .check(root, page)
          .pipe(Effect.provideService(FileSystem.FileSystem, fs)),
    })
  }),
)
const wikiServices = wikiPages.pipe(Layer.provideMerge(NodeFileSystem.layer))

export const changes = (root: string, baseline: string) =>
  changesEffect(root, baseline, (path) => OpenWikiIgnore.load(path)).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.mapError((error) =>
      originalPlatformError(originalChangesError(error)),
    ),
  )

export const initWikiProgram = (path: string) =>
  initEffect(path).pipe(
    Effect.provide(NodeFileSystem.layer),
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
