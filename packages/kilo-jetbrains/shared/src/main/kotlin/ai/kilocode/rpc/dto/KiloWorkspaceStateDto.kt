package ai.kilocode.rpc.dto

import kotlinx.serialization.Serializable

@Serializable
enum class KiloWorkspaceStatusDto {
    PENDING,
    LOADING,
    READY,
    UNSUPPORTED,
    MISSING,
    ERROR,
}

@Serializable
data class KiloWorkspaceLoadProgressDto(
    val providers: Boolean = false,
    val agents: Boolean = false,
    val commands: Boolean = false,
    val skills: Boolean = false,
)

@Serializable
data class KiloWorkspaceStateDto(
    val status: KiloWorkspaceStatusDto,
    val progress: KiloWorkspaceLoadProgressDto? = null,
    val providers: ProvidersDto? = null,
    val agents: AgentsDto? = null,
    val commands: List<CommandDto> = emptyList(),
    val skills: List<SkillDto> = emptyList(),
    val error: String? = null,
    val errors: List<LoadErrorDto> = emptyList(),
    val warnings: List<ConfigWarningDto> = emptyList(),
    val policy: PolicyDto = PolicyDto(),
) {
    // During reconnect the pending list can arrive before the new scope's status.
    fun automatic(app: KiloAppStateDto): Boolean = status == KiloWorkspaceStatusDto.READY &&
        app.status == KiloAppStatusDto.READY && policy.automatic && app.policy.automatic
}

@Serializable
data class ModelsWorkspaceDto(
    val providers: ProvidersDto? = null,
    val agents: AgentsDto? = null,
    val errors: List<LoadErrorDto> = emptyList(),
)
