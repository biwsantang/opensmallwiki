import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { build } from "esbuild"
import { syncGenerated } from "./sync-generated.mjs"

const root = dirname(import.meta.dirname)
const options = {
  absWorkingDir: root,
  entryNames: "[name]",
  bundle: true,
  splitting: true,
  external: ["yaml"],
  platform: "node",
  format: "esm",
  target: "node22.19",
  minify: true,
  metafile: true,
  write: false,
}
const distributionDirectory = join(root, "dist")
const distribution = await build({
  ...options,
  entryPoints: { cli: "src/cli/main.ts", action: "src/action/main.ts" },
  outdir: distributionDirectory,
})

// The bundled Effect packages share this MIT license. Refuse a new bundled
// dependency until its license is reviewed and included in the package.
const bundled = new Set()
for (const output of Object.values(distribution.metafile.outputs)) {
  for (const input of Object.keys(output.inputs)) {
    const parts = input.split("/")
    if (parts[0] !== "node_modules") {
      continue
    }
    bundled.add(parts[1].startsWith("@") ? `${parts[1]}/${parts[2]}` : parts[1])
  }
}
const permitted = new Set([
  "effect",
  "@effect/platform-node",
  "@effect/platform-node-shared",
])
const license = await readFile(join(distributionDirectory, "LICENSE.effect"))
async function verifyLicense(dependency) {
  if (!permitted.has(dependency)) {
    throw new Error(
      `Review and include the license for bundled dependency: ${dependency}`,
    )
  }
  const dependencyLicense = await readFile(
    join(root, "node_modules", dependency, "LICENSE"),
  )
  if (!license.equals(dependencyLicense)) {
    throw new Error(
      `Bundled license differs from LICENSE.effect: ${dependency}`,
    )
  }
}

// Reads can run concurrently; report failures in bundle order before writing.
const licenseChecks = await Promise.allSettled([...bundled].map(verifyLicense))
for (const check of licenseChecks) {
  if (check.status === "rejected") {
    throw check.reason
  }
}

await syncGenerated(
  distributionDirectory,
  new Map(
    distribution.outputFiles.map((file) => [
      basename(file.path),
      file.contents,
    ]),
  ),
)
process.stdout.write(
  `Generated ${distribution.outputFiles.length} distribution JavaScript files\n`,
)
