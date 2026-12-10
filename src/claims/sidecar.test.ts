import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, PlatformError } from "effect"
import { EvidenceRepository } from "../evidence/evidence.js"
import { readSidecarEffect, validateSidecar } from "./sidecar.js"

const valid = () => ({
  schemaVersion: 1,
  pageVersion: `sha256:${"a".repeat(64)}`,
  claims: [
    {
      id: "one",
      statement: "A claim",
      evidence: [{ resource: "other://old", version: "old-version" }],
    },
  ],
})

it.effect(
  "handles missing and unreadable sidecars through the injected filesystem",
  () =>
    Effect.gen(function* () {
      const cause = Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      })
      const fs = FileSystem.makeNoop({
        lstat: (path) =>
          path === "/missing"
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "lstat",
                  pathOrDescriptor: path,
                }),
              )
            : Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "lstat",
                  pathOrDescriptor: path,
                  cause,
                }),
              ),
      })
      const adapter = EvidenceRepository.of({
        parse: () => ({ path: "file" }),
        parseLineVersion: () => false,
        error: (message) => new Error(message),
        resolve: async () => null,
      })
      const read = (path: string) =>
        readSidecarEffect(path).pipe(
          Effect.provideService(EvidenceRepository, adapter),
          Effect.provideService(FileSystem.FileSystem, fs),
        )
      assert.isNull(yield* read("/missing"))
      const error = yield* Effect.flip(read("/unreadable"))
      assert.strictEqual(
        (error as Error).message,
        "Cannot read sidecar: EACCES: permission denied",
      )
    }),
)

it.effect(
  "preserves structurally valid sidecars including unsupported evidence",
  () =>
    Effect.gen(function* () {
      const sidecar = valid()
      const result = yield* validateSidecar(sidecar)
      assert.strictEqual(result, sidecar)
    }),
)

it.effect("returns categorized failures for malformed sidecars", () =>
  Effect.gen(function* () {
    const claim = valid().claims[0]
    const cases = [
      [{ ...valid(), extra: true }, "Invalid sidecar"],
      [{ ...valid(), verification: { by: "human" } }, "Invalid verification"],
      [{ ...valid(), claims: [claim, claim] }, "Invalid or duplicate Claim"],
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
    for (const [sidecar, expected] of cases) {
      const result = yield* validateSidecar(sidecar).pipe(
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "",
        }),
      )
      assert.equal(result, expected)
    }
  }),
)
