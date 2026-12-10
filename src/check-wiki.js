import { check, show } from "./claims.js"
import { runCheckWiki, runListWiki } from "./generated/wiki.js"

const reader = { check, show }
export const listWiki = (root) => runListWiki(root, reader)
export const checkWiki = (root) => runCheckWiki(root, reader)
