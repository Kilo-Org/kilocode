// One bounded JSON body read for the issuer-context and permission-policy clients: a body past the limit
// (or no body, or undecodable bytes) reads as `undefined` instead of buffering an unbounded response.
export async function readBoundedJson(
  response: Response,
  limit: number,
  parse: (text: string) => unknown = JSON.parse,
): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const reader = response.body.getReader()
  try {
    const bytes = new Uint8Array(limit)
    let length = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (length + chunk.value.byteLength > limit) return undefined
      bytes.set(chunk.value, length)
      length += chunk.value.byteLength
    }
    try {
      return parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)))
    } catch {
      return undefined
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}
