import { checkWiki } from "../src/check-wiki.js"
import { runAction } from "../src/generated/action.js"

process.exitCode = await runAction(process.env, {
  checkWiki,
  log: console.log,
  error: console.error,
})
