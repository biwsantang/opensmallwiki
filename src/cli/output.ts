import { Match, pipe } from "effect"
import { flatMap, join, map } from "effect/Array"
import { isTruthy } from "effect/Predicate"
import { toEntries } from "effect/Record"
import { trim } from "effect/String"
import type { CommandResult, Summary } from "../types/cli.types.js"

export const usage = `Usage: opensmallwiki <command> [options]

Commands:
  init [path]     Create a minimal Wiki without overwriting files
  list            List materialized Wiki pages and Claims counts
  show            Show Claims for a page
  update          Apply JSON Claim decisions from stdin
  check           Check one page or all materialized pages
  changes         Report working-tree changes from a Git baseline

Options:
  --root DIR      Repository root (default: current directory)
  --page PAGE     Page path, e.g. /openwiki/guide.md
  --all           Check all materialized pages
  --since REV     Git baseline for changes
  --json          Output JSON instead of text
  --help          Show help
  --version       Show version`

export function formatOutput({
  output,
  summary,
}: {
  output: CommandResult
  summary?: Summary | undefined
}): string {
  const lines = Match.value(output).pipe(
    Match.discriminatorsExhaustive("command")({
      init: ({ value }) => [
        ...map(value.created, (path) => `Created ${path}`),
        ...map(value.updated, (path) => `Updated ${path}`),
        ...map(value.preserved, (path) => `Preserved ${path}`),
      ],
      changes: ({ value }) => [
        `Baseline: ${value.baseline}`,
        `Shallow repository: ${value.shallow ? "yes" : "no"}`,
        ...map(value.changes, ({ scope, status, from, path }) =>
          pipe(
            isTruthy(from) ? `${from} -> ` : "",
            (source) =>
              `${scope} ${status} ${source}${path ?? "(ignored destination)"}`,
          ),
        ),
      ],
      list: ({ value }) => [
        `Materialized pages: ${value.pages.length}`,
        ...map(
          value.pages,
          ({ page, sidecar, claims }) =>
            `${page}  ${sidecar}  ${claims === null ? "—" : `${claims} claims`}`,
        ),
        ...map(value.issues, (issue) =>
          trim(
            `Issue: ${issue.code} ${issue.page ?? issue.path ?? ""} ${issue.message ?? ""}`,
          ),
        ),
      ],
      show: ({ value: { page, sidecar } }) =>
        sidecar === null
          ? [`Page: ${page}`, "No Claims sidecar."]
          : [
              `Page: ${page}`,
              `Page version: ${sidecar.pageVersion}`,
              `Claims: ${sidecar.claims.length}`,
              ...flatMap(sidecar.claims, (claim) => [
                `- ${claim.id}: ${claim.statement}`,
                ...map(
                  claim.evidence,
                  (evidence) => `  ${evidence.resource} (${evidence.version})`,
                ),
              ]),
            ],
      update: ({ value }) => [
        `Updated ${value.page}`,
        ...map(toEntries(summary ?? {}), ([key, ids]) =>
          pipe(
            ids.length > 0 ? ` (${join(ids, ", ")})` : "",
            (detail) => `${key}: ${ids.length}${detail}`,
          ),
        ),
      ],
      check: ({ value }) => [
        isTruthy(value.page)
          ? `Page: ${value.page}`
          : `Materialized pages checked: ${value.pagesChecked}`,
        `Status: ${value.status}`,
        ...map(value.issues, (issue) => {
          const details = [
            isTruthy(issue.page) ? ` ${issue.page}` : "",
            isTruthy(issue.claimId) ? ` claim=${issue.claimId}` : "",
            isTruthy(issue.resource) ? ` ${issue.resource}` : "",
            isTruthy(issue.message) ? `: ${issue.message}` : "",
            isTruthy(issue.path) ? ` ${issue.path}` : "",
          ]
          return `- ${issue.code}${join(details, "")}`
        }),
      ],
    }),
  )
  return join(lines, "\n")
}
