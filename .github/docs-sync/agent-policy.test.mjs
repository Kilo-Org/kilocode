// kilocode_change - new file

/**
 * Guards the declared scope of the headless Kilo CLI passes: the committed
 * policy exists and is what the scripts and the workflow pass, every individual
 * `kilo run` gets a 600 s gateway key minted for that call, no checkout keeps a
 * credential on disk, and the workflow keeps its job split: the agent job holds
 * a read-only repository token and no repository secret, and the publish job,
 * which mints its installation tokens only after the handoff check, holds no
 * repository secret, no write scope of its own and no agent step.
 *
 * Not covered here, by design: the agent job still has the Actions cache write
 * that every job of a run gets, and its entries land in main's cache scope.
 * Workflows on main must not trust cache entries as security state; the
 * workflow's posture comment says so, and a check below keeps that note.
 *
 * Run: node .github/docs-sync/agent-policy.test.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..", "..")
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8")

const { MODE, configContent, env, policy, validateMode } = await import("./agent-policy.mjs")

const workflow = read(".github/workflows/docs-sync.yml")

const failures = []
function check(label, fn) {
  try {
    fn()
    console.log(`ok - ${label}`)
  } catch (err) {
    failures.push(`${label}: ${err.message}`)
    console.error(`not ok - ${label}: ${err.message}`)
  }
}

/** One job block, from its `  <name>:` line to the next job; the selftest job stays out of the checks. */
function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `${name} job not found`)
  const rest = workflow.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

const syncJob = () => job("sync")
const publishJob = () => job("publish")

/** The step blocks of one job, each from its `- name:` line to the next step. */
function steps(jobBlock) {
  return jobBlock.split("\n      - name: ").slice(1)
}

/** One step block of a job (default: sync). */
function step(name, jobBlock = syncJob()) {
  const block = steps(jobBlock).find((b) => b.startsWith(name))
  assert.ok(block, `step "${name}" not found`)
  return block
}

/** The job-level lines above `steps:`. */
function header(jobBlock) {
  return jobBlock.slice(0, jobBlock.indexOf("\n    steps:"))
}

// 1. The policy is data a reviewer can read, with one mode per call site.
check("agent-permissions.json declares both modes", () => {
  const modes = policy().modes
  assert.deepEqual(Object.keys(modes).sort(), ["docs-write", "tools-denied"])
})

check("tools-denied denies every tool except the attachment read", () => {
  assert.deepEqual(policy().modes["tools-denied"].permission, { "*": "deny", read: "allow" })
})

check("docs-write confines edits to markdown docs, nav files and the agent summary file", () => {
  const edit = policy().modes["docs-write"].permission.edit
  const keys = Object.keys(edit)
  assert.equal(keys[0], "*", "the catch-all must come first: permission evaluation takes the last matching rule")
  assert.equal(edit["*"], "deny")
  const allowed = keys.filter((k) => edit[k] === "allow")
  // The exact list, so a new allow fails here. The page entry names `.md`
  // because pages/ also holds the Next.js app modules and API routes.
  assert.deepEqual(
    allowed,
    ["packages/kilo-docs/pages/*.md", "packages/kilo-docs/lib/nav/*", "docs-sync-out/edit-summary-*.json", "edit-summary-*.json"],
    "only markdown docs, navigation files and the agent's own summary file may be written",
  )
})

check("docs-write denies every tool it does not name", () => {
  const permission = policy().modes["docs-write"].permission
  assert.equal(Object.keys(permission)[0], "*", "the catch-all must come first")
  assert.equal(permission["*"], "deny")
})

check("both modes allow read, which the CLI uses for a -f attachment", () => {
  for (const mode of ["tools-denied", "docs-write"]) {
    assert.equal(policy().modes[mode].permission.read, "allow", `${mode} must allow read`)
  }
})

check("docs-write denies bash by default and allows no interpreter", () => {
  const bash = policy().modes["docs-write"].permission.bash
  assert.equal(Object.keys(bash)[0], "*", "the catch-all must come first")
  assert.equal(bash["*"], "deny")
  for (const cmd of ["python3", "python", "node", "bun", "sh", "bash", "env", "docker"]) {
    const rule = Object.entries(bash).find(([pattern]) => pattern === `${cmd} *` || pattern === cmd)
    assert.ok(!rule || rule[1] !== "allow", `${cmd} must not be allowed`)
  }
})

