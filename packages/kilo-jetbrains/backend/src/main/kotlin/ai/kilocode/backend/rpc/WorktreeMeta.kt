package ai.kilocode.backend.rpc

import ai.kilocode.log.KiloLog
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.nio.file.Files
import java.nio.file.Path

private val LOG = KiloLog.create(WorktreeMeta::class.java)

internal const val WORKTREE_META_FILE = "kilo-agent-manager-metadata.json"

internal data class WorktreeMeta(val parentBranch: String, val remote: String?, val startRef: String? = null)

internal fun readWorktreeMeta(path: Path, remotes: () -> Set<String>): WorktreeMeta? {
    val file = worktreeGitDir(path)?.resolve(WORKTREE_META_FILE) ?: return null
    if (!Files.isRegularFile(file)) return null
    val obj = runCatching { Json.parseToJsonElement(Files.readString(file)) as? JsonObject }.getOrNull() ?: return null
    var branch = (obj["parentBranch"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    var remote = (obj["remote"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    val start = (obj["startRef"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    if (remote == null) {
        // Older VS Code metadata stored "origin/main" in parentBranch without a remote field.
        // Split only when the prefix is a real remote, so "release/1.0" stays a branch name.
        val slash = branch.indexOf('/')
        if (slash > 0) {
            val prefix = branch.substring(0, slash)
            if (prefix in remotes()) {
                remote = prefix
                branch = branch.substring(slash + 1)
            }
        }
    }
    return WorktreeMeta(branch, remote, start)
}

internal fun worktreeGitDir(path: Path): Path? {
    val dot = path.resolve(".git")
    if (Files.isDirectory(dot)) return dot
    if (!Files.isRegularFile(dot)) return null
    val pointer = runCatching { Files.readString(dot) }.getOrNull() ?: return null
    val target = pointer.lineSequence().firstOrNull { it.startsWith("gitdir:") }
        ?.removePrefix("gitdir:")
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
        ?: return null
    return path.resolve(target).normalize()
}

internal fun writeWorktreeMeta(path: Path, parentBranch: String, remote: String?, startRef: String? = null) {
    val dir = worktreeGitDir(path) ?: return
    val body = buildJsonObject {
        put("parentBranch", parentBranch)
        if (remote != null) put("remote", remote)
        if (startRef != null) put("startRef", startRef)
    }
    runCatching { Files.writeString(dir.resolve(WORKTREE_META_FILE), body.toString()) }
        .onFailure { LOG.warn("worktree metadata write failed: path=$path reason=${it.message}") }
}
