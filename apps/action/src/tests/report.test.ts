import { layerDigest } from "@effect/platform-node/NodeCrypto"
import { assert, it } from "@effect/vitest"
import { Effect, Match, PlatformError } from "effect"
import { map } from "effect/Array"
import { endsWith, matchAll, repeat } from "effect/String"
import { expect, test, vi } from "vitest"
import { requestUrl } from "../../../../tests/support/request-url.js"
import { commentEffect, counts, marker, render } from "../report.js"

const markerText = "<!-- opensmallwiki:cdb4ee2aea69cc6a83331bbe -->"

it.effect("retains UTF-8 marker digests", () => {
  const checkMarkers = Effect.gen(function* () {
    const current = yield* marker({ root: "." })
    const other = yield* marker({ root: "other" })
    const nonAscii = yield* marker({ root: "ทีม/界" })
    assert.equal(current, markerText)
    assert.notEqual(other, markerText)
    assert.equal(nonAscii, "<!-- opensmallwiki:5a89d7803c4d8ec38e8971d1 -->")
  })
  return Effect.provide(checkMarkers, layerDigest)
})

test("escapes findings and classifies unknown codes conservatively", () => {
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
  const body = render({ report, markerText })
  assert.match(body, /&#64;user/)
  assert.match(body, /&#124;/)
})

test("counts sparse findings without reading a warning entry twice", () => {
  let reads = 0
  const issues: Array<{ code: string }> = []
  issues.length = 2
  Object.defineProperty(issues, 1, {
    get() {
      reads++
      return { code: "page_changed" }
    },
  })

  assert.deepStrictEqual(
    counts({ status: "issues", pagesChecked: 1, issues }),
    { error: 1, warning: 1 },
  )
  assert.strictEqual(reads, 1)
})

test("uses finding fallbacks only when the preferred cell is empty", () => {
  const reads: Array<string> = []
  const body = render({
    report: {
      status: "issues",
      pagesChecked: 1,
      issues: [
        {
          code: "unknown",
          get page() {
            reads.push("page")
            return ""
          },
          get path() {
            reads.push("path")
            return "/openwiki/fallback.md"
          },
          get resource() {
            reads.push("resource")
            return "preferred evidence"
          },
          get message() {
            reads.push("message")
            return "unused detail"
          },
        },
      ],
    },
    markerText,
  })

  assert.deepStrictEqual(reads, ["page", "path", "resource"])
  assert.include(
    body,
    "| error | /openwiki/fallback.md | unknown | preferred evidence |",
  )
})

test("limits finding rows by both count and UTF-8 size", () => {
  const many = render({
    report: {
      status: "issues",
      pagesChecked: 1,
      issues: Array.from({ length: 55 }, () => ({ code: "unknown" })),
    },
    markerText,
  })
  assert.lengthOf([...matchAll(many, /^\| error \|/gmu)], 50)
  assert.include(many, "5 more finding(s)")

  const readDetails = vi.fn<() => string>(() => repeat("界", 300))
  const wide = render({
    report: {
      status: "issues",
      pagesChecked: 1,
      issues: Array.from({ length: 50 }, () => ({
        code: repeat("界", 100),
        page: repeat("界", 300),
        get message() {
          return readDetails()
        },
      })),
    },
    markerText,
  })
  assert.lengthOf([...matchAll(wide, /^\| error \|/gmu)], 21)
  assert.include(wide, "29 more finding(s)")
  expect(readDetails).toHaveBeenCalledTimes(22)
})

it.effect("paginates, checks authors, updates and honours create policy", () =>
  Effect.gen(function* () {
    const options = {
      api: "https://api.github.com",
      repository: "a/b",
      number: 2,
      token: "x",
      body: "report",
      markerText,
    }
    const commentsUrl = "https://api.github.com/repos/a/b/issues/2/comments"
    const updateRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockResolvedValueOnce(
        Response.json(
          Array.from({ length: 100 }, (_, index) => ({
            id: index + 100,
            user: index === 0 ? null : { login: "other" },
            body: index === 1 ? null : options.markerText,
          })),
        ),
      )
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 4,
            user: { login: "github-actions[bot]" },
            body: options.markerText,
          },
        ]),
      )
      .mockResolvedValueOnce(new Response("", { status: 200 }))

    const updated = yield* commentEffect({ ...options, request: updateRequest })
    assert.strictEqual(updated, "updated")
    assert.deepStrictEqual(
      map(updateRequest.mock.calls, ([input, init]) => ({
        url: requestUrl({ input }),
        method: init?.method,
      })),
      [
        { url: "https://api.github.com/user", method: "GET" },
        { url: `${commentsUrl}?per_page=100&page=1`, method: "GET" },
        { url: `${commentsUrl}?per_page=100&page=2`, method: "GET" },
        {
          url: "https://api.github.com/repos/a/b/issues/comments/4",
          method: "PATCH",
        },
      ],
    )

    const skipRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockResolvedValueOnce(Response.json([]))
    const skipped = yield* commentEffect({
      ...options,
      request: skipRequest,
      create: false,
    })
    assert.strictEqual(skipped, "skipped")
    assert.lengthOf(skipRequest.mock.calls, 2)

    const createRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response("", { status: 200 }))
    const posted = yield* commentEffect({
      ...options,
      api: "https://github.example.com/api/v3",
      request: createRequest,
      create: true,
    })
    assert.strictEqual(posted, "posted")
    assert.lengthOf(createRequest.mock.calls, 3)
    const [postUrl, postInit] = createRequest.mock.calls[2]
    assert.strictEqual(
      postUrl,
      "https://github.example.com/api/v3/repos/a/b/issues/2/comments",
    )
    assert.strictEqual(postInit?.method, "POST")
    assert.strictEqual(postInit?.body, '{"body":"report"}')
    assert.strictEqual(postInit?.redirect, "error")
    assert.instanceOf(postInit?.signal, AbortSignal)
    assert.strictEqual(
      new Headers(postInit.headers).get("authorization"),
      "token x",
    )

    const failure = yield* Effect.flip(
      commentEffect({
        ...options,
        request: vi
          .fn<typeof fetch>()
          .mockResolvedValue(new Response("", { status: 403 })),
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
      const tag = markerText
      const authorResponse = Response.json({ login: "bot" })
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(authorResponse)
        .mockResolvedValueOnce(
          Response.json([
            { id: 1, user: { login: "other" }, body: tag },
            { id: 2, user: { login: "bot" }, body: tag },
          ]),
        )
        .mockResolvedValueOnce(new Response("", { status: 200 }))
      const options = {
        api: "https://api.github.com",
        repository: "a/b",
        number: 1,
        token: "token",
        body: "body",
        markerText: tag,
      }
      const value = yield* commentEffect({ ...options, request })
      assert.strictEqual(value, "updated")
      assert.lengthOf(request.mock.calls, 3)
      const [url, init] = request.mock.calls[2]
      assert.strictEqual(
        url,
        "https://api.github.com/repos/a/b/issues/comments/2",
      )
      assert.strictEqual(init?.method, "PATCH")
      const rejectedPage = new Response("", { status: 403 })
      const readRejectedPage = vi.spyOn(rejectedPage, "json")
      const lookupRequest = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ login: "bot" }))
        .mockResolvedValueOnce(rejectedPage)
      const failed = yield* Effect.flip(
        commentEffect({ ...options, request: lookupRequest }),
      )
      assert.strictEqual(failed.message, "comment lookup failed (HTTP 403)")
      expect(readRejectedPage).not.toHaveBeenCalled()
      expect(lookupRequest).toHaveBeenCalledTimes(2)

      const deliveryRequest = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ login: "bot" }))
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(new Response("", { status: 403 }))
      const denied = yield* Effect.flip(
        commentEffect({ ...options, request: deliveryRequest }),
      )
      assert.strictEqual(denied.message, "comment delivery failed (HTTP 403)")
      assert.lengthOf(deliveryRequest.mock.calls, 3)
      assert.strictEqual(deliveryRequest.mock.calls[2][1]?.method, "POST")

      const report = {
        status: "issues" as const,
        pagesChecked: 1,
        issues: [{ code: "page_changed", page: "<a>" }],
      }
      assert.deepStrictEqual(counts(report), { warning: 1, error: 0 })
      assert.include(render({ report, markerText }), "&#60;a&#62;")
    }),
)

