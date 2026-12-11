#!/usr/bin/env node
import { Effect } from "effect"
import { readFile } from "node:fs/promises"
import { createClaimsOperations } from "../claims/operations.js"
import { parsePackageVersion } from "../shared/json.js"
import {
  changes,
  checkWikiProgram,
  initWikiProgram,
  listWikiProgram,
} from "../wiki/operations.js"
import { cliEffect } from "./cli.js"

const packageJsonUrl = new URL("../package.json", import.meta.url)
const { show, check, update } = createClaimsOperations(packageJsonUrl)
const version = parsePackageVersion(await readFile(packageJsonUrl, "utf8"))

process.exitCode = await Effect.runPromise(
  cliEffect(
    process.argv.slice(2),
    version,
    {
      cwd: process.cwd(),
      stdin: process.stdin,
      init: initWikiProgram,
      changes,
      list: listWikiProgram,
      show,
      check,
      checkAll: checkWikiProgram,
      update,
    },
    {
      stdout: (value) => console.log(value),
      stderr: (value) => process.stderr.write(`${value}\n`),
    },
  ),
)
