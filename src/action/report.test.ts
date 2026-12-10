import { assert, it } from "@effect/vitest"
import { Effect, PlatformError } from "effect"
import { commentEffect, counts, marker, render } from "./report.js"

it("escapes findings and classifies unknown codes conservatively", () => {
  const report = {
    status: "issues" as const,
    pagesChecked: 1,
    issues: [
      {
        code: "evidence_changed",
        page: "/openwiki/[@user]|x.md",
        resource: "repo://test",
      },
      { code: "unknown" },
    ],
  }
  assert.deepStrictEqual(counts(report), { error: 1, warning: 1 })
  const body = render(report, ".")
  assert.match(body, /&#64;user/)
  assert.match(body, /&#124;/)
  assert.notStrictEqual(marker("."), marker("other"))
})

it.effect("paginates, checks authors, updates and honours create policy", () =>
  Effect.gen(function* () {
    const requests: { url: string; method?: string }[] = []
    const request: typeof fetch = async (input, options) => {
      const url = String(input)
      requests.push({ url, method: options?.method })
      if (url.endsWith("/user")) return new Response("", { status: 403 })
      if (url.endsWith("&page=1"))
        return Response.json(
          Array.from({ length: 100 }, () => ({
            user: { login: "other" },
            body: marker("."),
          })),
        )
      if (url.endsWith("&page=2"))
        return Response.json([
          { id: 4, user: { login: "github-actions[bot]" }, body: marker(".") },
        ])
      return new Response("", { status: 200 })
    }
    const options = {
      api: "https://api.github.com",
      repository: "a/b",
      number: 2,
      token: "x",
      body: "report",
      markerText: marker("."),
      request,
    }
    assert.strictEqual(yield* commentEffect(options), "updated")
    assert.strictEqual(requests.at(-1)?.method, "PATCH")
    assert.match(requests.at(-1)?.url ?? "", /comments\/4$/)
    const empty: typeof fetch = async (input) =>
      String(input).endsWith("/user")
        ? new Response("", { status: 403 })
        : Response.json([])
    assert.strictEqual(
      yield* commentEffect({ ...options, request: empty, create: false }),
      "skipped",
    )
    const createRequests: string[] = []
    const create: typeof fetch = async (input, init) => {
      createRequests.push(init?.method ?? "")
      return String(input).endsWith("/user")
        ? new Response("", { status: 403 })
        : init?.method === "POST"
          ? new Response("", { status: 200 })
          : Response.json([])
    }
    assert.strictEqual(
      yield* commentEffect({ ...options, request: create, create: true }),
      "posted",
    )
    assert.strictEqual(createRequests.at(-1), "POST")
    const failure = yield* Effect.flip(
      commentEffect({
        ...options,
        request: async () => new Response("", { status: 403 }),
      }),
    )
    assert.strictEqual(failure._tag, "CommentDeliveryError")
    assert.match(failure.message, /403/)
  }),
)

it.effect(
  "updates only the matching author's comment and reports failed delivery",
  () =>
    Effect.gen(function* () {
      const calls: { url: string; method?: string; body?: string }[] = []
      const tag = marker(".")
      const request: typeof fetch = async (input, init) => {
        const url = String(input)
        calls.push({
          url,
          method: init?.method,
          body: init?.body as string | undefined,
        })
        if (url.endsWith("/user")) return Response.json({ login: "bot" })
        if (url.includes("?per_page"))
          return Response.json([
            { id: 1, user: { login: "other" }, body: tag },
            { id: 2, user: { login: "bot" }, body: tag },
          ])
        return new Response("", { status: 200 })
      }
      const options = {
        api: "https://api.github.com",
        repository: "a/b",
        number: 1,
        token: "token",
        body: "body",
        markerText: tag,
        request,
      }
      assert.strictEqual(yield* commentEffect(options), "updated")
      assert.match(calls[2].url, /\/issues\/comments\/2$/u)
      assert.strictEqual(calls[2].method, "PATCH")
      const failed = yield* Effect.flip(
        commentEffect({
          ...options,
          request: async (input) =>
            String(input).endsWith("/user")
              ? Response.json({ login: "bot" })
              : new Response("", { status: 403 }),
        }),
      )
      assert.strictEqual(failed.message, "comment lookup failed (HTTP 403)")
      const report = {
        status: "issues" as const,
        pagesChecked: 1,
        issues: [{ code: "page_changed", page: "<a>" }],
      }
      assert.deepStrictEqual(counts(report), { warning: 1, error: 0 })
      assert.include(render(report, "."), "&#60;a&#62;")
    }),
)

it.effect("retains comment transport and JSON errors in a typed failure", () =>
  Effect.gen(function* () {
    const options = {
      api: "https://api.github.com",
      repository: "a/b",
      number: 1,
      token: "token",
      body: "body",
      markerText: marker("."),
    }
    const cause = new Error("network unavailable")
    const network = yield* Effect.flip(
      commentEffect({
        ...options,
        request: async () => {
          throw cause
        },
      }),
    )
    assert.strictEqual(network._tag, "CommentDeliveryError")
    assert.strictEqual(network.message, cause.message)
    assert.strictEqual(network.cause, cause)

    const rejected = yield* Effect.flip(
      commentEffect({
        ...options,
        request: async () => {
          throw "offline"
        },
      }),
    )
    assert.strictEqual(rejected.message, "offline")
    assert.strictEqual(rejected.cause, "offline")

    const hostError = new Error("host error")
    const platformError = PlatformError.systemError({
      _tag: "Unknown",
      module: "FileSystem",
      method: "readFile",
      pathOrDescriptor: "/file",
      cause: hostError,
    })
    const wrapped = yield* Effect.flip(
      commentEffect({
        ...options,
        request: async () => {
          throw platformError
        },
      }),
    )
    assert.strictEqual(wrapped.message, hostError.message)
    assert.strictEqual(wrapped.cause, platformError)

    const invalidJson = yield* Effect.flip(
      commentEffect({
        ...options,
        request: async () => new Response("{", { status: 200 }),
      }),
    )
    assert.strictEqual(invalidJson._tag, "CommentDeliveryError")
    assert.instanceOf(invalidJson.cause, SyntaxError)
    assert.strictEqual(
      invalidJson.message,
      (invalidJson.cause as SyntaxError).message,
    )
  }),
)