it.effect("limits comment pagination but accepts a match on page 100", () =>
  Effect.gen(function* () {
    const tag = markerText

    const fullPage = Array.from({ length: 100 }, (_, index) => ({
      id: index + 100,
      user: { login: "other" },
      body: tag,
    }))

    const options = {
      api: "https://api.github.com",
      repository: "a/b",
      number: 1,
      token: "token",
      body: "body",
      markerText: tag,
    }

    const limitedRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockImplementation(() => Promise.resolve(Response.json(fullPage)))
    const limited = yield* Effect.flip(
      commentEffect({ ...options, request: limitedRequest }),
    )

    assert.strictEqual(
      limited.message,
      "comment lookup exceeded pagination limit",
    )
    assert.lengthOf(limitedRequest.mock.calls, 101)
    assert.strictEqual(
      limitedRequest.mock.calls[100][0],
      "https://api.github.com/repos/a/b/issues/1/comments?per_page=100&page=100",
    )
    const requests: Array<string> = []

    const matched = yield* commentEffect({
      ...options,
      request: (input, init) => {
        const url = requestUrl({ input })
        requests.push(`${init?.method ?? "GET"} ${url}`)
        const response = Match.value(url).pipe(
          Match.when(
            (path) => endsWith(path, "/user"),
            () => new Response("", { status: 403 }),
          ),
          Match.when(
            (path) => endsWith(path, "&page=100"),
            () =>
              Response.json([
                ...fullPage.slice(0, 99),
                { id: 42, user: { login: "github-actions[bot]" }, body: tag },
              ]),
          ),
          Match.orElse(() =>
            init?.method === "PATCH"
              ? new Response("", { status: 200 })
              : Response.json(fullPage),
          ),
        )
        return Promise.resolve(response)
      },
    })

    assert.strictEqual(matched, "updated")
    assert.match(requests.at(-1) ?? "", /PATCH .*\/issues\/comments\/42$/u)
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
      markerText,
    }

    // oxlint-disable-next-line arch/code-constructor -- Check identity of an untagged transport Error.
    const cause = new Error("network unavailable")

    const network = yield* Effect.flip(
      commentEffect({
        ...options,
        request: vi.fn<typeof fetch>().mockRejectedValue(cause),
      }),
    )

    assert.strictEqual(network._tag, "CommentDeliveryError")
    assert.strictEqual(network.message, cause.message)
    assert.strictEqual(network.cause, cause)

    const rejected = yield* Effect.flip(
      commentEffect({
        ...options,
        request: vi.fn<typeof fetch>().mockRejectedValue("offline"),
      }),
    )

    assert.strictEqual(rejected.message, "offline")
    assert.strictEqual(rejected.cause, "offline")

    // oxlint-disable-next-line arch/code-constructor -- Model the native cause nested in a platform error.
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
        request: vi.fn<typeof fetch>().mockRejectedValue(platformError),
      }),
    )

    assert.strictEqual(wrapped.message, hostError.message)
    assert.strictEqual(wrapped.cause, platformError)

    const invalidJson = yield* Effect.flip(
      commentEffect({
        ...options,
        request: vi.fn<typeof fetch>().mockResolvedValueOnce(
          new Response("{", {
            headers: { "content-type": "application/json" },
          }),
        ),
      }),
    )

    assert.strictEqual(invalidJson._tag, "CommentDeliveryError")
    assert.strictEqual(
      invalidJson.message,
      "invalid GitHub comment author response",
    )
  }),
)

