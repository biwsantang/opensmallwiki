import { OpenWikiIgnore } from "../vendor/openwiki/ignore.js"
import {
  parseLineRangeVersion,
  RepositoryEvidenceResolver,
} from "../vendor/openwiki/resolver.js"
import { parseRepositoryEvidenceResource } from "../vendor/openwiki/resource.js"
import type { EvidenceAdapter } from "./evidence.js"

export const createEvidenceAdapter = (
  error: (message: string) => Error,
): EvidenceAdapter => ({
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: (version) => Boolean(parseLineRangeVersion(version)),
  error,
  resolve: async (root, resource, previousVersion) => {
    const result = await new RepositoryEvidenceResolver({
      rootDir: root,
      openWikiIgnore: await OpenWikiIgnore.load(root),
    }).resolve(resource, previousVersion)

    return result?.evidence ?? null
  },
})
