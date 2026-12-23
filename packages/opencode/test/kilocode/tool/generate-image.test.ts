// kilocode_change - new file
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import {
  parseImageResponse,
  resolveProvider,
  writeAfterApproval,
  ensureExtension,
  IMAGE_MODELS,
  DEFAULT_MODEL,
} from "../../../src/kilocode/tool/generate-image"

describe("generate-image response parser", () => {
  test("extracts PNG from data URL in choices[0].message.images[0]", () => {
    const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
    const body = JSON.stringify({
      choices: [
        {
          message: {
            images: [{ image_url: { url: `data:image/png;base64,${base64}` } }],
          },
        },
      ],
    })
    const result = parseImageResponse(body)
    expect(result).not.toBeNull()
    expect(result!.format).toBe("png")
    expect(result!.base64).toBe(base64)
  })

  test("extracts JPEG format", () => {
    const base64 = "/9j/4AAQSkZJRgABAQAAAQABAAD"
    const body = JSON.stringify({
      choices: [{ message: { images: [{ image_url: { url: `data:image/jpeg;base64,${base64}` } }] } }],
    })
    const result = parseImageResponse(body)
    expect(result!.format).toBe("jpeg")
    expect(result!.base64).toBe(base64)
  })

  test("returns null when choices array is empty", () => {
    expect(parseImageResponse(JSON.stringify({ choices: [] }))).toBeNull()
  })

  test("returns null when images array is missing", () => {
    const body = JSON.stringify({ choices: [{ message: {} }] })
    expect(parseImageResponse(body)).toBeNull()
  })

  test("returns null on malformed JSON", () => {
    expect(parseImageResponse("not json")).toBeNull()
  })

  test("returns null when data URL prefix is invalid", () => {
    const body = JSON.stringify({
      choices: [{ message: { images: [{ image_url: { url: "https://example.com/image.png" } }] } }],
    })
    expect(parseImageResponse(body)).toBeNull()
  })
})

describe("generate-image provider resolver", () => {
  test("uses the BYO OpenRouter key when present", () => {
    const result = resolveProvider("or-key-123")
    expect(result).toMatchObject({
      provider: "openrouter",
      token: "or-key-123",
      url: "https://openrouter.ai/api/v1/chat/completions",
    })
  })

  test("returns null when no BYO key is available", () => {
    expect(resolveProvider(undefined)).toBeNull()
  })
})

describe("generate-image response parser MIME normalization", () => {
  test("normalizes jpg data URL to jpeg format", () => {
    const base64 = "/9j/4AAQSkZJRgABAQAAAQABAAD"
    const body = JSON.stringify({
      choices: [{ message: { images: [{ image_url: { url: `data:image/jpg;base64,${base64}` } }] } }],
    })
    const result = parseImageResponse(body)
    expect(result!.format).toBe("jpeg")
    expect(result!.base64).toBe(base64)
  })
})

describe("generate-image path extension", () => {
  test("appends .png when no extension", () => {
    expect(ensureExtension("output/logo", "png")).toBe("output/logo.png")
  })

  test("appends .jpg for jpeg format", () => {
    expect(ensureExtension("output/photo", "jpeg")).toBe("output/photo.jpg")
  })

  test("keeps existing .png extension when format is png", () => {
    expect(ensureExtension("output/logo.png", "png")).toBe("output/logo.png")
  })

  test("keeps existing .jpg extension when format is jpeg", () => {
    expect(ensureExtension("output/photo.jpg", "jpeg")).toBe("output/photo.jpg")
  })

  test("keeps existing .jpeg extension when format is jpeg", () => {
    expect(ensureExtension("output/photo.jpeg", "jpeg")).toBe("output/photo.jpeg")
  })

  test("replaces mismatched image extension when format differs", () => {
    expect(ensureExtension("output/photo.jpg", "png")).toBe("output/photo.png")
    expect(ensureExtension("output/photo.jpeg", "png")).toBe("output/photo.png")
    expect(ensureExtension("output/logo.png", "jpeg")).toBe("output/logo.jpg")
  })

  test("keeps uppercase .PNG extension when format is png", () => {
    expect(ensureExtension("output/logo.PNG", "png")).toBe("output/logo.PNG")
  })

  test("appends when path has a dot that is not an image extension", () => {
    expect(ensureExtension("assets/logo.final", "png")).toBe("assets/logo.final.png")
  })
})

describe("generate-image write approval", () => {
  test("does not write when Stop arrives while the write is being approved", async () => {
    const abort = new AbortController()
    const writes: string[] = []
    const written = await Effect.runPromise(
      writeAfterApproval({
        ask: Effect.sync(() => abort.abort()),
        abort: abort.signal,
        write: Effect.sync(() => {
          writes.push("written")
        }),
      }),
    )
    expect(written).toBe(false)
    expect(writes).toEqual([])
  })

  test("writes when approval completes without a Stop", async () => {
    const abort = new AbortController()
    const writes: string[] = []
    const written = await Effect.runPromise(
      writeAfterApproval({
        ask: Effect.void,
        abort: abort.signal,
        write: Effect.sync(() => {
          writes.push("written")
        }),
      }),
    )
    expect(written).toBe(true)
    expect(writes).toEqual(["written"])
  })
})

describe("generate-image model catalog", () => {
  test("has a non-empty model list", () => {
    expect(IMAGE_MODELS.length).toBeGreaterThan(0)
  })

  test("includes the default model", () => {
    expect(IMAGE_MODELS.some((m) => m.value === DEFAULT_MODEL)).toBe(true)
  })

  test("every model has value and label", () => {
    for (const m of IMAGE_MODELS) {
      expect(typeof m.value).toBe("string")
      expect(m.value.length).toBeGreaterThan(0)
      expect(typeof m.label).toBe("string")
      expect(m.label.length).toBeGreaterThan(0)
    }
  })
})
