import { expect, test } from "vitest"
import { decodeUtf8 } from "../utf8.js"

test.each([
  { bom: "preserve", expected: "\uFEFF日本語" },
  { bom: "strip", expected: "日本語" },
] as const)(
  "can $bom a leading UTF-8 BOM and rejects malformed bytes",
  ({ bom, expected }) => {
    expect(
      decodeUtf8({ bytes: new TextEncoder().encode("\uFEFF日本語"), bom }),
    ).toBe(expected)
    const malformed = Uint8Array.of(0xc3, 0x28)
    expect(() => decodeUtf8({ bytes: malformed, bom })).toThrow(TypeError)
  },
)
