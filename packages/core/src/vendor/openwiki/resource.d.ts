export function parseRepositoryEvidenceResource(resource: string): {
  path: string
  range?: { startLine: number; endLine: number }
}

export function formatRepositoryEvidenceResource(resource: { path: string }): string
