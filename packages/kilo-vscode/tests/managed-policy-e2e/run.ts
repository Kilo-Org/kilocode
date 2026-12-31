import { resolve } from "node:path"
import { artifactsRoot, helpText, parseArgs } from "./cli"
import { runNative } from "./native"
import { errorExitCode } from "./report"
import { formatList, listScenarios, resolveSelection } from "./selection"

const packageRoot = resolve(import.meta.dir, "../..")
const repositoryRoot = resolve(packageRoot, "../..")

async function main(): Promise<number> {
  const options = { ...parseArgs(process.argv.slice(2)), native: true }
  if (options.help) {
    console.log(helpText())
    return 0
  }
  if (options.list) {
    console.log(formatList(listScenarios(options.selectors)))
    return 0
  }
  const selection = resolveSelection(options.selectors)
  return await runNative({
    options,
    selection,
    outputRoot: artifactsRoot(options),
    packageRoot,
    repositoryRoot,
  })
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`[policy-e2e] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = errorExitCode(error)
  })
