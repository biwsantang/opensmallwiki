import { assert, it } from "@effect/vitest"
import { Cause, Effect, Exit, Match, PlatformError } from "effect"
import { map } from "effect/Array"
import { endsWith, matchAll, repeat } from "effect/String"
import { expect, test, vi } from "vitest"
import { requestUrl } from "../../../tests/support/request-url.js"
import { commentEffect, counts, marker, render } from "../report.js"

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
  const body = render({ report, rootKey: "." })
  assert.match(body, /&#64;user/)
  assert.match(body, /&#124;/)
  assert.notStrictEqual(marker("."), marker("other"))
  assert.strictEqual(
    marker("ทีม/界"),
    "<!-- opensmallwiki:5a89d7803c4d8ec38e8971d1 -->",
  )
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

test("limits finding rows by both count and UTF-8 size", () => {
  const many = render({
    report: {
      status: "issues",
      pagesChecked: 1,
      issues: Array.from({ length: 55 }, () => ({ code: "unknown" })),
    },
    rootKey: ".",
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
    rootKey: ".",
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
      markerText: marker("."),
    }
    const commentsUrl = "https://api.github.com/repos/a/b/issues/2/comments"
    const updateRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockResolvedValueOnce(
        Response.json(
          Array.from({ length: 100 }, () => ({
            user: { login: "other" },
            body: options.markerText,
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
        url: requestUrl(input),
        method: init?.method,
      })),
      [
        { url: "https://api.github.com/user", method: undefined },
        { url: `${commentsUrl}?per_page=100&page=1`, method: undefined },
        { url: `${commentsUrl}?per_page=100&page=2`, method: undefined },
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
      request: createRequest,
      create: true,
    })
    assert.strictEqual(posted, "posted")
    assert.lengthOf(createRequest.mock.calls, 3)
    const [postUrl, postInit] = createRequest.mock.calls[2]
    assert.strictEqual(postUrl, commentsUrl)
    assert.strictEqual(postInit?.method, "POST")
    assert.strictEqual(postInit?.body, '{"body":"report"}')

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
      const tag = marker(".")
      const authorResponse = Response.json({ login: "bot" })
      Object.defineProperty(authorResponse, "ok", { value: "yes" })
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
      assert.include(render({ report, rootKey: "." }), "&#60;a&#62;")
    }),
)

it.effect("limits comment pagination but accepts a match on page 100", () =>
  Effect.gen(function* () {
    const tag = marker(".")

    const fullPage = Array.from({ length: 100 }, () => ({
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
        const url = requestUrl(input)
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
      markerText: marker("."),
    }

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
        request: vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(new Response("{", { status: 200 })),
      }),
    )

    assert.strictEqual(invalidJson._tag, "CommentDeliveryError")
    assert.instanceOf(invalidJson.cause, SyntaxError)
    assert.strictEqual(invalidJson.message, invalidJson.cause.message)
  }),
)

it.effect("preserves comment lookup behavior for unexpected JSON shapes", () =>
  Effect.gen(function* () {
    const options = {
      api: "https://api.github.com",
      repository: "a/b",
      number: 1,
      token: "token",
      body: "body",
      markerText: marker("."),
    }

    const numericAuthor = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ login: 7 }))
      .mockResolvedValueOnce(
        Response.json([
          { id: 4, user: { login: 7 }, body: options.markerText },
        ]),
      )
      .mockResolvedValueOnce(new Response("", { status: 200 }))

    const value = yield* commentEffect({ ...options, request: numericAuthor })
    assert.strictEqual(value, "updated")
    assert.lengthOf(numericAuthor.mock.calls, 3)
    const [url, init] = numericAuthor.mock.calls[2]
    assert.strictEqual(
      url,
      "https://api.github.com/repos/a/b/issues/comments/4",
    )
    assert.strictEqual(init?.method, "PATCH")

    let loginReads = 0
    let membershipChecks = 0
    const authorResponse = Response.json({})
    authorResponse.json = vi.fn<Response["json"]>().mockResolvedValue(
      new Proxy(
        { login: "bot" },
        {
          get(target, key) {
            if (key === "login") {
              loginReads++
              return target.login
            }
            return undefined
          },
          has() {
            membershipChecks++
            return false
          },
        },
      ),
    )

    const proxyAuthor = yield* commentEffect({
      ...options,
      request: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(authorResponse)
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(new Response("", { status: 200 })),
    })

    assert.strictEqual(proxyAuthor, "posted")
    assert.strictEqual(loginReads, 1)
    assert.strictEqual(membershipChecks, 0)

    const nullAuthor = yield* Effect.exit(
      commentEffect({
        ...options,
        request: vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(Response.json(null)),
      }),
    )

    assert.ok(Exit.isFailure(nullAuthor))
    assert.ok(Cause.hasDies(nullAuthor.cause))
    assert.match(
      Cause.pretty(nullAuthor.cause),
      /Cannot read properties of null/u,
    )

    const nonArray = yield* Effect.exit(
      commentEffect({
        ...options,
        request: vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(Response.json({ login: "bot" }))
          .mockResolvedValueOnce(Response.json({})),
      }),
    )

    assert.ok(Exit.isFailure(nonArray))
    assert.ok(Cause.hasDies(nonArray.cause))
    assert.match(
      Cause.pretty(nonArray.cause),
      /comments\.find is not a function/u,
    )
  }),
)

