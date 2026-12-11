import { OpenWikiIgnore } from "../vendor/openwiki/ignore.js"
import {
  parseLineRangeVersion,
  RepositoryEvidenceResolver,
} from "../vendor/openwiki/resolver.js"
import { parseRepositoryEvidenceResource } from "../vendor/openwiki/resource.js"
import type { EvidenceAdapter } from "./evidence.js"

export const createEvidenceAdapter = ({
  error,
}: {
  error: (message: string) => Error
}): EvidenceAdapter => ({
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: (version) => Boolean(parseLineRangeVersion(version)),
  error,
  resolve: (root, resource, previousVersion) =>
    OpenWikiIgnore.load(root).then((openWikiIgnore) =>
      new RepositoryEvidenceResolver({
        rootDir: root,
        openWikiIgnore,
      })
        .resolve(resource, previousVersion)
        .then((result) => result?.evidence ?? null),
    ),
})