it.effect.each([
  {
    name: "numeric login",
    author: { login: 7 },
    page: [],
    lookups: 1,
    invalid: "author",
  },
  {
    name: "null author",
    author: null,
    page: [],
    lookups: 1,
    invalid: "author",
  },
  {
    name: "array-like page",
    author: { login: "bot" },
    page: { length: 0 },
    lookups: 2,
    invalid: "page",
  },
  {
    name: "invalid body",
    author: { login: "bot" },
    page: [{ id: 1, user: { login: "bot" }, body: [] }],
    lookups: 2,
    invalid: "page",
  },
  {
    name: "invalid comment ID",
    author: { login: "bot" },
    page: [{ id: -1, user: { login: "bot" }, body: "<!-- marker -->" }],
    lookups: 2,
    invalid: "page",
  },
])(
  "rejects $name without creating or updating a comment",
  ({ author, page, lookups, invalid }) =>
    Effect.gen(function* () {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(author))
        .mockResolvedValueOnce(Response.json(page))
      const error = yield* Effect.flip(
        commentEffect({
          api: "https://api.github.com",
          repository: "a/b",
          number: 1,
          token: "token",
          body: "body",
          markerText: "<!-- marker -->",
          request,
        }),
      )
      assert.strictEqual(error._tag, "CommentDeliveryError")
      assert.strictEqual(
        error.message,
        `invalid GitHub comment ${invalid} response`,
      )
      expect(request).toHaveBeenCalledTimes(lookups)
      assert.deepStrictEqual(
        map(request.mock.calls, ([, init]) => init?.method),
        Array.from({ length: lookups }, () => "GET"),
      )
    }),
)