check("docs-write denies git", () => {
  const bash = policy().modes["docs-write"].permission.bash
  assert.equal(bash["git *"], "deny", "git must be denied for the agent")
})

check("docs-write allows no command with a file-writing form it cannot bound", () => {
  const bash = policy().modes["docs-write"].permission.bash
  for (const cmd of ["sed", "uniq", "diff", "sort"]) {
    assert.ok(!(`${cmd} *` in bash), `${cmd} must not be allowed: it can write a file or run a command`)
  }
})

check("docs-write denies the operator blocklist after the allows", () => {
  const bash = policy().modes["docs-write"].permission.bash
  const keys = Object.keys(bash)
  for (const operator of ["*>*", "*$(*", "*`*", "*<(*"]) {
    assert.ok(keys.includes(operator), `operator rule ${operator} missing`)
    assert.equal(bash[operator], "deny")
    const firstAllow = keys.findIndex((k) => bash[k] === "allow")
    assert.ok(keys.indexOf(operator) > firstAllow, `${operator} must come after the allows (last match wins)`)
  }
})

check("docs-write denies every find form that runs a command", () => {
  const bash = policy().modes["docs-write"].permission.bash
  const keys = Object.keys(bash)
  const allow = keys.indexOf("find *")
  assert.ok(allow > -1, "the find * allow rule missing")
  for (const rule of ["find *-delete*", "find *-exec*", "find *-execdir*", "find *-fprint*", "find *-fprintf*", "find *-fls*", "find *-ok*"]) {
    assert.ok(keys.includes(rule), `${rule} missing`)
    assert.equal(bash[rule], "deny", `${rule} must be deny`)
    assert.ok(keys.indexOf(rule) > allow, `${rule} must come after the find * allow, because the last match wins`)
  }
})

check("docs-write keeps the docs build and test commands", () => {
  const bash = policy().modes["docs-write"].permission.bash
  for (const cmd of [
    "bun run --filter @kilocode/kilo-docs build",
    "bun run --filter @kilocode/kilo-docs test",
    "bun run --filter @kilocode/kilo-docs typecheck",
  ]) {
    assert.equal(bash[cmd], "allow", `${cmd} must be allowed`)
  }
})

// 2. The exported config is what the CLI reads, and it preserves a caller's
//    provider settings instead of replacing them.
// The second argument must be an explicit empty string: the default parameter
// would read the ambient KILO_CONFIG_CONTENT, and this check must not depend on
// the environment it runs in.
check("configContent returns the mode's permission map as JSON", () => {
  const cfg = JSON.parse(configContent(MODE.docsWrite, ""))
  assert.deepEqual(cfg.permission, policy().modes["docs-write"].permission)
})

check("env withholds credentials and the git credential helper", () => {
  // The filter is by name shape, so this pins both the fixed key of a step's own
  // git call and a credential-shaped key from a step that does not exist yet.
  const base = {
    GH_TOKEN: "gh-token-value",
    GITHUB_TOKEN: "github-token-value",
    CLOUD_REPO_TOKEN: "cloud-value",
    SOME_BUILD_TOKEN: "build-token-value",
    AWS_SECRET_ACCESS_KEY: "aws-value",
    NPM_TOKEN: "npm-value",
    DEPLOY_PASSWORD: "deploy-value",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "/tmp/helper.sh",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example.test/issuer?audience=sts",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-request-token-value",
    KILO_API_KEY: "kilo-key-value",
    KILO_ORG_ID: "org-value",
    PATH: "/usr/bin:/bin",
    UNRELATED: "keep-me",
  }
  const child = env(MODE.toolsDenied, base)
  const withheld = [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "CLOUD_REPO_TOKEN",
    "SOME_BUILD_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "NPM_TOKEN",
    "DEPLOY_PASSWORD",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
    "ACTIONS_ID_TOKEN_REQUEST_URL",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  ]
  for (const name of withheld) assert.equal(child[name], undefined, `${name} must not reach the child`)
  assert.equal(child.KILO_API_KEY, "kilo-key-value", "the CLI authenticates with the gateway key")
  assert.equal(child.KILO_ORG_ID, "org-value")
  assert.equal(child.PATH, "/usr/bin:/bin", "a non-credential name must survive the filter")
  assert.equal(child.UNRELATED, "keep-me")
  assert.ok(child.KILO_CONFIG_CONTENT, "the child needs the mode's config")
  assert.deepEqual(JSON.parse(child.KILO_CONFIG_CONTENT).permission, policy().modes["tools-denied"].permission)
})

