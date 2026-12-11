import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function testDirectoryParent(): string | undefined {
  const override = process.env.OPENCODE_TEST_TMP ?? ""
  return override.length === 0 ? undefined : override
}

export function makeTestDirectory(prefix: string): Promise<string> {
  return mkdtemp(join(testDirectoryParent() ?? tmpdir(), prefix))
}