it.effect(
  "searches an injected comment page with native order and receivers",
  () =>
    Effect.gen(function* () {
      const reads: Array<string> = []
      const options = {
        api: "https://api.github.com",
        repository: "a/b",
        number: 1,
        token: "token",
        body: "body",
        markerText: marker("."),
        create: false,
      }
      const matched = {
        user: { login: "github-actions[bot]" },
        get body() {
          reads.push("body")
          assert.strictEqual(this, matched)
          return options.markerText
        },
        get id() {
          reads.push("id")
          return 5
        },
      }
      const comments = {
        0: {
          user: { login: "other" },
          get body() {
            return assert.fail(
              "must not read the body of another author's comment",
            )
          },
        },
        1: matched,
        2: null,
        get length() {
          reads.push("length")
          return 3
        },
        get find() {
          reads.push("find")
          return Array.prototype.find
        },
      }
      const response = Response.json([])
      response.json = () => Promise.resolve(comments)
      const status = yield* commentEffect({
        ...options,
        request: (input, init) => {
          const url = requestUrl(input)
          const result = Match.value(init?.method).pipe(
            Match.when("PATCH", () => {
              assert.match(url, /\/issues\/comments\/5$/u)
              return new Response("")
            }),
            Match.orElse(() =>
              endsWith(url, "/user")
                ? new Response("", { status: 403 })
                : response,
            ),
          )
          return Promise.resolve(result)
        },
      })
      assert.strictEqual(status, "updated")
      assert.deepStrictEqual(reads, ["find", "length", "body", "id"])
    }),
)

it.effect(
  "continues pagination when an injected find returns a falsy value",
  () =>
    Effect.gen(function* () {
      const markerText = marker(".")
      const firstPage = Response.json([])
      firstPage.json = () => Promise.resolve({ length: 100, find: () => 0 })
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ login: "bot" }))
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(
          Response.json([{ id: 7, user: { login: "bot" }, body: markerText }]),
        )
        .mockResolvedValueOnce(new Response(""))

      const status = yield* commentEffect({
        api: "https://api.github.com",
        repository: "a/b",
        number: 1,
        token: "token",
        body: "body",
        markerText,
        create: false,
        request,
      })

      assert.strictEqual(status, "updated")
      expect(request).toHaveBeenCalledTimes(4)
      expect(request).toHaveBeenNthCalledWith(
        3,
        "https://api.github.com/repos/a/b/issues/1/comments?per_page=100&page=2",
        expect.anything(),
      )
      expect(request).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/a/b/issues/comments/7",
        expect.objectContaining({ method: "PATCH" }),
      )
    }),
)
