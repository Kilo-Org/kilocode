import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { historyRoots, listDirectorySessions } from "../webview-ui/src/v2/history-directory"

test("history merges both Windows drive spellings before taking the latest 50 roots", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: `ses_${i}`,
    location: { directory: `${i % 2 ? "C" : "c"}:\\Work\\Repo` },
    time: { updated: i },
  }))
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const query = new URL(request.url).searchParams
      expect(query.get("parentID")).toBe("null")
      expect(query.get("order")).toBe("desc")
      expect(query.get("limit")).toBe("50")
      const data = rows.filter((s) => s.location.directory.replaceAll("\\", "/") === query.get("directory"))
      return Response.json({ data: data.reverse(), cursor: {} })
    },
  })
  const api = OpenCode.make({ baseUrl: server.url.href })
  const directory = "c:\\Work\\Repo"
  const sessions = await listDirectorySessions(api, directory)
  const visible = historyRoots([
    ...sessions,
    { ...sessions[0], parentID: "ses_parent" },
    { ...sessions[0], location: { directory: "C:\\Work\\Repo2" } },
  ], directory)
  expect(visible.map((row) => row.id)).toEqual(rows.slice(10).reverse().map((row) => row.id))
})
