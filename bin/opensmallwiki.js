#!/usr/bin/env node
import { readFile } from "node:fs/promises"
import { check, show, update } from "../src/claims.js"
import { checkWiki, listWiki } from "../src/check-wiki.js"
import { init } from "../src/init.js"
import { parseJson } from "../src/json.js"
import { changes } from "../src/changes.js"

const usage = `Usage: opensmallwiki <command> [options]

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
const version = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version
const argv = process.argv.slice(2)
const jsonMode = argv.includes("--json")

function format(command, result, summary) {
  if (command === "init")
    return [
      ...result.created.map((p) => `Created ${p}`),
      ...result.updated.map((p) => `Updated ${p}`),
      ...result.preserved.map((p) => `Preserved ${p}`),
    ].join("\n")
  if (command === "changes")
    return [
      `Baseline: ${result.baseline}`,
      `Shallow repository: ${result.shallow ? "yes" : "no"}`,
      ...result.changes.map(
        (item) =>
          `${item.scope} ${item.status} ${item.from ? `${item.from} -> ` : ""}${item.path ?? "(ignored destination)"}`,
      ),
    ].join("\n")
  if (command === "list")
    return [
      `Materialized pages: ${result.pages.length}`,
      ...result.pages.map(
        (p) =>
          `${p.page}  ${p.sidecar}  ${p.claims === null ? "—" : `${p.claims} claims`}`,
      ),
      ...result.issues.map((i) =>
        `Issue: ${i.code} ${i.page ?? i.path ?? ""} ${i.message ?? ""}`.trim(),
      ),
    ].join("\n")
  if (command === "show")
    return result.sidecar
      ? [
          `Page: ${result.page}`,
          `Page version: ${result.sidecar.pageVersion}`,
          `Claims: ${result.sidecar.claims.length}`,
          ...result.sidecar.claims.flatMap((c) => [
            `- ${c.id}: ${c.statement}`,
            ...c.evidence.map((e) => `  ${e.resource} (${e.version})`),
          ]),
        ].join("\n")
      : `Page: ${result.page}\nNo Claims sidecar.`
  if (command === "update")
    return [
      `Updated ${result.page}`,
      ...Object.entries(summary).map(
        ([key, ids]) =>
          `${key}: ${ids.length}${ids.length ? ` (${ids.join(", ")})` : ""}`,
      ),
    ].join("\n")
  return [
    `${result.page ? `Page: ${result.page}` : `Materialized pages checked: ${result.pagesChecked}`}`,
    `Status: ${result.status}`,
    ...result.issues.map(
      (i) =>
        `- ${i.code}${i.page ? ` ${i.page}` : ""}${i.claimId ? ` claim=${i.claimId}` : ""}${i.resource ? ` ${i.resource}` : ""}${i.message ? `: ${i.message}` : ""}${i.path ? ` ${i.path}` : ""}`,
    ),
  ].join("\n")
}

async function main() {
  if (argv.length === 1 && argv[0] === "--version") {
    console.log(version)
    return
  }
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "--help")) {
    console.log(usage)
    return
  }
  const [command, ...args] = argv
  if (!["init", "list", "show", "update", "check", "changes"].includes(command))
    throw new Error("Unknown command. Use --help.")
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage)
    return
  }
  const opts = {},
    positional = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (["--json", "--all"].includes(arg)) {
      if (opts[arg]) throw new Error(`Duplicate option ${arg}`)
      opts[arg] = true
    } else if (["--root", "--page", "--since"].includes(arg)) {
      if (opts[arg] || !args[i + 1] || args[i + 1].startsWith("--"))
        throw new Error(`Expected a value for ${arg}`)
      opts[arg] = args[++i]
    } else if (!arg.startsWith("-")) positional.push(arg)
    else throw new Error(`Unknown option ${arg}`)
  }
  if (command === "init") {
    if (
      positional.length > 1 ||
      opts["--root"] ||
      opts["--page"] ||
      opts["--all"] ||
      opts["--since"]
    )
      throw new Error("Usage: init [path] [--json]")
  } else {
    if (
      positional.length ||
      (opts["--all"] && command !== "check") ||
      (opts["--page"] && !["show", "update", "check"].includes(command)) ||
      (opts["--since"] && command !== "changes")
    )
      throw new Error("Invalid options")
    if (["show", "update"].includes(command) && !opts["--page"])
      throw new Error("Missing --page")
    if (
      command === "check" &&
      Boolean(opts["--page"]) === Boolean(opts["--all"])
    )
      throw new Error("Specify exactly one of --page or --all")
    if (command === "changes" && !opts["--since"])
      throw new Error("Missing --since")
  }
  const root = opts["--root"] ?? process.cwd(),
    page = opts["--page"]
  let result, summary
  if (command === "init") result = await init(positional[0] ?? ".")
  else if (command === "changes") result = await changes(root, opts["--since"])
  else if (command === "list") result = await listWiki(root)
  else if (command === "update") {
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > 1024 * 1024) throw new Error("Input exceeds 1 MiB")
      chunks.push(chunk)
    }
    const input = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(Buffer.concat(chunks))
    result = await update(root, page, parseJson(input), (value) => {
      summary = value
    })
  } else if (command === "show") result = await show(root, page)
  else result = await (opts["--all"] ? checkWiki(root) : check(root, page))
  console.log(
    jsonMode ? JSON.stringify(result) : format(command, result, summary),
  )
  if (
    result.status === "issues" ||
    (command === "list" && result.issues.length)
  )
    process.exitCode = 2
}

main().catch((error) => {
  process.stderr.write(
    jsonMode
      ? `${JSON.stringify({ error: error.message, code: error.code ?? "error" })}\n`
      : `Error: ${error.message}\n`,
  )
  process.exitCode = error.code === "uncertain" ? 3 : 1
})
