import { appendFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { checkWiki } from "../src/check-wiki.js"

const inside = (parent, path) => {
  const rel = relative(parent, path)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}
let output
try {
  const workspace = await realpath(process.env.GITHUB_WORKSPACE)
  if (process.env.GITHUB_OUTPUT) {
    if (!isAbsolute(process.env.GITHUB_OUTPUT)) throw new Error("output must be an absolute path outside the workspace")
    const candidate = await realpath(process.env.GITHUB_OUTPUT)
    if (inside(workspace, candidate)) throw new Error("output must be outside the workspace")
    const outputInfo = await stat(candidate)
    if (!outputInfo.isFile()) throw new Error("output must be a regular file")
    if (outputInfo.nlink !== 1) throw new Error("output must not have hard links")
    output = candidate
  }
  const selected = await realpath(resolve(workspace, process.env.INPUT_ROOT || "."))
  if (!inside(workspace, selected))
    throw new Error("root must be inside the GitHub workspace")
  const result = await checkWiki(selected)
  console.log(JSON.stringify(result))
  if (output) await appendFile(output, `status=${result.status}\n`)
  if (result.status === "issues") process.exitCode = 1
} catch (error) {
  console.error(`Wiki check error: ${error.message}`)
  if (output) {
    try { await appendFile(output, "status=error\n") } catch (outputError) {
      console.error(`Cannot write Action output: ${outputError.message}`)
    }
  }
  process.exitCode = 1
}
