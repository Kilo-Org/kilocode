package ai.kilocode.client.agentManager.hosted

import kotlinx.coroutines.CompletableDeferred

internal class FakeHostedProfileSelectionStore : HostedProfileSelectionStore {
    data class Save(
        val repositoryUrl: String,
        val selectedProfileID: String?,
        val backendDefaultProfileID: String?,
        val additional: HostedRepositorySelection? = null,
        val environment: HostedEnvironmentSave? = null,
    )

    var value: String? = null
    var additional: HostedRepositorySelection? = null
    var environment: HostedEnvironmentPreference? = null
    val environments = mutableMapOf<Pair<String, String?>, HostedEnvironmentPreference>()
    var error: Exception? = null
    var additionalError: Exception? = null
    var environmentError: Exception? = null
    var additionalGate: CompletableDeferred<Unit>? = null
    var environmentGate: CompletableDeferred<Unit>? = null
    val reads = mutableListOf<String>()
    val additionalReads = mutableListOf<String>()
    val environmentReads = mutableListOf<Triple<String, String, String?>>()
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

    override suspend fun environment(
        repositoryUrl: String,
        account: String,
        organizationID: String?,
    ): HostedEnvironmentPreference? {
        environmentReads += Triple(repositoryUrl, account, organizationID)
        environmentGate?.await()
        environmentError?.let { throw it }
        return environments[account to organizationID] ?: environment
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
        remember(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional, null)
    }

    override fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
        environment: HostedEnvironmentSave?,
    ) {
        saves += Save(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional, environment)
        value = selectedProfileID?.takeIf { it.isNotBlank() && it != backendDefaultProfileID }
        this.additional = additional?.takeIf { it.repositories.isNotEmpty() }
        if (environment != null) {
            environments[environment.account to environment.organizationID] = environment.preference
            this.environment = environment.preference
        }
    }
}
