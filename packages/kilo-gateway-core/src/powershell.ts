export * as PowerShellAliases from "./powershell.js"

export type Edition = "desktop" | "windows" | "unix"

// PowerShell InitialSessionState.BuiltInAliases and the stock Management and Utility modules. Never consult a
// member's session to authorize a command: aliases defined in a profile are outside the cooperative boundary.
function index(edition: Edition) {
  const windows = edition !== "unix"
  const desktop = edition === "desktop"
  const commands = new Map<string, readonly string[]>()

  function add(module: string, groups: string[], exported = false) {
    for (const group of groups) {
      const names = group.split(" ")
      // Only the owning module qualifies a cmdlet. Initial-session aliases like gci aren't exported by that
      // module, unlike e.g. gcb. Every spelling resolves to the same set, so a rule naming the module-qualified
      // cmdlet also covers the aliases that run it.
      const qualified = module ? (exported ? names : names.slice(0, 1)) : []
      const all = [...names, ...qualified.map((name) => `microsoft.powershell.${module}\\${name}`)]
      for (const name of names) commands.set(name, all)
      for (const name of qualified) commands.set(`microsoft.powershell.${module}\\${name}`, all)
    }
  }

  add("core", [
    "clear-history clhy",
    "enter-pssession etsn",
    "exit-pssession exsn",
    "foreach-object foreach %",
    "get-command gcm",
    "get-help",
    "get-history ghy h history",
    "get-job gjb",
    "get-module gmo",
    "get-pssession gsn",
    "import-module ipmo",
    "invoke-command icm",
    "invoke-history ihy r",
    "new-module nmo",
    "new-pssession nsn",
    "out-host oh",
    "receive-job rcjb",
    "receive-pssession rcsn",
    "remove-job rjb",
    "remove-module rmo",
    "remove-pssession rsn",
    "start-job sajb",
    "stop-job spjb",
    "wait-job wjb",
    "where-object where ?",
  ])
  add("management", [
    windows ? "add-content ac" : "add-content",
    "clear-content clc",
    "clear-item cli",
    "clear-itemproperty clp",
    "convert-path cvpa",
    windows ? "copy-item cpi copy cp" : "copy-item cpi copy",
    windows ? "get-childitem gci dir ls" : "get-childitem gci dir",
    windows ? "get-content gc type cat" : "get-content gc type",
    "get-item gi",
    "get-itemproperty gp",
    "get-itempropertyvalue gpv",
    "get-location gl pwd",
    windows ? "get-process gps ps" : "get-process gps",
    "get-psdrive gdr",
    "invoke-item ii",
    windows ? "move-item mi move mv" : "move-item mi move",
    "move-itemproperty mp",
    "new-item ni",
    windows ? "new-psdrive ndr mount" : "new-psdrive ndr",
    "pop-location popd",
    "push-location pushd",
    windows ? "remove-item ri del erase rd rm rmdir" : "remove-item ri del erase rd",
    "remove-itemproperty rp",
    "remove-psdrive rdr",
    "rename-item rni ren",
    "rename-itemproperty rnp",
    "resolve-path rvpa",
    desktop ? "set-content sc" : "set-content",
    "set-item si",
    "set-itemproperty sp",
    "set-location sl cd chdir",
    windows ? "start-process saps start" : "start-process saps",
    windows ? "stop-process spps kill" : "stop-process spps",
    "test-path",
  ])
  add("utility", [
    "clear-variable clv",
    "disable-psbreakpoint dbp",
    "enable-psbreakpoint ebp",
    "export-alias epal",
    "export-csv epcsv",
    "format-custom fc",
    "format-list fl",
    "format-table ft",
    "format-wide fw",
    "get-alias gal",
    "get-member gm",
    "get-psbreakpoint gbp",
    "get-pscallstack gcs",
    "get-unique gu",
    "get-variable gv",
    "group-object group",
    "import-alias ipal",
    "import-csv ipcsv",
    "invoke-expression iex",
    "invoke-restmethod irm",
    desktop ? "invoke-webrequest iwr curl wget" : "invoke-webrequest iwr",
    "measure-object measure",
    "new-alias nal",
    "new-variable nv",
    "remove-psbreakpoint rbp",
    "remove-variable rv",
    "select-object select",
    "select-string sls",
    "set-alias sal",
    "set-psbreakpoint sbp",
    "set-variable sv set",
    "write-host",
    windows ? "write-output echo write" : "write-output echo",
  ])
  add("management", ["get-clipboard gcb", "get-timezone gtz", "set-clipboard scb"], true)
  add("utility", ["format-hex fhx"], true)
  add("", [windows ? "clear-host cls clear" : "clear-host cls"])
  // Aliases targeting applications are one-way: invoking the executable
  // explicitly must not pick up a rule that only names its alias.
  if (!windows) commands.set("md", ["mkdir", "md"])
  if (windows) {
    add("", ["help man", "mkdir md"])
    add("core", ["connect-pssession cnsn", "disconnect-pssession dnsn"])
    add("management", ["get-computerinfo gin", "set-timezone stz"], true)
    add("management", ["copy-itemproperty cpp", "get-service gsv", "start-service sasv", "stop-service spsv"])
    add("utility", [
      "compare-object compare diff",
      "out-gridview ogv",
      "show-command shcm",
      "sort-object sort",
      "start-sleep sleep",
      "tee-object tee",
    ])
  }
  if (!desktop) add("utility", ["get-error gerr"])
  if (desktop) {
    commands.set("ise", ["powershell_ise.exe", "ise"])
    add("core", [
      "add-pssnapin asnp",
      "get-pssnapin gsnp",
      "new-pssessionconfigurationfile npssc",
      "remove-pssnapin rsnp",
      "resume-job rujb",
      "suspend-job sujb",
    ])
    add("management", ["get-wmiobject gwmi", "invoke-wmimethod iwmi", "remove-wmiobject rwmi", "set-wmiinstance swmi"])
    add("utility", ["convertfrom-string cfs"], true)
    add("utility", ["export-pssession epsn", "import-pssession ipsn", "out-printer lp", "trace-command trcm"])
  }
  return commands
}

