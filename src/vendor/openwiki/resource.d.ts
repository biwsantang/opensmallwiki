export function parseRepositoryEvidenceResource(resource: string): {
  path: string
  range?: unknown
}

export function formatRepositoryEvidenceResource(resource: { path: string }): string
