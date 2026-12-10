import { checkWikiProgram } from "../wiki/operations.js"
import { runAction } from "./action.js"

process.exitCode = await runAction(process.env, {
  checkWiki: checkWikiProgram,
  log: console.log,
  error: console.error,
})
