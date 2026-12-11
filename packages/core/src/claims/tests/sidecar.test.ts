import { assert, it } from "@effect/vitest"
import {
  Effect,
  String as EffectString,
  FileSystem,
  Layer,
  Match,
  PlatformError,
  Result,
} from "effect"
import { vi } from "vitest"
import { fileInfo } from "../../../../../tests/support/file-info.js"
import { EvidenceRepository } from "../../evidence/evidence.js"
import { ClaimsError } from "../error.js"
import {
  pagePartsEffect,
  readSidecarEffect,
  SidecarValidationError,
  validateSidecar,
} from "../sidecar.js"

const valid = () => ({
  schemaVersion: 1,
  pageVersion: `sha256:${EffectString.repeat("a", 64)}`,
  claims: [
    {
      id: "one",
      statement: "A claim",
      evidence: [{ resource: "other://old", version: "old-version" }],
    },
  ],
})

const invalidUtf8Message = (bytes: Uint8Array) => {
  const decoded = Result.try(() =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  )
  assert.ok(Result.isFailure(decoded), "Expected invalid UTF-8 to fail")
  assert.ok(decoded.failure instanceof Error)
  return decoded.failure.message
}

const sidecarFailure = ({
  tag,
  method,
  path,
  cause,
}: {
  tag: "NotFound" | "PermissionDenied"
  method: "lstat" | "readFile"
  path: string
  cause?: Error
}) => {
  const error = PlatformError.systemError({
    _tag: tag,
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
    cause,
  })
  return Effect.fail(error)
}

it.effect(
  "validates page paths without throwing and preserves error categories",
  () => {
    const adapter = EvidenceRepository.of({
      parse: () => ({ path: "file" }),
      parseLineVersion: () => false,
      error: (message) => ClaimsError.make({ message, code: "invalid" }),
      resolve: () => Promise.resolve(null),
    })
    const checks = Effect.gen(function* () {
      yield* Effect.forEach(
        [
          ["other.md", "Page must be an /openwiki/... .md path"],
          ["/openwiki/../bad.md", "Invalid path"],
          ["/openwiki/guide//bad.md", "Invalid path"],
          [String.raw`/openwiki/guide\bad.md`, "Invalid path"],
          ["/openwiki/ guide/start.md", "Invalid path"],
          ["/openwiki/guide/\u0000start.md", "Invalid path"],
          ["/openwiki/../INDEX.md", "Invalid path"],
          ["/openwiki/guide/INDEX.md", "Structural pages do not own Claims"],
        ] as const,
        ([page, message]) =>
          pagePartsEffect({ page }).pipe(
            Effect.flip,
            Effect.map((error) => assert.strictEqual(error.message, message)),
          ),
        { concurrency: 1, discard: true },
      )
      const value = yield* pagePartsEffect({
        page: "/openwiki/guide/start here.md",
      })
      assert.deepStrictEqual(value, ["guide", "start here.md"])
    })
    return Effect.provideService(checks, EvidenceRepository, adapter)
  },
)

