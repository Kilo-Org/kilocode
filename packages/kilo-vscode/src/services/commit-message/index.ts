import * as vscode from "vscode"
import type { KiloConnectionService } from "../cli-backend/connection-service"
import { getErrorMessage } from "../../kilo-provider-utils"
import { getCommitMessageLanguage } from "../i18n"

let lastGeneratedMessage: string | undefined
let lastWorkspacePath: string | undefined

interface GitRepository {
  inputBox: { value: string }
  rootUri: vscode.Uri
}

interface GitAPI {
  repositories: GitRepository[]
}

interface GitExtensionExports {
  getAPI(version: number): GitAPI
}

function findRepository(repositories: GitRepository[], arg?: vscode.SourceControl): GitRepository | undefined {
  if (!repositories.length) return undefined
  if (arg?.rootUri) {
    const target = arg.rootUri.fsPath
    const match = repositories.find((r) => r.rootUri.fsPath === target)
    if (match) return match
  }
  return repositories[0]
}

export function registerCommitMessageService(
  context: vscode.ExtensionContext,
  connectionService: KiloConnectionService,
  getModel?: () => { providerID: string; modelID: string } | undefined,
): vscode.Disposable[] {
  const command = vscode.commands.registerCommand(
    "kilo-code.new.generateCommitMessage",
    async (arg?: vscode.SourceControl) => {
      const extension = vscode.extensions.getExtension<GitExtensionExports>("vscode.git")
      if (!extension) {
        vscode.window.showErrorMessage("Git extension not found")
        return
      }

      if (!extension.isActive) {
        await extension.activate()
      }

      const git = extension.exports?.getAPI(1)
      const repository = findRepository(git?.repositories ?? [], arg)
      if (!repository) {
        vscode.window.showErrorMessage("No Git repository found")
        return
      }

      const path = repository.rootUri.fsPath

      let client
      try {
        client = await connectionService.getClientAsync(path)
      } catch (err) {
        console.error("[Kilo New] Failed to connect to Kilo backend:", err)
        vscode.window.showErrorMessage("Failed to connect to Kilo backend. Please try again.")
        return
      }

      const previousMessage = lastWorkspacePath === path ? lastGeneratedMessage : undefined

      let userCancelled = false
      let timedOut = false
      const controller = new AbortController()

      await vscode.window
        .withProgress(
          {
            location: vscode.ProgressLocation.SourceControl,
            title: "Generating commit message...",
            cancellable: true,
          },
          async (_progress, token) => {
            // Wire VS Code cancellation to abort the HTTP request
            token.onCancellationRequested(() => {
              userCancelled = true
              controller.abort()
            })

            // Client-side safety timeout (35s) — slightly longer than the
            // server-side 30s timeout so the server can respond with a proper
            // error first, but still ensures the spinner never hangs forever.
            const timeout = 35_000
            const timer = setTimeout(() => {
              timedOut = true
              controller.abort()
            }, timeout)

            try {
              const active = getModel?.()
              const { data } = await client.commitMessage.generate(
                {
                  path,
                  selectedFiles: undefined,
                  previousMessage,
                  language: getCommitMessageLanguage(vscode),
                  ...(active ? { providerID: active.providerID, modelID: active.modelID } : {}),
                },
                { throwOnError: true, signal: controller.signal },
              )
              const message = data.message
              repository.inputBox.value = message
              lastGeneratedMessage = message
              lastWorkspacePath = path
              console.log("[Kilo New] Commit message generated successfully")
            } finally {
              clearTimeout(timer)
            }
          },
        )
        .then(undefined, (error: unknown) => {
          if (userCancelled) {
            console.log("[Kilo New] Commit message generation was cancelled by user")
            return
          }
          if (timedOut) {
            console.log("[Kilo New] Commit message generation timed out")
            vscode.window.showErrorMessage("Commit message generation timed out. Please try again.")
            return
          }
          const msg = getErrorMessage(error)
          console.error("[Kilo New] Failed to generate commit message:", msg)
          vscode.window.showErrorMessage(msg || "Failed to generate commit message. Please try again.")
        })
    },
  )

  context.subscriptions.push(command)
  return [command]
}
