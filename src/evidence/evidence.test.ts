import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, PlatformError } from "effect"
import { checkEffect, showEffect, updateEffect } from "../claims/claims.js"
import { applyDecisionsEffect } from "../claims/decisions.js"
import {
  evidenceIssuesEffect,
  EvidenceRepository,
  resolveEvidenceEffect,
  safePathEffect,
} from "./evidence.js"

const fixture = Effect.acquireRelease(
  Effect.promise(() =>
    mkdtemp(
      join(process.env.OPENCODE_TEST_TMP || tmpdir(), "effect-evidence-"),
    ),
  ),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
)

it.effect("applies sparse decisions without mutating the existing claims", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() => writeFile(join(root, "file"), "data"))
      const layer = Layer.merge(
        NodeFileSystem.layer,
        Layer.succeed(
          EvidenceRepository,
          EvidenceRepository.of({
            parse: () => ({ path: "file" }),
            parseLineVersion: () => false,
            error: (message) => new Error(message),
            resolve: async (_root, resource) => ({ resource, version: hash }),
          }),
        ),
      )
      const old = [
        {
          id: "keep",
          statement: "unchanged",
          evidence: [{ resource: "repo://file", version: hash }],
        },
        {
          id: "revise",
          statement: "before",
          evidence: [{ resource: "repo://file", version: hash }],
        },
        {
          id: "remove",
          statement: "remove",
          evidence: [{ resource: "repo://file", version: hash }],
        },
      ]
      const result = yield* applyDecisionsEffect(root, old, {
        claims: [
          {
            id: "revise",
            statement: "after",
            evidence: [{ resource: "repo://file" }],
          },
          { statement: "new", evidence: [{ resource: "repo://file" }] },
        ],
        retractedClaimIds: ["remove"],
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(result.claims[0], old[0])
      assert.strictEqual(result.claims[1].statement, "after")
      assert.strictEqual(result.claims[2].id, result.summary.added[0])
      assert.deepStrictEqual(result.summary.revised, ["revise"])
      assert.deepStrictEqual(result.summary.retracted, ["remove"])
      assert.strictEqual(old[1].statement, "before")
      assert.strictEqual(old.length, 3)
      const error = yield* Effect.flip(
        applyDecisionsEffect(root, old, {
          confirmedClaimIds: ["keep"],
          retractedClaimIds: ["keep"],
        }).pipe(Effect.provide(layer)),
      )
      assert.strictEqual(
        (error as Error).message,
        "Duplicate decision or unknown Claim ID",
      )
      assert.strictEqual(old.length, 3)
    }),
  ),
)
const hash = `repo-file-v1:sha256:${"a".repeat(64)}`

it.effect("checks path components with the provided filesystem", () =>
  Effect.gen(function* () {
    const seen: string[] = []
    const fs = FileSystem.makeNoop({
      lstat: (path) => {
        seen.push(path)
        if (path.endsWith("/missing"))
          return Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "lstat",
              pathOrDescriptor: path,
            }),
          )
        return Effect.succeed({
          type: path.endsWith("/link") ? "SymbolicLink" : "Directory",
        } as FileSystem.File.Info)
      },
    })
    const adapter = EvidenceRepository.of({
      parse: () => ({ path: "file" }),
      parseLineVersion: () => false,
      error: (message) => new Error(message),
      resolve: async () => null,
    })
    const services = <A, E>(
      effect: Effect.Effect<A, E, EvidenceRepository | FileSystem.FileSystem>,
    ) =>
      effect.pipe(
        Effect.provideService(EvidenceRepository, adapter),
        Effect.provideService(FileSystem.FileSystem, fs),
      )
    assert.strictEqual(
      yield* services(
        safePathEffect("/repo", ["dir", "missing", "child"], true),
      ),
      "/repo/dir/missing/child",
    )
    assert.deepStrictEqual(seen, ["/repo/dir", "/repo/dir/missing"])
    const link = yield* Effect.flip(services(safePathEffect("/repo", ["link"])))
    assert.strictEqual((link as Error).message, "Symlink path is not supported")
  }),
)

