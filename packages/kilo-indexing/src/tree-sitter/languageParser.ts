import * as path from "path"
import { existsSync } from "fs"
import { Schema } from "effect"
import type { Parser as ParserT, Query as QueryT } from "web-tree-sitter"
import {
  javascriptQuery,
  typescriptQuery,
  tsxQuery,
  pythonQuery,
  rustQuery,
  goQuery,
  cppQuery,
  cQuery,
  csharpQuery,
  rubyQuery,
  javaQuery,
  phpQuery,
  htmlQuery,
  swiftQuery,
  kotlinQuery,
  cssQuery,
  ocamlQuery,
  solidityQuery,
  tomlQuery,
  vueQuery,
  luaQuery,
  systemrdlQuery,
  tlaPlusQuery,
  zigQuery,
  embeddedTemplateQuery,
  elispQuery,
  elixirQuery,
} from "./queries"
import { Log } from "../util/log"

const log = Log.create({ service: "tree-sitter-parser" })

export interface LanguageParser {
  [key: string]: {
    parser: ParserT
    query: QueryT
  }
}

export function resolveModulePath(specifier: string): string | undefined {
  try {
    return require.resolve(specifier)
  } catch {
    return
  }
}

function uniquePaths(paths: Array<string | undefined>): string[] {
  return [...new Set(paths.filter((item): item is string => !!item))]
}

export function wasmDirectories(sourceDirectory?: string): string[] {
  const baseDir = sourceDirectory || __dirname
  const execDir = path.dirname(process.execPath)
  const envDir = process.env.KILO_TREE_SITTER_WASM_DIR
  const wasmPkg = resolveModulePath("tree-sitter-wasms/package.json")
  const wasmOutDir = wasmPkg ? path.join(path.dirname(wasmPkg), "out") : undefined

  return uniquePaths([
    baseDir,
    path.join(baseDir, "tree-sitter"),
    execDir,
    path.join(execDir, "tree-sitter"),
    envDir,
    wasmOutDir,
  ])
}

function resolveFromDirectories(file: string, dirs: string[]): string | undefined {
  for (const dir of dirs) {
    const candidate = path.join(dir, file)
    if (!existsSync(candidate)) {
      continue
    }
    return candidate
  }
}

export function resolveCoreRuntimeWasmPath(sourceDirectory?: string): string | undefined {
  const dirs = wasmDirectories(sourceDirectory)
  const localPath = resolveFromDirectories("tree-sitter.wasm", dirs)
  if (localPath) {
    return localPath
  }
  return resolveModulePath("web-tree-sitter/tree-sitter.wasm")
}

export function resolveLanguageWasmPath(langName: string, sourceDirectory?: string) {
  const dirs = wasmDirectories(sourceDirectory)
  const fileName = `tree-sitter-${langName}.wasm`
  const wasmPath = resolveFromDirectories(fileName, dirs)
  const searchedPaths = dirs.map((dir) => path.join(dir, fileName))

  return {
    wasmPath,
    searchedPaths,
  }
}

