package ai.kilocode.client.agentManager.hosted

import kotlinx.coroutines.CompletableDeferred
internal class FakeHostedProfileSelectionStore : HostedProfileSelectionStore {
    data class Save(
        val repositoryUrl: String,
        val selectedProfileID: String?,
        val backendDefaultProfileID: String?,
        val additional: HostedRepositorySelection? = null,
    )

    var value: String? = null
    var additional: HostedRepositorySelection? = null
    var error: Exception? = null
    var additionalError: Exception? = null
    var additionalGate: CompletableDeferred<Unit>? = null
    val reads = mutableListOf<String>()
    val additionalReads = mutableListOf<String>()
    val saves = mutableListOf<Save>()

    override suspend fun selected(repositoryUrl: String): String? {
        reads += repositoryUrl
        error?.let { throw it }
        return value
    }

    override suspend fun additional(repositoryUrl: String): HostedRepositorySelection? {
        additionalReads += repositoryUrl
        additionalGate?.await()
        additionalError?.let { throw it }
        return additional
    }

    override fun remember(repositoryUrl: String, selectedProfileID: String?, backendDefaultProfileID: String?) {
        saves += Save(repositoryUrl, selectedProfileID, backendDefaultProfileID)
        value = selectedProfileID?.takeIf { it.isNotBlank() && it != backendDefaultProfileID }
    }

    override fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
    ) {
        saves += Save(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional)
        value = selectedProfileID?.takeIf { it.isNotBlank() && it != backendDefaultProfileID }
        this.additional = additional?.takeIf { it.repositories.isNotEmpty() }
    }
}
