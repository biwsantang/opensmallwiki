import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect } from "effect"
import { EvidenceRepository } from "../evidence/evidence.js"
import {
  formatRepositoryEvidenceResource,
  parseRepositoryEvidenceResource,
} from "../vendor/openwiki/resource.js"
import { originalPlatformError } from "../shared/platform-error.js"
import {
  checkEffect,
  evidenceAdapter,
  showEffect,
  updateEffect,
} from "./claims.js"
import { ClaimsError } from "./error.js"
import { originalSaveError } from "./save.js"

// Wiki aggregation can compose Claims directly without starting a nested runtime.
export const claimsPageReader = {
  show: (root: string, page: string) =>
    showEffect(root, page).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(originalPlatformError),
    ),
  check: (root: string, page: string) =>
    checkEffect(root, page).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.mapError(originalPlatformError),
    ),
}

export function createClaimsOperations(packageJsonUrl: URL) {
  const show = (root: string, page: string) =>
    claimsPageReader.show(root, page).pipe(Effect.provide(NodeFileSystem.layer))
  const check = (root: string, page: string) =>
    claimsPageReader
      .check(root, page)
      .pipe(Effect.provide(NodeFileSystem.layer))
  const update = (root: string, page: string, decisions: unknown) =>
    updateEffect(root, page, decisions, {
      packageJsonUrl,
      projectMetadata: (...args) =>
        // The read-only Action must not load the external YAML dependency.
        Effect.tryPromise({
          try: () => import("./metadata.js"),
          catch: (error) => error,
        }).pipe(
          Effect.flatMap(({ projectMetadataEffect, RepositoryResources }) =>
            projectMetadataEffect(...args).pipe(
              Effect.provideService(RepositoryResources, {
                parse: parseRepositoryEvidenceResource,
                format: formatRepositoryEvidenceResource,
              }),
            ),
          ),
        ),
      uncertain: (error) =>
        new ClaimsError(
          `Save outcome uncertain; inspect page and sidecar before retrying: ${(error as Error).message}`,
          "uncertain",
        ),
    }).pipe(
      Effect.provideService(EvidenceRepository, evidenceAdapter),
      Effect.provide(NodeFileSystem.layer),
      Effect.mapError((error) =>
        originalPlatformError(originalSaveError(error)),
      ),
    )
  return { show, check, update }
}
