import { createHash } from 'node:crypto';
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const validName = (name) => /^[a-zA-Z0-9_-]+\.js$/u.test(name);

async function infoOrMissing(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function checkManagedFile(directory, name, hash) {
  const path = join(directory, name);
  const info = await infoOrMissing(path);
  if (!info) {
    return undefined;
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
    throw new Error(`Generated file is not a regular file: ${name}`);
  }
  const contents = await readFile(path);
  if (digest(contents) !== hash) {
    throw new Error(
      `Generated file was modified; preserve it before rebuilding: ${name}`,
    );
  }
  return { name, contents };
}

async function checkUnmanagedFile(directory, name) {
  if (await infoOrMissing(join(directory, name))) {
    throw new Error(`Unmanaged file would be overwritten: ${name}`);
  }
}

// Never overwrite or remove a file unless the previous manifest identifies its
// exact contents. This is a build convenience, not a filesystem security boundary.
export async function syncGenerated(directory, outputs) {
  const dirInfo = await lstat(directory);
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) {
    throw new Error('Generated output must be a real directory');
  }
  const manifestPath = join(directory, 'manifest.json');
  const manifestInfo = await infoOrMissing(manifestPath);
  if (manifestInfo && (!manifestInfo.isFile() || manifestInfo.nlink !== 1)) {
    throw new Error('Generated manifest must be a regular file');
  }
  const previous = manifestInfo
    ? JSON.parse(await readFile(manifestPath, 'utf8'))
    : { schemaVersion: 1, files: {} };
  if (
    previous.schemaVersion !== 1 ||
    !previous.files ||
    typeof previous.files !== 'object' ||
    Array.isArray(previous.files) ||
    Object.entries(previous.files).some(
      ([name, hash]) =>
        !validName(name) ||
        typeof hash !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(hash),
    )
  ) {
    throw new Error('Invalid generated manifest');
  }

  const next = new Map(
    [...outputs].sort(([left], [right]) => {
      if (left === right) {
        return 0;
      }
      return left < right ? -1 : 1;
    }),
  );
  if ([...next.keys()].some((name) => !validName(name))) {
    throw new Error('Invalid generated output name');
  }
  // Report failures in the original manifest and output order, regardless of
  // which filesystem check settles first. Finish preflight before any writes.
  const checks = await Promise.allSettled([
    ...Object.entries(previous.files).map(([name, hash]) =>
      checkManagedFile(directory, name, hash),
    ),
    ...Array.from(next.keys())
      .filter((name) => !(name in previous.files))
      .map((name) => checkUnmanagedFile(directory, name)),
  ]);
  const existing = new Map();
  for (const check of checks) {
    if (check.status === 'rejected') {
      throw check.reason;
    }
    if (check.value !== undefined) {
      existing.set(check.value.name, check.value.contents);
    }
  }

  // Stop at the first failed mutation, and finish writes before removing files.
  await [...next].reduce(
    (pending, [name, contents]) =>
      pending.then(() => {
        const current = existing.get(name);
        if (current !== undefined && Buffer.from(contents).equals(current)) {
          return;
        }
        return writeFile(join(directory, name), contents, {
          flag: current === undefined ? 'wx' : 'w',
        });
      }),
    Promise.resolve(),
  );
  await [...existing.keys()]
    .filter((name) => !next.has(name))
    .reduce(
      (pending, name) => pending.then(() => unlink(join(directory, name))),
      Promise.resolve(),
    );
  const manifest = `${JSON.stringify(
    {
      schemaVersion: 1,
      files: Object.fromEntries(
        [...next].map(([name, contents]) => [name, digest(contents)]),
      ),
    },
    null,
    2,
  )}\n`;
  if (!manifestInfo || (await readFile(manifestPath, 'utf8')) !== manifest) {
    await writeFile(manifestPath, manifest, {
      flag: manifestInfo ? 'w' : 'wx',
    });
  }
}
