import { runChanges } from "./generated/changes.js"
import { OpenWikiIgnore } from "./vendor/openwiki/ignore.js"

export const changes = (root, baseline) =>
  runChanges(root, baseline, (path) => OpenWikiIgnore.load(path))
