// Adapter to the pinned OpenWiki resource parser.
import { runProjectMetadata } from "./generated/metadata.js"
import {
  formatRepositoryEvidenceResource,
  parseRepositoryEvidenceResource,
} from "./vendor/openwiki/resource.js"

export function projectMetadata(bytes, page, claims, event) {
  return runProjectMetadata(bytes, page, claims, event, {
    parse: parseRepositoryEvidenceResource,
    format: formatRepositoryEvidenceResource,
  })
}