it.effect("update validates before writes and returns saved summary", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() => mkdir(join(root, "openwiki")))
      yield* Effect.promise(() =>
        writeFile(join(root, "openwiki", "a.md"), "# A\n"),
      )
      yield* Effect.promise(() => writeFile(join(root, "file"), "source"))
      yield* Effect.promise(() =>
        writeFile(join(root, "package.json"), '{"version":"0.1.0"}'),
      )
      const layer = Layer.merge(
        NodeFileSystem.layer,
        Layer.succeed(
          EvidenceRepository,
          EvidenceRepository.of({
            parse: () => ({ path: "file" }),
            parseLineVersion: () => false,
            error: (message) => new Error(message),
            resolve: async (_root, resource) => ({ resource, version: hash }),
          }),
        ),
      )
      let projected = 0
      const adapter = {
        packageJsonUrl: pathToFileURL(join(root, "package.json")),
        projectMetadata: (current: Buffer) =>
          Effect.sync(() => {
            projected++
            return current
          }),
        uncertain: (error: unknown) => new Error(String(error)),
      }
      const invalid = yield* Effect.flip(
        updateEffect(root, "/openwiki/a.md", { bad: [] }, adapter).pipe(
          Effect.provide(layer),
        ),
      )
      assert.match((invalid as Error).message, /Expected claims/u)
      assert.strictEqual(projected, 0)
      const saved = yield* updateEffect(
        root,
        "/openwiki/a.md",
        {
          claims: [
            { statement: "Fact", evidence: [{ resource: "repo://file" }] },
          ],
        },
        adapter,
      ).pipe(Effect.provide(layer))
      assert.strictEqual(projected, 1)
      assert.deepStrictEqual(saved.summary.added, [
        saved.result.sidecar.claims[0].id,
      ])
      const stored = JSON.parse(
        yield* Effect.promise(() =>
          readFile(join(root, "openwiki", ".claims", "a.json"), "utf8"),
        ),
      )
      assert.deepStrictEqual(stored, saved.result.sidecar)
      assert.strictEqual(
        (yield* checkEffect(root, "/openwiki/a.md").pipe(Effect.provide(layer)))
          .status,
        "ok",
      )
    }),
  ),
)

it.effect("rejects invalid decision shapes before looking up the page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      const layer = Layer.merge(
        NodeFileSystem.layer,
        Layer.succeed(
          EvidenceRepository,
          EvidenceRepository.of({
            parse: () => ({ path: "file" }),
            parseLineVersion: () => false,
            error: (message) => new Error(message),
            resolve: async () => null,
          }),
        ),
      )
      const adapter = {
        packageJsonUrl: pathToFileURL(join(root, "missing-package.json")),
        projectMetadata: (current: Buffer) => Effect.succeed(current),
        uncertain: (error: unknown) => new Error(String(error)),
      }
      const invalid = yield* Effect.flip(
        updateEffect(
          root,
          "/openwiki/missing.md",
          { claims: "invalid" },
          adapter,
        ).pipe(Effect.provide(layer)),
      )
      assert.strictEqual(
        (invalid as Error).message,
        "Expected claims, confirmedClaimIds and retractedClaimIds arrays",
      )
    }),
  ),
)

