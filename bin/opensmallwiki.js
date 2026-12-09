#!/usr/bin/env node
import { check, show, update } from "../src/claims.js"
import { parseJson } from "../src/json.js"

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (!["show", "update", "check"].includes(command)) throw new Error("Use show, update or check")
  const options = {}
  for (let i = 0; i < args.length; i += 2) {
    if (!["--root", "--page"].includes(args[i]) || !args[i + 1] || options[args[i]])
      throw new Error("Expected --root DIR --page /openwiki/PAGE.md")
    options[args[i]] = args[i + 1]
  }
  if (!options["--page"]) throw new Error("Missing --page")
  const root = options["--root"] ?? process.cwd(), page = options["--page"]
  let result
  if (command === "update") {
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > 1024 * 1024) throw new Error("Input exceeds 1 MiB")
      chunks.push(chunk)
    }
    const input = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
    result = await update(root, page, parseJson(input))
  } else result = await (command === "show" ? show(root, page) : check(root, page))
  process.stdout.write(`${JSON.stringify(result)}\n`)
  if (result.status === "issues") process.exitCode = 2
}

main().catch(error => {
  process.stderr.write(`${JSON.stringify({ error: error.message, code: error.code ?? "error" })}\n`)
  process.exitCode = error.code === "uncertain" ? 3 : 1
})
