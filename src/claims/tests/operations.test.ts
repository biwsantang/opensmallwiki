import { layer as nodePath } from "@effect/platform-node/NodePath"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, PlatformError } from "effect"
import { TestClock } from "effect/testing"
import { pathToFileURL } from "node:url"
import { scopedTestDirectory } from "../../../tests/support/effect-test-directory.js"
import { nodeFiles } from "../../effect/node-files.js"
import { EvidenceRepository } from "../../evidence/evidence.js"
import { isRecord } from "../../shared/validation.js"
import { WikiPages } from "../../wiki/wiki.js"
import { checkEffect, evidenceAdapter, showEffect } from "../claims.js"
import { claimsPageReader, createClaimsOperations } from "../operations.js"
import { SaveFiles } from "../save.js"

it("retains the existing Effect service identifiers", () => {
  assert.equal(SaveFiles.key, "opensmallwiki/SaveFiles")
  assert.equal(EvidenceRepository.key, "opensmallwiki/EvidenceRepository")
  assert.equal(WikiPages.key, "opensmallwiki/WikiPages")
})

it.effect("keeps platform errors typed until the Claims reader boundary", () =>
  Effect.provide(
    Effect.gen(function* () {
      const cause = new Error("host realpath failure")

      const platform = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "realPath",
        pathOrDescriptor: "/root",
        cause,
      })

      const fs = FileSystem.makeNoop({
        realPath: () => Effect.fail(platform),
      })

      const target = { root: "/root", page: "/openwiki/a.md" }
      const cases = [
        [
          showEffect(target).pipe(
            Effect.provideService(EvidenceRepository, evidenceAdapter),
            Effect.asVoid,
          ),
          claimsPageReader.show(target.root, target.page).pipe(Effect.asVoid),
        ],
        [
          checkEffect(target).pipe(
            Effect.provideService(EvidenceRepository, evidenceAdapter),
            Effect.asVoid,
          ),
          claimsPageReader.check(target.root, target.page).pipe(Effect.asVoid),
        ],
      ] as const

      for (const [typedEffect, readerEffect] of cases) {
        const internal = yield* Effect.flip(
          typedEffect.pipe(Effect.provideService(FileSystem.FileSystem, fs)),
        )

        const external = yield* Effect.flip(
          readerEffect.pipe(Effect.provideService(FileSystem.FileSystem, fs)),
        )

        assert.strictEqual(internal, platform)
        assert.strictEqual(external, cause)
      }
    }),
    nodePath,
  ),
)

it.effect("preserves package loading failures before writing the Wiki", () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory({
        prefix: "package-error-",
      })
      const wiki = join(root, "openwiki")
      const page = join(wiki, "a.md")
      const manifest = join(root, "package.json")
      yield* fs.makeDirectory(wiki)
      yield* fs.writeFileString(page, "# Original\n")
      yield* fs.writeFileString(manifest, "{")

      const invalidUrl = yield* Effect.flip(
        createClaimsOperations(
          new URL("https://example.com/package.json"),
        ).update(root, "/openwiki/a.md", {}),
      )
      assert.ok(invalidUrl instanceof TypeError)
      assert.strictEqual(
        isRecord(invalidUrl) && invalidUrl.code,
        "ERR_INVALID_URL_SCHEME",
      )
      const operations = createClaimsOperations(pathToFileURL(manifest))
      const invalidJson = yield* Effect.flip(
        operations.update(root, "/openwiki/a.md", {}),
      )
      assert.ok(invalidJson instanceof SyntaxError)
      yield* fs.writeFileString(manifest, "null")
      const nullJson = yield* Effect.flip(
        operations.update(root, "/openwiki/a.md", {}),
      )
      assert.ok(nullJson instanceof TypeError)
      assert.match(nullJson.message, /Cannot read properties of null/u)
      const pageContent = yield* fs.readFileString(page)
      assert.strictEqual(pageContent, "# Original\n")
      const wikiFiles = yield* fs.readDirectory(wiki)
      assert.deepStrictEqual(wikiFiles, ["a.md"])
    }),
    nodeFiles,
  ),
)

it.effect.each([
  { json: '{"version":"1.2.3"}', expected: "1.2.3" },
  { json: '{"version":7}', expected: "7" },
  { json: '{"version":null}', expected: "null" },
  { json: '{"version":["a","b"]}', expected: "a,b" },
  { json: '{"version":{"a":1}}', expected: "[object Object]" },
  { json: "{}", expected: "undefined" },
  { json: '"primitive"', expected: "undefined" },
  { json: "42", expected: "undefined" },
])("preserves package version coercion for $json", ({ json, expected }) =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory({
        prefix: "package-values-",
      })
      const wiki = join(root, "openwiki")
      const manifest = join(root, "package.json")
      yield* fs.makeDirectory(wiki)
      yield* fs.writeFileString(join(root, "source.txt"), "source")
      yield* fs.writeFileString(manifest, json)
      yield* fs.writeFileString(join(wiki, "a.md"), "# Original\n")
      yield* TestClock.setTime(1_767_225_600_123)
      const result = yield* createClaimsOperations(
        pathToFileURL(manifest),
      ).update(root, "/openwiki/a.md", {
        claims: [
          {
            statement: "Claim",
            evidence: [{ resource: "repo://source.txt" }],
          },
        ],
      })
      assert.deepStrictEqual(result.result.sidecar.verification, {
        by: `opensmallwiki/${expected}`,
        at: "2026-01-01T00:00:00.123Z",
      })
    }),
    nodeFiles,
  ),
)