async function loadLanguage(langName: string, sourceDirectory?: string) {
  const { Language } = require("web-tree-sitter")
  const resolved = resolveLanguageWasmPath(langName, sourceDirectory)

  if (!resolved.wasmPath) {
    log.error(`Failed to resolve language WASM: ${langName}`, {
      searchedPaths: resolved.searchedPaths,
    })
    throw new Error(`Missing tree-sitter language WASM: ${langName}`)
  }

  try {
    return await Language.load(resolved.wasmPath)
  } catch (error) {
    log.warn(`language WASM unavailable: ${langName}`, {
      wasmPath: resolved.wasmPath,
      err: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

let isParserInitialized = false

/*
RATIONALE: Uses web-tree-sitter WASM modules instead of native node bindings
to avoid architecture-specific build issues. Each language's grammar is loaded
from a .wasm file on demand based on the file extensions being parsed.

Sources:
- https://github.com/tree-sitter/tree-sitter/blob/master/lib/binding_web/README.md
- https://github.com/Gregoor/tree-sitter-wasms/blob/main/README.md
*/
const GRAMMAR_SPECS = {
  js: { language: "javascript", query: javascriptQuery },
  jsx: { language: "javascript", query: javascriptQuery },
  json: { language: "javascript", query: javascriptQuery },
  ts: { language: "typescript", query: typescriptQuery },
  tsx: { language: "tsx", query: tsxQuery },
  py: { language: "python", query: pythonQuery },
  rs: { language: "rust", query: rustQuery },
  go: { language: "go", query: goQuery },
  cpp: { language: "cpp", query: cppQuery },
  hpp: { language: "cpp", query: cppQuery },
  c: { language: "c", query: cQuery },
  h: { language: "c", query: cQuery },
  cs: { language: "c_sharp", query: csharpQuery },
  rb: { language: "ruby", query: rubyQuery },
  java: { language: "java", query: javaQuery },
  php: { language: "php", query: phpQuery },
  swift: { language: "swift", query: swiftQuery },
  kt: { language: "kotlin", query: kotlinQuery },
  kts: { language: "kotlin", query: kotlinQuery },
  css: { language: "css", query: cssQuery },
  html: { language: "html", query: htmlQuery },
  ml: { language: "ocaml", query: ocamlQuery },
  mli: { language: "ocaml", query: ocamlQuery },
  scala: { language: "scala", query: luaQuery }, // COMPAT: Uses Lua query until Scala is implemented
  sol: { language: "solidity", query: solidityQuery },
  toml: { language: "toml", query: tomlQuery },
  vue: { language: "vue", query: vueQuery },
  lua: { language: "lua", query: luaQuery },
  rdl: { language: "systemrdl", query: systemrdlQuery },
  tla: { language: "tlaplus", query: tlaPlusQuery },
  zig: { language: "zig", query: zigQuery },
  ejs: { language: "embedded_template", query: embeddedTemplateQuery, key: "embedded_template" },
  erb: { language: "embedded_template", query: embeddedTemplateQuery, key: "embedded_template" },
  el: { language: "elisp", query: elispQuery },
  ex: { language: "elixir", query: elixirQuery },
  exs: { language: "elixir", query: elixirQuery },
} as const satisfies Record<string, { readonly language: string; readonly query: string; readonly key?: string }>

export const SupportedGrammarExtension = Schema.Literals(
  Object.keys(GRAMMAR_SPECS) as (keyof typeof GRAMMAR_SPECS)[],
).annotate({ identifier: "TreeSitter.SupportedGrammarExtension" })
export type SupportedGrammarExtension = typeof SupportedGrammarExtension.Type
export const isSupportedGrammarExtension = Schema.is(SupportedGrammarExtension)

export async function loadRequiredLanguageParsers(filesToParse: string[], sourceDirectory?: string) {
  const { Parser, Query } = require("web-tree-sitter")

  if (!isParserInitialized) {
    try {
      const runtimeWasmPath = resolveCoreRuntimeWasmPath(sourceDirectory)
      await (runtimeWasmPath
        ? Parser.init({
            locateFile() {
              return runtimeWasmPath
            },
          })
        : Parser.init())
      isParserInitialized = true
    } catch (error) {
      log.error("Failed to initialize tree-sitter parser", {
        err: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  }

  const extensionsToLoad = new Set(filesToParse.map((file) => path.extname(file).toLowerCase().slice(1)))
  const parsers: LanguageParser = {}

  for (const ext of extensionsToLoad) {
    if (!isSupportedGrammarExtension(ext)) throw new Error(`Unsupported language: ${ext}`)
    const spec = GRAMMAR_SPECS[ext]

    const language = await loadLanguage(spec.language, sourceDirectory)
    const query = new Query(language, spec.query)
    const parser = new Parser()
    parser.setLanguage(language)
    parsers["key" in spec ? spec.key : ext] = { parser, query }
  }

  return parsers
}
