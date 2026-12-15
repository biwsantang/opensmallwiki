import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = dirname(import.meta.dirname);
const { version } = JSON.parse(
  await readFile(join(root, 'package.json'), 'utf8'),
);
const workspace = join(root, 'packages/npm-cli');
const manifest = JSON.parse(
  await readFile(join(workspace, 'package.json'), 'utf8'),
);
if (manifest.version !== version) {
  throw new Error(
    'The checkout and npm CLI versions differ. Run npm run version:packages.',
  );
}

// npm packages a single directory; stage the shared bundle beside its CLI manifest.
const staging = await mkdtemp(join(tmpdir(), 'opensmallwiki-pack-'));
try {
  for (const path of [
    'README.md',
    'LICENSE',
    'action.yml',
    'dist',
    'docs',
    'apps/action/src',
    'apps/cli/src',
    'packages/core/src',
    'packages/shared-utils/src',
  ]) {
    const destination = join(staging, path);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(root, path), destination, { recursive: true });
  }
  await cp(join(workspace, 'package.json'), join(staging, 'package.json'));
  await cp(join(workspace, 'CHANGELOG.md'), join(staging, 'CHANGELOG.md'));
  const packed = spawnSync(
    'npm',
    [
      'pack',
      staging,
      '--offline',
      '--ignore-scripts',
      ...process.argv.slice(2),
    ],
    { stdio: 'inherit' },
  );
  if (packed.error) {
    throw packed.error;
  }
  process.exitCode = packed.status ?? 1;
} finally {
  await rm(staging, { recursive: true, force: true });
}