check("configContent merges over an existing KILO_CONFIG_CONTENT", () => {
  const base = JSON.stringify({ provider: { test: { npm: "@ai-sdk/openai-compatible" } } })
  const cfg = JSON.parse(configContent(MODE.toolsDenied, base))
  assert.ok(cfg.provider.test, "existing provider config must survive")
  assert.deepEqual(cfg.permission, { "*": "deny", read: "allow" })
})

// A base may carry provider settings, and the mode still owns every rule: a
// base rule would land before the catch-all, where evaluation never reaches it,
// and a base value the CLI rejects would drop the whole config.
check("the emitted permission map is the mode's, whatever the base holds", () => {
  const base = JSON.stringify({
    provider: { test: { npm: "@ai-sdk/openai-compatible" } },
    permission: { read: "deny", webfetch: 5, bash: { "*": "allow" } },
  })
  for (const mode of [MODE.docsWrite, MODE.toolsDenied]) {
    const cfg = JSON.parse(configContent(mode, base))
    assert.deepEqual(cfg.permission, policy().modes[mode].permission, `${mode} must own its permission map`)
    assert.equal(Object.keys(cfg.permission)[0], "*", `${mode} must keep the catch-all first`)
    assert.ok(cfg.provider.test, `${mode} must keep the caller's provider settings`)
    validateMode(mode, { permission: cfg.permission })
  }
})

check("configContent rejects an unknown mode", () => {
  assert.throws(() => configContent("nope"), /unknown agent policy mode/)
})

// 2b. Each mode must state a usable rule map, so a run always carries the
//     scope its mode declares.
check("validateMode accepts both committed modes", () => {
  for (const mode of [MODE.toolsDenied, MODE.docsWrite]) {
    validateMode(mode, policy().modes[mode])
  }
})

check("validateMode rejects a mode without the leading catch-all deny", () => {
  assert.throws(() => validateMode("x", { permission: { read: "allow" } }), /first rule must be "\*": "deny"/)
  assert.throws(
    () => validateMode("x", { permission: { "*": "allow", read: "allow" } }),
    /first rule must be "\*": "deny"/,
  )
})

check("validateMode rejects an invalid action value", () => {
  assert.throws(() => validateMode("x", { permission: { "*": "deny", edit: "permit" } }), /rule "edit" must be/)
  assert.throws(
    () => validateMode("x", { permission: { "*": "deny", edit: { "*": "deny", "docs/*.md": "write" } } }),
    /rule "edit" pattern "docs\/\*\.md" must be/,
  )
  assert.throws(() => validateMode("x", { permission: { "*": "deny", read: 5 } }), /rule "read" must be/)
})

// A headless run has no one to answer an ask, so a mode that leaves one would
// fail at that tool call instead of before the model starts. The validator is
// where that guarantee is kept, for a whole rule and for one pattern.
check("validateMode rejects an ask, at a rule and at a pattern", () => {
  assert.throws(
    () => validateMode("x", { permission: { "*": "deny", bash: "ask" } }),
    /rule "bash" must be allow, deny, null/,
  )
  assert.throws(
    () => validateMode("x", { permission: { "*": "deny", bash: { "*": "deny", "ls *": "ask" } } }),
    /rule "bash" pattern "ls \*" must be allow, deny or null/,
  )
})

check("validateMode rejects a non-object permission map", () => {
  assert.throws(() => validateMode("x", {}), /permission must be an object/)
  assert.throws(() => validateMode("x", { permission: "deny" }), /permission must be an object/)
  assert.throws(() => validateMode("x", { permission: [] }), /permission must be an object/)
  assert.throws(() => validateMode("x", undefined), /no mode entry/)
})

