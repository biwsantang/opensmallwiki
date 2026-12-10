import { OpenWikiIgnore } from "../vendor/openwiki/ignore.js"
import { parseRepositoryEvidenceResource } from "../vendor/openwiki/resource.js"
import {
  parseLineRangeVersion,
  RepositoryEvidenceResolver,
} from "../vendor/openwiki/resolver.js"
import type { EvidenceAdapter } from "./evidence.js"

// Keep the adapted upstream resolver and ignore rules behind one boundary.
export const createEvidenceAdapter = (
  error: (message: string) => Error,
): EvidenceAdapter => ({
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: parseLineRangeVersion,
  error,
  resolve: async (root, resource, previousVersion) => {
    const openWikiIgnore = await OpenWikiIgnore.load(root)
    const result = await new RepositoryEvidenceResolver({
      rootDir: root,
      openWikiIgnore,
    }).resolve(resource, previousVersion)
    return result?.evidence ?? null
  },
})
