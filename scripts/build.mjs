import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { syncGenerated } from "./generated.mjs"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outputDirectory = join(root, "src/generated")
const entries = [
  "changes",
  "wiki",
  "cli",
  "metadata",
  "json",
  "init",
  "evidence",
  "report",
  "action",
]
const result = await build({
  absWorkingDir: root,
  entryPoints: entries.map((name) => `src/effect/${name}.ts`),
  outdir: outputDirectory,
  bundle: true,
  splitting: true,
  external: ["yaml"],
  platform: "node",
  format: "esm",
  target: "node22.19",
  minify: true,
  metafile: true,
  write: false,
})

// The bundled Effect packages share this MIT license. Refuse a new bundled
// dependency until its license is reviewed and included in the package.
const bundled = new Set()
for (const output of Object.values(result.metafile.outputs)) {
  for (const input of Object.keys(output.inputs)) {
    const parts = input.split("/")
    if (parts[0] !== "node_modules") continue
    bundled.add(parts[1].startsWith("@") ? `${parts[1]}/${parts[2]}` : parts[1])
  }
}
const permitted = new Set([
  "effect",
  "@effect/platform-node",
  "@effect/platform-node-shared",
])
const license = await readFile(join(outputDirectory, "LICENSE.effect"))
for (const dependency of bundled) {
  if (!permitted.has(dependency))
    throw new Error(
      `Review and include the license for bundled dependency: ${dependency}`,
    )
  const dependencyLicense = await readFile(
    join(root, "node_modules", dependency, "LICENSE"),
  )
  if (!license.equals(dependencyLicense))
    throw new Error(
      `Bundled license differs from LICENSE.effect: ${dependency}`,
    )
}
await syncGenerated(
  outputDirectory,
  new Map(
    result.outputFiles.map((file) => [basename(file.path), file.contents]),
  ),
)
console.log(`Generated ${result.outputFiles.length} JavaScript files`)