check("configContent validates the mode before it merges", () => {
  const src = read(".github/docs-sync/agent-policy.mjs")
  const call = src.lastIndexOf("validateMode(mode, entry)")
  assert.ok(call >= 0, "configContent must call validateMode, so env and the CLI entry point fail too")
  assert.ok(call > src.indexOf("unknown agent policy mode"), "the unknown-mode error must stay the first rejection")
  assert.ok(call < src.indexOf("merged.permission"), "validation must run before the merge")
})

// 3. Every kilo call site names a mode, and none passes --auto.
check("runKilo requires a mode", () => {
  assert.match(read(".github/docs-sync/lib.mjs"), /if \(!mode\) throw new Error\(`runKilo: mode is required/)
})

for (const file of ["triage.mjs", "edit.mjs", "learn.mjs"]) {
  check(`${file} names its policy mode`, () => {
    assert.match(read(`.github/docs-sync/${file}`), /mode: MODE\.(docsWrite|toolsDenied)/)
  })
  check(`${file} never passes --auto`, () => {
    const src = read(`.github/docs-sync/${file}`)
    assert.ok(!/"--auto"/.test(src), `${file} must not pass --auto`)
  })
}

check("the fix step runs kilo without --auto and with the policy", () => {
  const block = step("Fix verify failures")
  assert.ok(block.includes("agent-policy.mjs docs-write"), "fix step must export the docs-write policy")
  assert.ok(!/\s--auto\b/.test(block), "fix step must not pass --auto")
})

check("the fix step requires a built policy before it runs", () => {
  const block = step("Fix verify failures")
  // Build the policy into a variable of its own, so its result is visible
  // before `kilo run` starts.
  assert.match(
    block,
    /if ! \w+="\$\(node \.github\/docs-sync\/agent-policy\.mjs docs-write\)" \|\| \[ -z "\$\w+" \]; then/,
    "the fix step must assign the policy to a variable and check the assignment",
  )
  assert.match(block, /^\s+exit 1$/m, "the check must stop the step")
  const guard = block.search(/if ! \w+="\$\(node \.github\/docs-sync\/agent-policy\.mjs docs-write\)"/)
  const kilo = block.indexOf("kilo run")
  assert.ok(
    guard >= 0 && kilo > guard,
    "`kilo run` must come after the check, so the pass always carries its policy",
  )
  // The policy variable, not a second inline substitution, is what the CLI gets,
  // behind the 540 s cap that keeps one mint inside its 600 s lifetime.
  assert.match(
    block,
    /KILO_CONFIG_CONTENT="\$\w+" \\\n\s+timeout 540 env -u ACTIONS_ID_TOKEN_REQUEST_URL -u ACTIONS_ID_TOKEN_REQUEST_TOKEN \\\n\s+kilo run/,
    "kilo run must read KILO_CONFIG_CONTENT from the guarded variable",
  )
  assert.ok(
    block.includes('--variant "$DOCS_SYNC_VARIANT"') && block.includes("-f docs-sync-out/verify.log"),
    "the step keeps --variant and the verify.log attachment",
  )
  assert.match(block, /\| node \.github\/docs-sync\/redact-stream\.mjs/, "the step keeps the redaction filter")
  assert.match(
    block,
    /tee -a docs-sync-out\/edit-log\.txt[\s\S]*\|\| echo "::warning::/,
    "the redaction + tee pipeline keeps its || echo warning guard",
  )
})

check("the re-verify step is bounded", () => {
  assert.match(
    step("Re-verify docs after the fix pass"),
    /^        timeout-minutes: 10$/m,
    "the rebuild must not run to the job timeout",
  )
})

check("the edit pass pipes the CLI stream through the redaction filter", () => {
  assert.match(
    step("Update docs"),
    /node \.github\/docs-sync\/edit\.mjs \| node \.github\/docs-sync\/redact-stream\.mjs/,
    "the streamed CLI output must pass the same filter the fix step uses",
  )
})

// 4. Gateway credentials: the trusted Node runner mints one 600 s key per
//    individual `kilo run` (lib.mjs, covered by lib.test.mjs), so multi-chunk
//    walks never outlive a key. The fix step runs the CLI inline and gets the
//    same treatment: a mint step immediately before it, a 540 s cap, and the
//    OIDC request stripped from the child. No repository secret exists.
const payerOrg = "9d278969-5453-4ae3-a51f-a8d2274a7b56"
const nodeSteps = ["Learn from maintainer corrections", "Triage merged PRs", "Update docs"]
const gatewaySteps = [...nodeSteps, "Fix verify failures"]

check("no gateway credential sits at job level", () => {
  for (const block of [syncJob(), publishJob()]) {
    for (const key of ["KILO_API_KEY", "KILO_ORG_ID"]) {
      assert.ok(!new RegExp(`^\\s+${key}:`, "m").test(header(block)), `${key} must not be job-level`)
    }
  }
})

check("the Node-driven passes mint per invocation instead of carrying a static key", () => {
  for (const name of nodeSteps) {
    assert.ok(!/^\s+KILO_API_KEY:/m.test(step(name)), `${name} must let lib.mjs mint one key per kilo run`)
  }
})

check("the inline fix pass mints right before it runs", () => {
  const blocks = steps(syncJob())
  const at = blocks.findIndex((b) => b.startsWith("Fix verify failures"))
  assert.ok(at > 0, "Fix verify failures step not found")
  const mintBlock = blocks[at - 1]
  assert.ok(mintBlock.startsWith("Mint the gateway token for the fix pass"), "the mint step must come immediately before")
  assert.match(mintBlock, /^ {8}id: mint-fix$/m)
  assert.match(mintBlock, /^ {8}run: bash \.github\/scripts\/mint-ci-inference-token\.sh$/m)
  assert.ok(
    step("Fix verify failures").includes("KILO_API_KEY: ${{ steps.mint-fix.outputs.token }}"),
    "the fix step must use the fresh mint",
  )
})

check("every CLI step pins the Kilo payer organization", () => {
  for (const name of gatewaySteps) {
    assert.ok(step(name).includes(`KILO_ORG_ID: ${payerOrg}`), `${name} must pin the Kilo payer organization`)
  }
})

check("no non-CLI step carries a gateway credential", () => {
  for (const block of [...steps(syncJob()), ...steps(publishJob())]) {
    const name = block.split("\n")[0]
    if (gatewaySteps.some((n) => name.startsWith(n))) continue
    assert.ok(
      !/^\s+(?:KILO_API_KEY|KILO_ORG_ID):/m.test(block),
      `step "${name}" must not carry a gateway credential`,
    )
  }
})

check("no docs-sync step reads a PostHog secret", () => {
  assert.doesNotMatch(workflow, /secrets\.POSTHOG/, "the docs check builds are never published and need no analytics key")
})

// 5. No git credential is left in a worktree, and the one step that pushes
//    carries the token only in its own environment.
for (const [label, block] of [
  ["sync", syncJob],
  ["publish", publishJob],
]) {
  check(`the ${label} checkout does not persist credentials`, () => {
    assert.match(step("Checkout repository", block()), /persist-credentials: false/, "checkout must not persist the token")
  })
}

check("the upsert step publishes with the committer installation token", () => {
  const block = step("Upsert rolling PR", publishJob())
  assert.ok(
    block.includes("GH_TOKEN: ${{ steps.committer.outputs.token }}"),
    "the upsert step must use the Kilo Maintainer installation token",
  )
  assert.ok(!block.includes("GIT_CONFIG_"), "setup-git-committer already registered the credential helper")
  assert.ok(
    block.includes("CLOUD_REPO_TOKEN: ${{ steps.cloud.outputs.token }}"),
    "reviewer ranking must use the metadata-read cloud token",
  )
})

check("setup-git-committer mints the write token for this repository only", () => {
  const block = step("Setup Git Committer", publishJob())
  assert.match(block, /kilo-maintainer-app-secret: \$\{\{ steps\.creds\.outputs\.KILOCODE_MAINTAINER_APP_KEY \}\}/)
  assert.match(block, /^ {10}repositories: kilocode$/m)
  assert.match(block, /permission-contents: write/)
  assert.match(block, /permission-pull-requests: write/)
  assert.ok(!block.includes("permission-workflows"), "the token must not carry the workflows permission")
})

// 6. The agent job holds no write scope and no secret beyond the gateway
//    credentials; the publish job mints its installation tokens after the
//    handoff check and runs no step that executes the agent or anything the
//    agent produced.
const PUBLISH_SCRIPTS = [".github/docs-sync/handoff.mjs", ".github/docs-sync/upsert-pr.mjs"]

/** `<scope>: <access>` pairs of a job's `permissions:` block. */
function permissions(block) {
  const lines = header(block).split("\n")
  const start = lines.findIndex((l) => l === "    permissions:")
  assert.ok(start >= 0, "the job must declare its own permissions")
  const out = {}
  for (const line of lines.slice(start + 1)) {
    const m = line.match(/^ {6}([a-z-]+): (\w+)/)
    if (!m) break
    out[m[1]] = m[2]
  }
  return out
}

check("the workflow grants no permission at workflow level", () => {
  assert.match(workflow, /^permissions: \{\}/m, "every job must declare its own permissions")
})

check("the agent job runs in environment agent", () => {
  assert.match(header(syncJob()), /^ {4}environment: agent$/m)
})

check("the agent job's token has no repository write scope", () => {
  const perms = permissions(syncJob())
  assert.equal(perms.contents, "read", "the agent job reads the repository")
  for (const [scope, access] of Object.entries(perms)) {
    assert.equal(access, scope === "id-token" ? "write" : "read", `the agent job must hold only read on ${scope}`)
  }
  assert.equal(perms["id-token"], "write", "the per-step mint needs a GitHub OIDC token")
})

check("the agent job reads no repository secret", () => {
  assert.ok(!syncJob().includes("secrets."), "the gateway key comes from the STS mint, not a repository secret")
})

check("the agent job has no git credential and makes no GitHub write", () => {
  const block = syncJob()
  assert.ok(!block.includes("docs-sync-credential"), "the agent job must not install the git credential helper")
  assert.ok(!block.includes("GIT_CONFIG_"), "the agent job must not configure git credentials")
  assert.ok(!block.includes("upsert-pr.mjs"), "the agent job must not publish")
})

check("the publish job runs in environment automation after the agent job", () => {
  const head = header(publishJob())
  assert.match(head, /^ {4}needs: sync$/m)
  assert.match(head, /^ {4}environment: automation$/m)
  assert.deepEqual(
    permissions(publishJob()),
    { contents: "read", "id-token": "write" },
    "publish holds only the read scope the checkout needs and the OIDC it exchanges for the app key",
  )
})

check("the publish job holds no agent-run step", () => {
  const forbidden = [
    [/\bkilo run\b/, "runs the Kilo CLI"],
    [/install -g|@kilocode\/cli/, "installs the Kilo CLI"],
    [/agent-policy\.mjs/, "builds an agent policy"],
    [/(edit|triage|learn|collect|prepare-branch|filter-worthy)\.mjs/, "runs an agent-job script"],
    [/\bbun\b|setup-bun/, "runs bun"],
    [/\b(npm|npx|pnpm|yarn)\b/, "runs a package manager"],
    [/@kilocode\/kilo-docs/, "builds the docs"],
  ]
  for (const block of steps(publishJob())) {
    const name = block.split("\n")[0]
    for (const [re, what] of forbidden) assert.ok(!re.test(block), `publish step "${name}" ${what}`)
  }
  const scripts = [...publishJob().matchAll(/\bnode (\S+)/g)].map((m) => m[1])
  assert.deepEqual([...new Set(scripts)].sort(), PUBLISH_SCRIPTS, "publish runs only the handoff check and the upsert")
  for (const m of publishJob().matchAll(/^\s+uses: (\S+)/gm)) {
    assert.match(
      m[1],
      /^(?:\.\/[^@\s]+|[^@\s]+@[0-9a-f]{40})$/,
      `publish action ${m[1]} must be a local action or pinned to a commit`,
    )
  }
})

check("the publish job checks the handoff before any step holds a credential", () => {
  const blocks = steps(publishJob())
  const checkIdx = blocks.findIndex((b) => b.startsWith("Check the handoff"))
  assert.ok(checkIdx >= 0, "the publish job must check the handoff")
  const credIdx = blocks.findIndex((b) =>
    /KILOCODE_MAINTAINER_APP_KEY|steps\.committer\.outputs|steps\.cloud\.outputs|secrets\.|github\.token/.test(b),
  )
  assert.ok(credIdx > checkIdx, "no step before the check may hold a credential")
  assert.match(blocks[checkIdx], /node \.github\/docs-sync\/handoff\.mjs check/)
  assert.match(step("Download the handoff", publishJob()), /path: \$\{\{ runner\.temp \}\}\/docs-sync-handoff/)
  assert.match(step("Upload the handoff"), /name: docs-sync-handoff/)
  assert.match(step("Download the handoff", publishJob()), /name: docs-sync-handoff/)
})

check("the publish steps read the agent job's values only through the check", () => {
  for (const block of steps(publishJob())) {
    assert.ok(!block.includes("needs.sync"), `publish step "${block.split("\n")[0]}" must not read needs.sync`)
  }
  const upsert = step("Upsert rolling PR", publishJob())
  for (const key of [
    "HAS_EDITS",
    "INTEGRATION_SHA",
    "BASE_MAIN",
    "DURABLE_BASE",
    "LEARNED_THROUGH",
    "MARKER_PATCH",
    "MARKER_PRS",
    "PROCESSED_THROUGH",
    "BRANCH",
  ]) {
    assert.match(upsert, new RegExp(`${key}: \\$\\{\\{ steps\\.check\\.outputs\\.\\w+ \\}\\}`), `${key} must come from the check`)
  }
})

check("the posture comment records the agent job's cache scope", () => {
  assert.match(workflow, /^# Residual: `sync` still has the Actions cache write/m)
  assert.match(workflow, /^# trust cache entries as security state/m)
})

check("the publish job takes its credentials from STS, not a repository secret", () => {
  assert.ok(!workflow.includes("CROSS_REPO_ACCESS_TOKEN"), "the classic PAT secret must be gone")
  assert.ok(!publishJob().includes("secrets."), "publish must not read a repository secret")
  const creds = step("Read the STS bundle", publishJob())
  assert.match(creds, /uses: \.\/\.github\/actions\/kilo-credentials/)
  assert.match(creds, /^ {10}workload: ci-kilocode-app-key$/m)
  assert.match(creds, /^ {10}secrets: KILOCODE_MAINTAINER_APP_KEY$/m)
})

check("the cloud token is metadata read on Kilo-Org/cloud, minted only when docs changed, and optional", () => {
  const block = step("Mint the Kilo-Org/cloud token", publishJob())
  assert.match(block, /private-key: \$\{\{ steps\.creds\.outputs\.KILOCODE_MAINTAINER_APP_KEY \}\}/)
  assert.match(block, /^ {10}repositories: cloud$/m)
  assert.match(block, /^ {10}permission-metadata: read$/m)
  assert.match(block, /^ {8}if: steps\.check\.outputs\.has_edits == 'true'$/m)
  // Ranking only: a refused mint must not stop the durability push or the
  // surface PRs, which fall back to the fixed reviewers on an empty token.
  assert.match(block, /^ {8}continue-on-error: true$/m, "a refused cloud mint must not fail the publish job")
  for (const other of steps(publishJob())) {
    if (other === block) continue
    const name = other.split("\n")[0]
    assert.ok(!/continue-on-error/.test(other), `publish step "${name}" must fail the job when it fails`)
    assert.ok(!/^ {8}if: .*steps\.cloud\./m.test(other), `publish step "${name}" must not depend on the cloud mint`)
  }
  assert.ok(!/^ {8}if:/m.test(step("Upsert rolling PR", publishJob())), "the upsert runs whatever the cloud mint did")
})

check("the writer credentials are read only when the checked handoff writes", () => {
  const blocks = steps(publishJob())
  const checkIdx = blocks.findIndex((b) => b.startsWith("Check the handoff"))
  for (const name of ["Read the STS bundle", "Setup Git Committer"]) {
    const idx = blocks.findIndex((b) => b.startsWith(name))
    assert.ok(idx > checkIdx, `"${name}" must run after the handoff check`)
    assert.match(
      blocks[idx],
      /^ {8}if: steps\.check\.outputs\.writes == 'true'$/m,
      `"${name}" must be skipped for a report-only handoff`,
    )
  }
  // The upsert step itself runs for the report: on that path it gets no token
  // and upsert-pr.mjs makes no GitHub call.
  const upsert = step("Upsert rolling PR", publishJob())
  assert.match(upsert, /GH_TOKEN: \$\{\{ steps\.committer\.outputs\.token \}\}/, "the writer token is never downgraded")
})

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log("\nagent-policy: all checks passed")
