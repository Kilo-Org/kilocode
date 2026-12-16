import * as path from "path"
import os from "os"
import * as Log from "@opencode-ai/core/util/log"
import type { Config } from "../config/config"
import type { ConfigPermissionV1 as ConfigPermission } from "@opencode-ai/core/v1/config/permission"

export namespace IgnoreMigrator {
  const log = Log.create({ service: "kilocode.ignore-migrator" })

  const KILOCODEIGNORE_FILE = ".kilocodeignore"
  const GLOBAL_KILOCODEIGNORE = path.join(os.homedir(), ".kilocode", KILOCODEIGNORE_FILE)

  export interface IgnorePattern {
    pattern: string
    negated: boolean
    source: "global" | "project"
  }

  export interface MigrationResult {
    permission: ConfigPermission.Info
    warnings: string[]
    patternCount: number
  }

  async function fileExists(filepath: string): Promise<boolean> {
    return Bun.file(filepath).exists()
  }

  /**
   * Parse .kilocodeignore content into patterns.
   * Follows gitignore syntax:
   * - Lines starting with # are comments
   * - Empty lines are ignored
   * - Lines starting with ! are negation patterns
   */
  export function parseIgnoreContent(content: string): Array<{ pattern: string; negated: boolean }> {
    const patterns: Array<{ pattern: string; negated: boolean }> = []

    for (const line of content.split("\n")) {
      const trimmed = line.trim()

      // Skip empty lines and comments
      if (!trimmed || trimmed.startsWith("#")) continue

      // Handle negation patterns
      if (trimmed.startsWith("!")) {
        patterns.push({ pattern: trimmed.slice(1), negated: true })
      } else {
        patterns.push({ pattern: trimmed, negated: false })
      }
    }

    return patterns
  }

