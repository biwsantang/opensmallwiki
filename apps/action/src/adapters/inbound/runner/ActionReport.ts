import { sha256Hex } from '@opensmallwiki/core/sha256';
import { join, reduce, takeWhileFilter } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import { isTruthy } from 'effect/Predicate';
import * as Result from 'effect/Result';
import { replaceAll, slice } from 'effect/String';
import type { ActionFinding, ActionReport } from '../../ActionTypes.js';

const warnings = new Set(['page_changed', 'evidence_changed', 'evidence_unresolved', 'orphan_sidecar']);

export function counts(report: ActionReport) {
  const warning = reduce(report.issues, 0, (total, issue) => (warnings.has(issue.code) ? total + 1 : total));
  return { warning, error: report.issues.length - warning };
}

function renderFindingText({ value, limit }: { value: string | undefined; limit: number }) {
  return pipe(
    value,
    String,
    slice(0, limit),
    replaceAll(/[\r\n]+/gu, ' '),
    replaceAll('&', '&#38;'),
    replaceAll('<', '&#60;'),
    replaceAll('>', '&#62;'),
    replaceAll('`', '&#96;'),
    replaceAll('|', '&#124;'),
    replaceAll('@', '&#64;'),
    replaceAll('[', '&#91;'),
    replaceAll(']', '&#93;'),
    replaceAll('*', '&#42;'),
    replaceAll('_', '&#95;'),
    replaceAll('://', ':&#47;&#47;'),
    replaceAll(/www\./giu, 'www&#46;'),
  );
}

function findingCell({ issue, primary, fallback }: { issue: ActionFinding; primary: 'page' | 'resource'; fallback: 'path' | 'message' }) {
  const preferred = issue[primary];
  const value = isTruthy(preferred) ? preferred : issue[fallback];
  return renderFindingText({ value: isTruthy(value) ? value : '—', limit: 300 });
}

function findingRow(issue: ActionFinding) {
  const level = warnings.has(issue.code) ? 'warning' : 'error';
  const location = findingCell({ issue, primary: 'page', fallback: 'path' });
  const code = renderFindingText({ value: issue.code, limit: 100 });
  const detail = findingCell({ issue, primary: 'resource', fallback: 'message' });
  return `| ${level} | ${location} | ${code} | ${detail} |`;
}

function findingTable({ heading, report }: { heading: readonly string[]; report: ActionReport }) {
  const table = ['', '| Severity | Page or path | Issue | Details |', '| --- | --- | --- | --- |'];
  let remainingBytes = 45_000 - Buffer.byteLength(join([...heading, ...table], '\n'));
  const rows = takeWhileFilter(report.issues.slice(0, 50), (issue) => {
    const row = findingRow(issue);
    remainingBytes -= 1 + Buffer.byteLength(row);
    return remainingBytes < 0 ? Result.failVoid : Result.succeed(row);
  });

  return matchBoolean(report.issues.length > rows.length, {
    onFalse: () => [...table, ...rows],
    onTrue: () => [...table, ...rows, '', `${report.issues.length - rows.length} more finding(s); see the workflow log.`],
  });
}

export const marker = Effect.fn('wikiReportMarker')(function* ({ root }: { root: string }) {
  const digest = yield* sha256Hex({ value: root });
  return `<!-- opensmallwiki:${slice(digest, 0, 24)} -->`;
});

export function render({ report, markerText, runUrl = '' }: { report: ActionReport; markerText: string; runUrl?: string }) {
  const total = counts(report);
  const headings = {
    ok: '✅ OpenSmallWiki: no issues detected',
    empty: 'ℹ️ OpenSmallWiki: no pages to check',
    issues: `⚠️ OpenSmallWiki: ${report.issues.length} issue(s) found`,
    error: '❌ OpenSmallWiki: check failed',
  };
  const title = [markerText, `### ${headings[report.status]}`, ''];
  const checkFailed = report.status === 'error';
  const heading = [
    ...title,
    checkFailed
      ? 'The check could not complete. See the workflow log for details.'
      : `Checked **${report.pagesChecked} materialized page(s)**. Errors: **${total.error}**; warnings: **${total.warning}**.`,
  ];
  return join(
    [
      ...heading,
      ...(!checkFailed && report.issues.length > 0 ? findingTable({ heading, report }) : []),
      ...(runUrl.length > 0 ? ['', `[View workflow run](${runUrl})`] : []),
      '',
      '<sub>Checks materialized files only; this does not establish complete Wiki freshness or factual correctness.</sub>',
    ],
    '\n',
  );
}
