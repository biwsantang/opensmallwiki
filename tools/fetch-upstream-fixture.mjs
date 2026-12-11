// Regenerate only into a new file; never overwrite an existing fixture.
// Input: OpenWiki v0.9.0, commit b7027e3299c666e426cf218b3412a05767f702b6.
import { writeFile } from 'node:fs/promises';

const commit = 'b7027e3299c666e426cf218b3412a05767f702b6';
const base = `https://raw.githubusercontent.com/langchain-ai/openwiki/${commit}/`;
const read = async (path) => {
  const response = await fetch(base + path);
  if (!response.ok) {
    throw new Error(`Unable to fetch ${path}: ${response.status}`);
  }
  return response.text();
};
const [page, sidecarText] = await Promise.all([
  read('openwiki/quickstart.md'),
  read('openwiki/.claims/quickstart.json'),
]);
const sidecar = JSON.parse(sidecarText);
const paths = [
  ...new Set(
    sidecar.claims.flatMap((claim) =>
      claim.evidence.map((item) =>
        item.resource.split('#')[0].replace(/^repo:\/\//u, ''),
      ),
    ),
  ),
].sort((left, right) => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
});
const sources = Object.fromEntries(
  await Promise.all(paths.map(async (path) => [path, await read(path)])),
);
const output = {
  provenance: `OpenWiki v0.9.0, commit ${commit}, quickstart and complete referenced source files; MIT, see packages/core/src/vendor/openwiki/LICENSE`,
  page,
  sidecar,
  sources,
};
await writeFile(
  new URL('../tests/fixtures/openwiki-v0.9.0-quickstart.json', import.meta.url),
  `${JSON.stringify(output)}\n`,
  { flag: 'wx' },
);