it.effect("reads and checks pages and rejects malformed sidecars", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      const wiki = join(root, "openwiki")
      yield* Effect.promise(() =>
        mkdir(join(wiki, ".claims"), { recursive: true }),
      )
      yield* Effect.promise(() => writeFile(join(wiki, "a.md"), "# A\n"))
      const layer = Layer.merge(
        NodeFileSystem.layer,
        Layer.succeed(
          EvidenceRepository,
          EvidenceRepository.of({
            parse: () => ({ path: "file" }),
            parseLineVersion: () => false,
            error: (message) => new Error(message),
            resolve: async () => null,
          }),
        ),
      )
      const page = "/openwiki/a.md"
      assert.isNull(
        (yield* showEffect(root, page).pipe(Effect.provide(layer))).sidecar,
      )
      assert.deepStrictEqual(
        (yield* checkEffect(root, page).pipe(Effect.provide(layer))).issues,
        [{ code: "sidecar_missing" }],
      )
      const sidecar = join(wiki, ".claims", "a.json")
      yield* Effect.promise(() =>
        writeFile(sidecar, '{"schemaVersion":1,"schemaVersion":1}'),
      )
      const duplicate = yield* Effect.flip(
        showEffect(root, page).pipe(Effect.provide(layer)),
      )
      assert.match(
        (duplicate as Error).message,
        /Cannot read sidecar: Duplicate JSON property/u,
      )
      const pageVersion = `sha256:${createHash("sha256").update("# A\n").digest("hex")}`
      yield* Effect.promise(() =>
        writeFile(
          sidecar,
          JSON.stringify({ schemaVersion: 1, pageVersion, claims: [] }),
        ),
      )
      assert.strictEqual(
        (yield* checkEffect(root, page).pipe(Effect.provide(layer))).status,
        "ok",
      )
      yield* Effect.promise(() => writeFile(join(wiki, "a.md"), "changed"))
      assert.deepStrictEqual(
        (yield* checkEffect(root, page).pipe(Effect.provide(layer))).issues,
        [{ code: "page_changed" }],
      )
    }),
  ),
)

it.effect(
  "classifies unsupported, changed and unresolved evidence in order",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture
        yield* Effect.promise(() => writeFile(join(root, "file"), "data"))
        const layer = Layer.merge(
          NodeFileSystem.layer,
          Layer.succeed(
            EvidenceRepository,
            EvidenceRepository.of({
              parse: () => ({ path: "file" }),
              parseLineVersion: () => false,
              error: (message) => new Error(message),
              resolve: async (_root, resource) => {
                if (resource.endsWith("missing")) throw new Error("missing")
                return { resource, version: `${hash}changed` }
              },
            }),
          ),
        )
        const issues = yield* evidenceIssuesEffect(root, [
          {
            id: "one",
            evidence: [
              { resource: "repo://unsupported", version: "old" },
              { resource: "repo://changed", version: hash },
              { resource: "repo://missing", version: hash },
            ],
          },
        ]).pipe(Effect.provide(layer))
        assert.deepStrictEqual(issues, [
          {
            code: "evidence_version_unsupported",
            claimId: "one",
            resource: "repo://unsupported",
          },
          {
            code: "evidence_changed",
            claimId: "one",
            resource: "repo://changed",
          },
          {
            code: "evidence_unresolved",
            claimId: "one",
            resource: "repo://missing",
            message: "missing",
          },
        ])
      }),
    ),
)

it.effect("rejects unsafe paths and symlinks before invoking resolver", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* fixture
      yield* Effect.promise(() => writeFile(join(root, "file"), "data"))
      yield* Effect.promise(() =>
        symlink(join(root, "file"), join(root, "link")),
      )
      let calls = 0
      const layer = Layer.merge(
        NodeFileSystem.layer,
        Layer.succeed(
          EvidenceRepository,
          EvidenceRepository.of({
            parse: (resource) => ({ path: resource.slice("repo://".length) }),
            parseLineVersion: () => false,
            error: (message) => new Error(message),
            resolve: async () => {
              calls++
              return null
            },
          }),
        ),
      )
      const result = yield* Effect.flip(
        resolveEvidenceEffect(root, "repo://.git/config").pipe(
          Effect.provide(layer),
        ),
      )
      assert.strictEqual((result as Error).message, "Invalid evidence path")
      const link = yield* Effect.flip(
        safePathEffect(root, ["link"]).pipe(Effect.provide(layer)),
      )
      assert.strictEqual(
        (link as Error).message,
        "Symlink path is not supported",
      )
      assert.strictEqual(calls, 0)
    }),
  ),
)
