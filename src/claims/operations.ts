import { Effect, Layer } from "effect"
import { nodeFiles } from "../effect/node-files.js"
import {
  EvidenceRepository,
  isEvidenceExternalError,
} from "../evidence/evidence.js"
import { originalPlatformError } from "../shared/platform-error.js"
import { readProperty } from "../shared/property.js"
import {
  formatRepositoryEvidenceResource,
  parseRepositoryEvidenceResource,
} from "../vendor/openwiki/resource.js"
import {
  checkEffect,
  evidenceAdapter,
  isPackageVersionError,
  showEffect,
  updateEffect,
} from "./claims.js"
import { ClaimsError } from "./error.js"
import { isSaveFailure, liveSaveFiles } from "./save.js"
import type { UpdateAdapter } from "../types/claims.types.js"

const updateServices = Layer.merge(liveSaveFiles, nodeFiles)

export const claimsPageReader = {
  show: (root: string, page: string) =>
    showEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(originalPlatformError),
    ),
  check: (root: string, page: string) =>
    checkEffect({ root, page }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(originalPlatformError),
    ),
}

const show = (root: string, page: string) =>
  claimsPageReader.show(root, page).pipe(Effect.provide(nodeFiles))

const check = (root: string, page: string) =>
  claimsPageReader.check(root, page).pipe(Effect.provide(nodeFiles))

const projectMetadata = Effect.fnUntraced(function* (
  ...args: Parameters<UpdateAdapter["projectMetadata"]>
) {
  const { projectMetadataEffect, RepositoryResources } =
    yield* Effect.tryPromise({
      try: () => import("./metadata.js"),
      catch: (cause) => cause,
    })
  return yield* Effect.provideService(
    projectMetadataEffect(...args),
    RepositoryResources,
    {
      parse: parseRepositoryEvidenceResource,
      format: formatRepositoryEvidenceResource,
    },
  )
})

export function createClaimsOperations(packageJsonUrl: URL) {
  const adapter: UpdateAdapter = {
    packageJsonUrl,
    projectMetadata,
    uncertain: (error) =>
      new ClaimsError(
        `Save outcome uncertain; inspect page and sidecar before retrying: ${readProperty({ source: error, key: "message" })}`,
        "uncertain",
      ),
  }

  const update = (root: string, page: string, decisions: unknown) =>
    updateEffect({ root, page, decisions, adapter }).pipe(
      Effect.catchIf(isPackageVersionError, (error) =>
        Effect.fail(error.cause),
      ),
      Effect.catchIf(isEvidenceExternalError, (error) =>
        Effect.fail(error.cause),
      ),
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.provide(updateServices),
      Effect.catchIf(isSaveFailure, (error) => Effect.fail(error.cause)),
      Effect.mapError(originalPlatformError),
    )

  return { show, check, update }
}
