import { Effect } from "effect"
import { originalPlatformError } from "../shared/platform-error.js"
import { wikiServices } from "../wiki/operations.js"
import { checkWikiEffect } from "../wiki/wiki.js"
import { actionEffect } from "./action.js"

const program = actionEffect(process.env, {
  checkWiki: (root) =>
    checkWikiEffect(root).pipe(Effect.mapError(originalPlatformError)),
  log: (value) => process.stdout.write(`${value}\n`),
  error: (value) => process.stderr.write(`${value}\n`),
})

process.exitCode = await Effect.runPromise(
  Effect.provide(program, wikiServices),
)
