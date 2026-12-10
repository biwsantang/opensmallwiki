import { assert, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { parse } from "yaml"
import {
  projectMetadataEffect,
  RepositoryResources,
} from "../src/effect/metadata.js"

const resources = Layer.succeed(
  RepositoryResources,
  RepositoryResources.of({
    parse: (resource) => ({ path: resource.slice(7).split("#")[0] }),
    format: ({ path }) => `repo://${path}`,
  }),
)

it.effect(
  "projects unique file resources while retaining authored metadata",
  () =>
    Effect.gen(function* () {
      const page = Buffer.from(
        "---\ntype: Reference\ntitle: Example\nsources:\n  - id: manual\n    resource: repo://other.js\nverified:\n  - by: human\n    at: 2026-01-01T00:00:00Z\n---\n# Body\n",
      )
      const output = yield* projectMetadataEffect(
        page,
        "/openwiki/example.md",
        [
          {
            evidence: [
              { resource: "repo://src/a.js#L1-L2" },
              { resource: "repo://src/a.js#L5-L6" },
            ],
          },
        ],
        { by: "opensmallwiki/0.1.0", at: "2026-01-01T00:00:00Z" },
      ).pipe(Effect.provide(resources))
      const text = output.toString("utf8")
      const frontmatter = parse(text.split("---\n")[1])
      assert.equal(frontmatter.sources.length, 2)
      assert.equal(frontmatter.sources[0].id, "manual")
      assert.equal(frontmatter.sources[1].resource, "repo://src/a.js")
      assert.match(frontmatter.sources[1].id, /^openwiki-source-[a-f0-9]{24}$/u)
      assert.deepStrictEqual(
        frontmatter.verified.map((event: { by: string }) => event.by),
        ["human", "opensmallwiki/0.1.0"],
      )
      assert.ok(text.endsWith("# Body\n"))
    }),
)

it.effect("reports malformed frontmatter as a recoverable failure", () =>
  Effect.gen(function* () {
    const failure = yield* projectMetadataEffect(
      Buffer.from("---\nsources: null\n---\n# Body\n"),
      "/openwiki/example.md",
      [],
    ).pipe(
      Effect.provide(resources),
      Effect.match({ onFailure: (error) => error, onSuccess: () => undefined }),
    )
    assert.ok(failure instanceof Error)
    assert.equal(
      failure.message,
      "Cannot safely preserve malformed sources frontmatter",
    )
  }),
)