  /**
   * Convert gitignore pattern to Opencode wildcard pattern.
   *
   * Opencode's Wildcard module uses simple patterns:
   * - `*` matches any characters (converted to `.*` regex)
   * - `?` matches single character
   *
   * Gitignore semantics we need to handle:
   * - `foo/` matches directory and all contents -> `foo/*`
   * - `*.env` matches anywhere in tree -> `*.env` (already works)
   * - `/foo` matches only at root -> `foo` (rooted)
   * - `foo` matches anywhere -> `*foo*` or just `foo` depending on context
   *
   * Note: Opencode's wildcard `*` already matches any path depth because
   * it's converted to `.*` regex which matches `/` characters.
   */
  export function convertToGlob(pattern: string): string {
    let glob = pattern

    // Directory patterns (ending with /) should match all contents
    if (glob.endsWith("/")) {
      glob = glob.slice(0, -1) + "/*"
    }

    // Patterns starting with / are rooted - remove the leading /
    if (glob.startsWith("/")) {
      glob = glob.slice(1)
    }

    // Remove **/ prefix if present - Opencode's * already matches paths
    if (glob.startsWith("**/")) {
      glob = "*" + glob.slice(3)
    }

    // Replace **/ in the middle with just *
    glob = glob.replace(/\*\*\//g, "*")

    // Replace trailing /** with /*
    if (glob.endsWith("/**")) {
      glob = glob.slice(0, -3) + "/*"
    }

    return glob
  }

  /**
   * Expand a gitignore pattern into one or more Opencode wildcard globs.
   *
   * Per gitignore semantics, patterns without a leading or middle `/` (allowing
   * only an optional trailing `/`) are unanchored and match at both the root
   * and any nested directory. Since Wildcard.match anchors with `^...$`, an
   * unanchored pattern that does not already start with `*` emits both the
   * root-level glob (`foo`) and a nested-path glob (`*\/foo`).
   */
  export function convertToGlobs(pattern: string): string[] {
    const glob = convertToGlob(pattern)
    if (!glob) return []
    const body = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern
    if (!body.includes("/") && !glob.startsWith("*")) {
      return [glob, `*/${glob}`]
    }
    return [glob]
  }

  function setRule(rules: Record<string, ConfigPermission.Action>, glob: string, action: ConfigPermission.Action) {
    // Delete first so re-inserted keys move to the end of property iteration order
    // (Permission.evaluate resolves rules with last-match-wins).
    delete rules[glob]
    rules[glob] = action
  }

  function applySource(rules: Record<string, ConfigPermission.Action>, list: IgnorePattern[]) {
    for (const item of list) {
      if (item.negated) continue
      for (const glob of convertToGlobs(item.pattern)) {
        setRule(rules, glob, "deny")
      }
    }

    for (const item of list) {
      if (!item.negated) continue
      for (const glob of convertToGlobs(item.pattern)) {
        setRule(rules, glob, "allow")
      }
    }
  }

  /**
   * Load patterns from a .kilocodeignore file
   */
  async function loadIgnoreFile(filepath: string, source: "global" | "project"): Promise<IgnorePattern[]> {
    if (!(await fileExists(filepath))) return []

    const content = await Bun.file(filepath).text()
    const parsed = parseIgnoreContent(content)

    return parsed.map((p) => ({
      pattern: p.pattern,
      negated: p.negated,
      source,
    }))
  }

  /**
   * Build permission rules from ignore patterns.
   *
   * Order matters because Permission.evaluate uses last-match-wins:
   * 1. Start with "*": "allow" (default allow)
   * 2. Apply project deny patterns, then project negated (allow) patterns
   * 3. Apply global deny patterns, then global negated (allow) patterns
   *
   * Applying global rules last ensures project `!` negations cannot override
   * global deny rules, while each scope's `!` can still negate its own denies.
   */
  export function buildPermissionRules(patterns: IgnorePattern[]): Record<string, ConfigPermission.Action> {
    const rules: Record<string, ConfigPermission.Action> = {
      "*": "allow", // Default: allow all
    }

    applySource(
      rules,
      patterns.filter((item) => item.source === "project"),
    )
    applySource(
      rules,
      patterns.filter((item) => item.source === "global"),
    )

    return rules
  }

  /**
   * Migrate .kilocodeignore to Opencode permission config
   */
  export async function migrate(options: { projectDir: string; skipGlobalPaths?: boolean }): Promise<MigrationResult> {
    const warnings: string[] = []
    const allPatterns: IgnorePattern[] = []

    // 1. Load global .kilocodeignore (takes precedence over project negations)
    if (!options.skipGlobalPaths) {
      const globalPatterns = await loadIgnoreFile(GLOBAL_KILOCODEIGNORE, "global")
      allPatterns.push(...globalPatterns)

      if (globalPatterns.length > 0) {
        log.debug("loaded global .kilocodeignore", { count: globalPatterns.length })
      }
    }

    // 2. Load project .kilocodeignore
    const projectIgnorePath = path.join(options.projectDir, KILOCODEIGNORE_FILE)
    const projectPatterns = await loadIgnoreFile(projectIgnorePath, "project")
    allPatterns.push(...projectPatterns)

    if (projectPatterns.length > 0) {
      log.debug("loaded project .kilocodeignore", { count: projectPatterns.length })
    }

    // 3. Build permission rules
    if (allPatterns.length === 0) {
      return {
        permission: {},
        warnings,
        patternCount: 0,
      }
    }

    const rules = buildPermissionRules(allPatterns)

    // 4. Create permission config for both read and edit
    const permission: ConfigPermission.Info = {
      read: rules,
      edit: rules,
    }

    return {
      permission,
      warnings,
      patternCount: allPatterns.length,
    }
  }

  /**
   * Load .kilocodeignore and return permission config.
   * Handles all logging internally.
   */
  export async function loadIgnoreConfig(
    projectDir: string,
    skipGlobalPaths?: boolean,
  ): Promise<ConfigPermission.Info> {
    try {
      const result = await migrate({ projectDir, skipGlobalPaths })

      if (result.patternCount > 0) {
        log.info("loaded .kilocodeignore patterns", {
          count: result.patternCount,
        })
      }

      for (const warning of result.warnings) {
        log.warn("ignore migration warning", { warning })
      }

      return result.permission
    } catch (err) {
      log.warn("failed to load .kilocodeignore", { error: err })
      return {}
    }
  }
}
