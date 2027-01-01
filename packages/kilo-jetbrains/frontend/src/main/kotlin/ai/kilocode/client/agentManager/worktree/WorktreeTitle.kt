package ai.kilocode.client.agentManager.worktree

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.rpc.dto.WorktreePrDto

internal object WorktreeTitle {
    fun text(name: String?, path: String, pull: WorktreePrDto? = null): String {
        return pull?.title?.trim()?.takeIf { it.isNotBlank() }
            ?: name?.takeIf { it.isNotBlank() }
            ?: fallback(path)
    }

    fun branchBase(branch: String?, parent: String?): String? {
        val head = branch?.trim().orEmpty()
        val base = parent?.trim().orEmpty()
        if (head.isEmpty() || head == "(detached)" || base.isEmpty()) return null
        return KiloBundle.message("worktree.row.branchBase", head, base)
    }

    fun fallback(path: String): String {
        val value = path.trimEnd('/', '\\')
        return value.substringAfterLast('/').substringAfterLast('\\').takeIf { it.isNotBlank() } ?: value
    }
}
