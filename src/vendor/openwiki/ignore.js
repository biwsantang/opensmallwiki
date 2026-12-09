// Adapted from OpenWiki v0.9.0 src/agent/openwiki-ignore.ts, MIT.
import { readFile } from "node:fs/promises"
import path from "node:path"

class Rule {
  static compile(pattern) {
    let value = pattern.replace(/\\/gu, "/")
    const negated = value.startsWith("!")
    if (negated) value = value.slice(1)
    value = value.replace(/^\.\/+/u, "").replace(/\/+/gu, "/")
    const anchored = value.startsWith("/"), directoryOnly = value.endsWith("/")
    value = value.replace(/^\/+/u, "").replace(/\/+$/u, "")
    if (!value) return undefined
    let source = ""
    for (let i = 0; i < value.length; i++) {
      const char = value[i]
      if (char === "*" && value[i + 1] === "*") {
        if (value[i + 2] === "/") { source += "(?:.*/)?"; i += 2 }
        else { source += ".*"; i++ }
      } else if (char === "*") source += "[^/]*"
      else if (char === "?") source += "[^/]"
      else source += char.replace(/[|\\{}()[\]^$+*?.]/gu, "\\$&")
    }
    const matcher = new RegExp(anchored || value.includes("/") ? `^${source}(?:/.*)?$` : `(^|/)${source}(/.*)?$`, "iu")
    return { negated, matches: (file, isDirectory) => matcher.test(file) && (!directoryOnly || isDirectory || file.includes("/")) }
  }
}

export class OpenWikiIgnore {
  constructor(patterns) {
    this.patterns = patterns
    this.rules = patterns.map(Rule.compile).filter(Boolean)
  }
  static parse(contents) {
    return new OpenWikiIgnore(contents.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith("#")))
  }
  static async load(root) {
    try { return OpenWikiIgnore.parse(await readFile(path.join(root, ".openwikiignore"), "utf8")) }
    catch (error) {
      if (error.code === "ENOENT") return OpenWikiIgnore.parse("")
      throw error
    }
  }
  get isActive() { return this.rules.length > 0 }
  ignores(filePath, isDirectory = false) {
    const slashed = filePath.replace(/\\/gu, "/")
    const normalized = path.posix.normalize(`/${slashed.replace(/^\/+/u, "")}`).replace(/^\/+/u, "").replace(/\/+$/u, "")
    if (!normalized) return false
    let ignored = false
    for (const rule of this.rules) if (rule.matches(normalized, isDirectory)) ignored = !rule.negated
    return ignored
  }
}
