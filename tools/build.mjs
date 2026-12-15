import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { build } from 'esbuild';
import { syncGenerated } from './sync-generated.mjs';

const root = dirname(import.meta.dirname);
const options = {
  absWorkingDir: root,
  entryNames: '[name]',
  bundle: true,
  splitting: true,
  platform: 'node',
  format: 'esm',
  // YAML's Node entry is CommonJS and requires the built-in process module.
  banner: {
    js: 'import { createRequire as nodeCreateRequire } from "node:module"; const require = nodeCreateRequire(import.meta.url);',
  },
  target: 'node22.19',
  minify: true,
  metafile: true,
  write: false,
};
const distributionDirectory = join(root, 'dist');
const distribution = await build({
  ...options,
  entryPoints: {
    cli: 'apps/cli/src/index.ts',
    action: 'apps/action/src/index.ts',
  },
  outdir: distributionDirectory,
});

const outputs = distribution.metafile.outputs;
const actionOutput = Object.keys(outputs).find(
  (path) => outputs[path].entryPoint === 'apps/action/src/index.ts',
);
if (actionOutput === undefined) {
  throw new Error('The Action build did not produce an entry point');
}

const cliOnlyInput =
  /^(?:apps\/cli\/|packages\/core\/src\/wiki\/(?:page-metadata|application\/(?:ClaimDecisions|ClaimUpdateService|ports\/PageMetadataProjector)|domain\/(?:ports\/ClaimCommitter|model\/(?:PageMetadata|StarterWiki|WikiChange)))\.ts$)|(?:^|\/)node_modules\/(?:yaml\/|@effect\/platform-node(?:-shared)?\/.*ChildProcess)/u;
const actionOutputs = new Set([actionOutput]);
for (const path of actionOutputs) {
  const output = outputs[path];
  const unwanted = Object.keys(output.inputs).find((input) =>
    cliOnlyInput.test(input),
  );
  if (unwanted !== undefined) {
    throw new Error(`The Action bundle reaches CLI-only code: ${unwanted}`);
  }
  for (const imported of output.imports) {
    if (!imported.external) {
      actionOutputs.add(imported.path);
    }
  }
}

// Refuse a new bundled dependency until its license is reviewed and shipped.
const bundled = new Set();
for (const output of Object.values(distribution.metafile.outputs)) {
  for (const input of Object.keys(output.inputs)) {
    if (input.startsWith('vendor/openwiki/')) {
      throw new Error(
        `The distribution reaches vendored OpenWiki code: ${input}`,
      );
    }
    const parts = input.split('/');
    const modules = parts.lastIndexOf('node_modules');
    if (modules === -1) {
      continue;
    }
    const start = modules + 1;
    const end = start + (parts[start].startsWith('@') ? 2 : 1);
    bundled.add(parts.slice(0, end).join('/'));
  }
}
const licenses = new Map([
  ['effect', 'LICENSE.effect'],
  ['@effect/platform-node', 'LICENSE.effect'],
  ['@effect/platform-node-shared', 'LICENSE.effect'],
  ['yaml', 'LICENSE.yaml'],
]);
const githubLicenseFiles = new Map([
  ['@actions/github', 'LICENSE.md'],
  ['@actions/http-client', 'LICENSE'],
  ['@octokit/auth-token', 'LICENSE'],
  ['@octokit/core', 'LICENSE'],
  ['@octokit/endpoint', 'LICENSE'],
  ['@octokit/graphql', 'LICENSE'],
  ['@octokit/plugin-paginate-rest', 'LICENSE'],
  ['@octokit/plugin-rest-endpoint-methods', 'LICENSE'],
  ['@octokit/request', 'LICENSE'],
  ['@octokit/request-error', 'LICENSE'],
  ['before-after-hook', 'LICENSE'],
  ['content-type', 'LICENSE'],
  ['json-with-bigint', 'LICENSE'],
  ['tunnel', 'LICENSE'],
  ['undici', 'LICENSE'],
  ['universal-user-agent', 'LICENSE.md'],
]);
async function verifyLicense(directory) {
  const dependency = directory.split(/(?:^|\/)node_modules\//u).at(-1);
  const licenseName = licenses.get(dependency);
  const githubLicense = githubLicenseFiles.get(dependency);
  if (githubLicense !== undefined) {
    const text = await readFile(join(root, directory, githubLicense), 'utf8');
    return `# ${dependency}\n\n${text.trimEnd()}\n`;
  }
  if (licenseName === undefined) {
    throw new Error(
      `Review and include the license for bundled dependency: ${dependency}`,
    );
  }
  const [license, dependencyLicense] = await Promise.all([
    readFile(join(distributionDirectory, licenseName)),
    readFile(join(root, directory, 'LICENSE')),
  ]);
  if (!license.equals(dependencyLicense)) {
    throw new Error(
      `Bundled license differs from ${licenseName}: ${dependency}`,
    );
  }
}

// Reads can run concurrently; report failures in bundle order before writing.
const licenseChecks = await Promise.allSettled([...bundled].map(verifyLicense));
const githubNotices = new Set();
for (const check of licenseChecks) {
  if (check.status === 'rejected') {
    throw check.reason;
  }
  if (check.value !== undefined) {
    githubNotices.add(check.value);
  }
}
const githubNotice = [...githubNotices]
  .sort((left, right) => {
    if (left === right) {
      return 0;
    }
    return left < right ? -1 : 1;
  })
  .join('\n');
if (
  githubNotice !==
  (await readFile(join(distributionDirectory, 'LICENSE.github'), 'utf8'))
) {
  throw new Error(
    'Bundled GitHub SDK licenses differ from dist/LICENSE.github',
  );
}

await syncGenerated(
  distributionDirectory,
  new Map(
    distribution.outputFiles.map((file) => [
      basename(file.path),
      file.contents,
    ]),
  ),
);
process.stdout.write(
  `Generated ${distribution.outputFiles.length} distribution JavaScript files\n`,
);
