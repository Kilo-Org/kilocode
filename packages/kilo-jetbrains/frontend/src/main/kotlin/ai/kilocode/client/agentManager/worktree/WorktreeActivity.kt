package ai.kilocode.client.agentManager.worktree

import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.client.session.toKind
import ai.kilocode.rpc.dto.SessionActivityDto
import ai.kilocode.rpc.dto.SessionActivityKindDto

internal fun aggregateWorktreeActivity(
    activity: Map<String, SessionActivityDto>,
): Map<String, SessionActivityKind> = activity.values
    .filter { it.kind != SessionActivityKindDto.ERROR || it.parentID == null }
    .groupBy { normalize(it.directory) }
    .mapValues { (_, items) -> checkNotNull(aggregateSessionActivity(items.map { it.kind.toKind() })) }

internal fun aggregateSessionActivity(activity: Iterable<SessionActivityKind>): SessionActivityKind? =
    activity.minByOrNull(::rank)

internal fun normalizeWorktreePath(path: String): String = normalize(path)

/**
 * Activity a collapsed session list should surface: the top-ranked session that needs the user, from
 * sessions other than [current] (whose state the open chat already shows) and not being deleted.
 * Running work is not an attention state — it would only put a spinner in the header.
 */
internal fun attention(
    activity: Map<String, SessionActivityKind>,
    current: String? = null,
    deleting: Set<String> = emptySet(),
): SessionActivityKind? = activity
    .filterKeys { it != current && it !in deleting }
    .values
    .filter { it != SessionActivityKind.RUNNING }
    .minByOrNull(::rank)

private fun normalize(path: String): String = path.trimEnd('/')

/**
 * Precedence for a worktree holding several sessions: anything waiting on the user first, then live
 * work, then a session left in an error. Running beats error so one stopped session cannot hide the
 * spinner of a sibling that is still working.
 */
private fun rank(kind: SessionActivityKind): Int = when (kind) {
    SessionActivityKind.PERMISSION -> 0
    SessionActivityKind.QUESTION -> 1
    SessionActivityKind.PLAN -> 2
    SessionActivityKind.RUNNING -> 3
    SessionActivityKind.ERROR -> 4
    SessionActivityKind.LOGIN_REQUIRED -> 5
}