it.effect(
  "handles missing and unreadable sidecars through the injected filesystem",
  () => {
    // oxlint-disable-next-line arch/code-constructor -- Preserve the native read failure and its OS code.
    const cause = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    })
    const bytes = new Uint8Array([0xff])
    const encoder = new TextEncoder()
    const contents = new Map([
      ["/invalid", bytes],
      [
        "/duplicate-keys",
        encoder.encode(String.raw`{"claims":[],"\u0063laims":[]}`),
      ],
      ["/invalid-sidecar", encoder.encode("{}")],
    ])
    const decoderMessage = invalidUtf8Message(bytes)
    const messages: Array<string> = []
    const expected = SidecarValidationError.make({ message: "adapter failure" })
    const directoryInfo = fileInfo("Directory")
    const fileEntryInfo = fileInfo("File")
    const fs = FileSystem.makeNoop({
      lstat: (path) =>
        Match.value(path).pipe(
          Match.when("/missing", () =>
            sidecarFailure({ tag: "NotFound", method: "lstat", path }),
          ),
          Match.when("/directory", () => Effect.succeed(directoryInfo)),
          Match.when(
            (file) =>
              file === "/removed" ||
              file === "/unreadable-during-read" ||
              contents.has(file),
            () => Effect.succeed(fileEntryInfo),
          ),
          Match.orElse(() =>
            sidecarFailure({
              tag: "PermissionDenied",
              method: "lstat",
              path,
              cause,
            }),
          ),
        ),
      readFile: (path) =>
        Match.value(path).pipe(
          Match.when("/removed", () =>
            sidecarFailure({ tag: "NotFound", method: "readFile", path }),
          ),
          Match.when("/unreadable-during-read", () =>
            sidecarFailure({
              tag: "PermissionDenied",
              method: "readFile",
              path,
              cause,
            }),
          ),
          Match.orElse(() =>
            Effect.sync(() => {
              const content = contents.get(path)
              assert.ok(content, `Unexpected sidecar read: ${path}`)
              return content
            }),
          ),
        ),
    })
    const lstat = vi.spyOn(fs, "lstat")
    const readFile = vi.spyOn(fs, "readFile")
    const adapter = EvidenceRepository.of({
      parse: () => ({ path: "file" }),
      parseLineVersion: () => false,
      error: (message) => {
        messages.push(message)
        return message === `Cannot read sidecar: ${decoderMessage}`
          ? expected
          : ClaimsError.make({ message, code: "invalid" })
      },
      resolve: () => Promise.resolve(null),
    })
    const layer = Layer.merge(
      Layer.succeed(EvidenceRepository, adapter),
      Layer.succeed(FileSystem.FileSystem, fs),
    )
    const checks = Effect.gen(function* () {
      const value = yield* readSidecarEffect({ path: "/missing" })
      assert.isNull(value)
      const removed = yield* readSidecarEffect({ path: "/removed" })
      assert.isNull(removed)
      const directory = yield* Effect.flip(
        readSidecarEffect({ path: "/directory" }),
      )
      assert.strictEqual(directory.message, "Sidecar must be a regular file")
      const error = yield* Effect.flip(
        readSidecarEffect({ path: "/unreadable" }),
      )
      assert.strictEqual(
        error.message,
        "Cannot read sidecar: EACCES: permission denied",
      )
      const unreadableDuringRead = yield* Effect.flip(
        readSidecarEffect({ path: "/unreadable-during-read" }),
      )
      assert.strictEqual(unreadableDuringRead.message, error.message)
      const invalid = yield* Effect.flip(
        readSidecarEffect({ path: "/invalid" }),
      )
      assert.strictEqual(invalid, expected)
      const duplicate = yield* Effect.flip(
        readSidecarEffect({ path: "/duplicate-keys" }),
      )
      assert.strictEqual(
        duplicate.message,
        "Cannot read sidecar: Duplicate JSON property",
      )
      const invalidSidecar = yield* Effect.flip(
        readSidecarEffect({ path: "/invalid-sidecar" }),
      )
      assert.strictEqual(invalidSidecar.message, "Invalid sidecar")
      assert.deepStrictEqual(messages, [
        "Sidecar must be a regular file",
        "Cannot read sidecar: EACCES: permission denied",
        "Cannot read sidecar: EACCES: permission denied",
        `Cannot read sidecar: ${decoderMessage}`,
        "Cannot read sidecar: Duplicate JSON property",
        "Invalid sidecar",
      ])
      assert.deepStrictEqual(lstat.mock.calls, [
        ["/missing"],
        ["/removed"],
        ["/directory"],
        ["/unreadable"],
        ["/unreadable-during-read"],
        ["/invalid"],
        ["/duplicate-keys"],
        ["/invalid-sidecar"],
      ])
      assert.deepStrictEqual(readFile.mock.calls, [
        ["/removed"],
        ["/unreadable-during-read"],
        ["/invalid"],
        ["/duplicate-keys"],
        ["/invalid-sidecar"],
      ])
    })
    return Effect.provide(checks, layer)
  },
)

it.effect(
  "preserves structurally valid sidecars including unsupported evidence",
  () =>
    Effect.gen(function* () {
      const sidecar = valid()
      const validation = validateSidecar(sidecar)
      const result = yield* validation
      assert.strictEqual(result, sidecar)

      sidecar.pageVersion = ""
      const failure = yield* Effect.flip(validation)
      assert.strictEqual(failure.message, "Invalid sidecar")

      const frozen = Object.freeze({
        ...valid(),
        schemaVersion: 1 as const,
        verification: Object.freeze({ by: "human", at: "today" }),
      })
      const value = yield* validateSidecar(frozen)
      assert.strictEqual(value, frozen)
    }),
)

it.effect("returns categorized failures for malformed sidecars", () =>
  Effect.gen(function* () {
    const claim = valid().claims[0]

    const cases = [
      [{ ...valid(), extra: true }, "Invalid sidecar"],
      [{ ...valid(), verification: { by: "human" } }, "Invalid verification"],
      [
        { ...valid(), verification: { by: "" }, claims: [null] },
        "Invalid verification",
      ],
      [{ ...valid(), claims: [claim, claim] }, "Invalid or duplicate Claim"],
      [
        { ...valid(), claims: [{ ...claim, evidence: [] }, null] },
        "Invalid or duplicate Claim",
      ],
      [
        {
          ...valid(),
          claims: [
            { ...claim, evidence: [claim.evidence[0], claim.evidence[0]] },
          ],
        },
        "Invalid or duplicate evidence",
      ],
    ] as const

    yield* Effect.forEach(
      cases,
      ([sidecar, expected]) =>
        validateSidecar(sidecar).pipe(
          Effect.flip,
          Effect.map((error) => assert.strictEqual(error.message, expected)),
        ),
      { concurrency: 1, discard: true },
    )
  }),
)
