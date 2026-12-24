package ai.kilocode.client.agentManager.hosted

import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.RoamingType
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage

internal data class StoredRepository(
    var id: Long = 0,
    var fullName: String = "",
    var isPrivate: Boolean = false,
)

internal data class StoredSelection(
    var account: String = "",
    var organizationID: String = "",
    var primaryRepo: String = "",
    var integrationID: String = "",
    var repositories: MutableList<StoredRepository> = ArrayList(),
)

internal data class StoredEnvironment(
    var id: String = "",
    var configurationRevision: Long = 0,
)

internal data class HostedEnvironmentPreference(
    val environment: HostedWorkspaceEnvironmentSelectionDto?,
)

internal data class HostedEnvironmentSave(
    val account: String,
    val organizationID: String?,
    val preference: HostedEnvironmentPreference,
)

internal interface HostedProfileSelectionStore {
    /** Returns a repository override, or null to use the backend default. */
    suspend fun selected(repositoryUrl: String): String?

    /** Returns the additional repositories last used for a successful workspace creation. */
    suspend fun additional(repositoryUrl: String): HostedRepositorySelection? = null

    /** Returns the saved environment or explicit None for this repository and Cloud scope. */
    suspend fun environment(repositoryUrl: String, account: String, organizationID: String?): HostedEnvironmentPreference? = null

    /**
     * Keeps only a non-default override. A future backend implementation may enqueue this write on
     * its service scope, leaving dialog lifecycle and selection precedence unchanged.
     */
    fun remember(repositoryUrl: String, selectedProfileID: String?, backendDefaultProfileID: String?)

    /** Saves the profile and additional repositories used for a successful workspace creation. */
    fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
    ) {
        remember(repositoryUrl, selectedProfileID, backendDefaultProfileID)
    }

    /** Saves the profile, additional repositories and scoped environment choice for a successful creation. */
    fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
        environment: HostedEnvironmentSave?,
    ) {
        remember(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional)
    }
}

private fun HostedRepositorySelection.stored() = StoredSelection(
    account = scope.account,
    organizationID = scope.organizationID,
    primaryRepo = scope.primaryRepo,
    integrationID = integrationID,
    repositories = repositories.mapTo(ArrayList()) { StoredRepository(it.id, it.fullName, it.isPrivate) },
)

private fun StoredSelection.selection() = HostedRepositorySelection(
    scope = HostedWorkspaceRepositoryRequestDto(account, organizationID, primaryRepo),
    integrationID = integrationID,
    repositories = repositories.map { HostedWorkspaceRepositoryDto(it.id, it.fullName, it.isPrivate) },
)

@Service(Service.Level.APP)
@State(
    name = "KiloHostedProfileSelection",
    storages = [Storage("kiloHostedProfileSelection.xml", roamingType = RoamingType.DISABLED)],
)
internal class HostedProfileSelectionService :
    PersistentStateComponent<HostedProfileSelectionService.State>, HostedProfileSelectionStore {

    data class State(
        var profiles: MutableMap<String, String> = LinkedHashMap(),
        var additional: MutableMap<String, StoredSelection> = LinkedHashMap(),
        var environments: MutableMap<String, StoredEnvironment> = LinkedHashMap(),
    )

    @Volatile
    private var state = State()

    override fun getState(): State = state

    override fun loadState(state: State) {
        this.state = State(
            LinkedHashMap(state.profiles),
            state.additional.mapValuesTo(LinkedHashMap()) { (_, saved) ->
                saved.copy(repositories = saved.repositories.mapTo(ArrayList()) { it.copy() })
            },
            state.environments.mapValuesTo(LinkedHashMap()) { (_, saved) -> saved.copy() },
        )
    }

    override suspend fun selected(repositoryUrl: String): String? = state.profiles[hostedRepositoryKey(repositoryUrl)]

    override suspend fun additional(repositoryUrl: String): HostedRepositorySelection? =
        state.additional[hostedRepositoryKey(repositoryUrl)]?.selection()

    override suspend fun environment(
        repositoryUrl: String,
        account: String,
        organizationID: String?,
    ): HostedEnvironmentPreference? {
        val saved = state.environments[environmentKey(repositoryUrl, account, organizationID)] ?: return null
        val id = saved.id.takeIf { it.isNotBlank() } ?: return HostedEnvironmentPreference(null)
        return HostedEnvironmentPreference(HostedWorkspaceEnvironmentSelectionDto(id, saved.configurationRevision))
    }

    override fun remember(repositoryUrl: String, selectedProfileID: String?, backendDefaultProfileID: String?) {
        update(repositoryUrl, selectedProfileID, backendDefaultProfileID, null, false, null)
    }

    override fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
    ) {
        update(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional, true, null)
    }

    override fun remember(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
        environment: HostedEnvironmentSave?,
    ) {
        update(repositoryUrl, selectedProfileID, backendDefaultProfileID, additional, true, environment)
    }

    private fun update(
        repositoryUrl: String,
        selectedProfileID: String?,
        backendDefaultProfileID: String?,
        additional: HostedRepositorySelection?,
        updateAdditional: Boolean,
        environment: HostedEnvironmentSave?,
    ) {
        val key = hostedRepositoryKey(repositoryUrl)
        val id = selectedProfileID?.takeIf { it.isNotBlank() && it != backendDefaultProfileID }
        val profiles = LinkedHashMap(state.profiles)
        if (id == null) profiles.remove(key) else profiles[key] = id
        val saved = if (updateAdditional) LinkedHashMap(state.additional) else state.additional
        if (updateAdditional) {
            val next = additional?.takeIf { it.repositories.isNotEmpty() }?.stored()
            if (next == null) saved.remove(key) else saved[key] = next
        }
        val environments = LinkedHashMap(state.environments)
        if (environment != null) {
            val selection = environment.preference.environment
            environments[environmentKey(repositoryUrl, environment.account, environment.organizationID)] =
                if (selection == null) StoredEnvironment()
                else StoredEnvironment(selection.id, selection.configurationRevision)
        }
        state = State(profiles, saved, environments)
    }
}

private fun environmentKey(repositoryUrl: String, account: String, organizationID: String?): String =
    listOf(
        hostedRepositoryKey(repositoryUrl),
        account.trim().lowercase(),
        organizationID?.trim()?.lowercase() ?: "personal",
    ).joinToString("|")
