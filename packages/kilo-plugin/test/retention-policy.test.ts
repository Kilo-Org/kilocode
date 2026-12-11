import { expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { readRetentionConfig } from "../src/retention-policy"

const read = async (files: { json?: string; jsonc?: string | "directory" }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "retention-policy-"))
  try {
    if (files.json !== undefined) await Bun.write(path.join(directory, "kilo2.json"), files.json)
    if (files.jsonc === "directory") await mkdir(path.join(directory, "kilo2.jsonc"))
    else if (files.jsonc !== undefined) await Bun.write(path.join(directory, "kilo2.jsonc"), files.jsonc)
    return await Effect.runPromise(readRetentionConfig(directory))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test("jsonc overrides json field by field", async () => {
  expect(await read({})).toEqual({})
  expect(
    await read({
      json: '{"retention":{"enabled":true,"maxAgeDays":7}}',
      jsonc: '{ // longer\n"retention":{"maxAgeDays":90,},}',
    }),
  ).toEqual({ enabled: true, maxAgeDays: 90 })
  expect(await read({ json: '{"retention":{"enabled":true}}', jsonc: '{"retention":{"enabled":false}}' })).toEqual({
    enabled: false,
  })
})

test("any unreadable or invalid global file withholds consent", async () => {
  const enabled = '{"retention":{"enabled":true,"maxAgeDays":7}}'
  for (const broken of ["", "{", "[]", '{"retention":{"enabled":"yes"}}']) {
    expect(await read({ json: broken, jsonc: enabled })).toEqual({})
    expect(await read({ json: enabled, jsonc: broken })).toEqual({})
  }
  for (const days of ["0", "1.5", "-3", '"30"'])
    expect(await read({ json: `{"retention":{"enabled":true,"maxAgeDays":${days}}}` })).toEqual({})
  expect(await read({ json: enabled, jsonc: "directory" })).toEqual({})
})
