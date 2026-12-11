import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';

export async function snapshot(root, relative = '') {
  const path = join(root, relative);
  const info = await lstat(path);
  const mode = info.mode & 0o7777;
  if (info.isSymbolicLink()) {
    return [[relative, 'link', mode, await readlink(path)]];
  }
  if (info.isFile()) {
    const contents = await readFile(path);
    const hash = createHash('sha256').update(contents).digest('hex');
    return [[relative, 'file', mode, hash]];
  }
  assert.ok(info.isDirectory(), `Unexpected fixture entry: ${relative}`);
  const names = (await readdir(path)).sort();
  const children = await Promise.all(
    names.map((name) => snapshot(root, join(relative, name))),
  );
  return [[relative, 'directory', mode], ...children.flat()];
}