const builtins = { desktop: index("desktop"), windows: index("windows"), unix: index("unix") }

/** The stock spellings (canonical cmdlet first) a PowerShell command name resolves through in `edition`. */
export function spellings(name: string, edition: Edition) {
  return builtins[edition].get(name.toLowerCase())
}

/** The command text, unquoted command name, and argument suffix for a PowerShell command resource. */
export type Invocation = {
  readonly text: string
  readonly name: string
  readonly args: string
}

function skipSpace(input: string, from: number) {
  let index = from
  while (index < input.length && /\s/.test(input[index]!)) index++
  return index
}

function operator(input: string, from: number) {
  const char = input[from]
  if (char === "&") return from + 1
  if (char === "." && /\s/.test(input[from + 1] ?? "")) return from + 1
  return from
}

function quoted(input: string, from: number) {
  const quote = input[from]!
  let index = from + 1
  let value = ""
  while (index < input.length) {
    const char = input[index]!
    if (quote === '"' && char === "`" && index + 1 < input.length) {
      value += input[index + 1]
      index += 2
      continue
    }
    if (char === quote) {
      if (input[index + 1] === quote) {
        value += quote
        index += 2
        continue
      }
      index++
      break
    }
    value += char
    index++
  }
  return { value, end: index }
}

function token(input: string, from: number) {
  let index = from
  let value = ""
  while (index < input.length && !/\s/.test(input[index]!)) {
    const char = input[index]!
    if (char === "`" && index + 1 < input.length) {
      value += input[index + 1]
      index += 2
      continue
    }
    value += char
    index++
  }
  return { value, end: index }
}

function unescaped(input: string) {
  let value = ""
  let single = false
  for (let index = 0; index < input.length; index++) {
    const char = input[index]!
    if (char === "'") {
      single = !single
      value += char
      continue
    }
    if (!single && char === "`" && index + 1 < input.length) {
      value += input[index + 1]
      index++
      continue
    }
    value += char
  }
  return value
}

/**
 * Strips a leading call (`&`) or dot-source (`.`) operator, the quoting around the command name, and unquoted
 * backtick escapes, so rules match the command that runs rather than its syntax.
 */
export function invocation(resource: string): Invocation {
  const after = skipSpace(resource, operator(resource, skipSpace(resource, 0)))
  const quote = resource[after]
  if (quote !== "'" && quote !== '"') {
    const name = token(resource, after)
    const args = unescaped(resource.slice(name.end))
    return { text: name.value + args, name: name.value, args }
  }
  const parsed = quoted(resource, after)
  if (parsed.value === "") return { text: resource.slice(after), name: "", args: resource.slice(after) }
  const args = unescaped(resource.slice(parsed.end))
  return { text: parsed.value + args, name: parsed.value, args }
}
