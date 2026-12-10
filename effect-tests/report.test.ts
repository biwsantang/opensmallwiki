import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { commentEffect, counts, marker, render } from "../src/effect/report.js"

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
      assert.strictEqual(
        (failed as Error).message,
        "comment lookup failed (HTTP 403)",
      )
      const report = {
        status: "issues" as const,
        pagesChecked: 1,
        issues: [{ code: "page_changed", page: "<a>" }],
      }
      assert.deepStrictEqual(counts(report), { warning: 1, error: 0 })
      assert.include(render(report, "."), "&#60;a&#62;")
    }),
)
