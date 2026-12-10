import { runCheck, runShow, runUpdate } from "./generated/evidence.js"
import {
  RepositoryEvidenceResolver,
  parseLineRangeVersion,
} from "./vendor/openwiki/resolver.js"
import { parseRepositoryEvidenceResource } from "./vendor/openwiki/resource.js"
import { OpenWikiIgnore } from "./vendor/openwiki/ignore.js"

class ClaimsError extends Error {
  constructor(message, code = "invalid") {
    super(message)
    this.code = code
  }
}

const evidenceAdapter = {
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: parseLineRangeVersion,
  error: (message) => new ClaimsError(message),
  resolve: async (root, resource, previousVersion) => {
    const openWikiIgnore = await OpenWikiIgnore.load(root)
    const result = await new RepositoryEvidenceResolver({
      rootDir: root,
      openWikiIgnore,
    }).resolve(resource, previousVersion)
    return result?.evidence ?? null
  },
}
export const show = (root, page) => runShow(root, page, evidenceAdapter)
export const check = (root, page) => runCheck(root, page, evidenceAdapter)

export async function update(root, page, decisions, onSummary = () => {}) {
  const { result, summary } = await runUpdate(
    root,
    page,
    decisions,
    evidenceAdapter,
    {
      packageJsonUrl: new URL("../package.json", import.meta.url),
      projectMetadata: async (...args) => {
        const { projectMetadata } = await import("./metadata.js")
        return projectMetadata(...args)
      },
      uncertain: (error) =>
        new ClaimsError(
          `Save outcome uncertain; inspect page and sidecar before retrying: ${error.message}`,
          "uncertain",
        ),
    },
  )
  onSummary(summary)
  return result
}
