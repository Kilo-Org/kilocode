import { mkdir } from "fs/promises"
import path from "path"
import type { Store } from "./types"

export function memoryStore(): Store {
  const map = new Map<string, unknown>()
  return {
    async get<T>(key: string) {
      return map.get(key) as T | undefined
    },
    async set<T>(key: string, value: T) {
      map.set(key, value)
    },
  }
}

function file(key: string, dir: string): string {
  const safe = key.replace(/[^a-zA-Z0-9._-]/g, "_")
  return path.join(dir, `${safe}.json`)
}

export function fileStore(dir: string): Store {
  return {
    async get<T>(key: string) {
      try {
        return (await Bun.file(file(key, dir)).json()) as T
      } catch (err) {
        if (err instanceof Error && "code" in err && (err as { code?: string }).code == "ENOENT") return undefined
        throw err
      }
    },
    async set<T>(key: string, value: T) {
      await mkdir(dir, { recursive: true })
      await Bun.write(file(key, dir), JSON.stringify(value))
    },
  }
}
