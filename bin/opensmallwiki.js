#!/usr/bin/env node
import { readFile } from "node:fs/promises"
import { check, show, update } from "../src/claims.js"
import { checkWiki, listWiki } from "../src/check-wiki.js"
import { init } from "../src/init.js"
import { changes } from "../src/changes.js"
import { runCli } from "../src/generated/cli.js"

const version = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version
process.exitCode = await runCli(
  process.argv.slice(2),
  version,
  {
    cwd: process.cwd(),
    stdin: process.stdin,
    init,
    changes,
    list: listWiki,
    show,
    check,
    checkAll: checkWiki,
    update,
  },
  {
    stdout: (value) => console.log(value),
    stderr: (value) => process.stderr.write(`${value}\n`),
  },
)
