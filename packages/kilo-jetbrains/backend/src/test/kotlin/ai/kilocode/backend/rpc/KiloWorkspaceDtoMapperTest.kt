package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.ConfigWarning
import ai.kilocode.backend.workspace.ModelInfo
import ai.kilocode.backend.workspace.ModelCostInfo
import ai.kilocode.backend.workspace.ModelOptionsInfo
import ai.kilocode.backend.workspace.ModelTerminalBenchInfo
import ai.kilocode.backend.workspace.ProviderData
import ai.kilocode.backend.workspace.ProviderInfo
import ai.kilocode.rpc.dto.PolicyDto
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloWorkspaceDtoMapperTest {

    @Test
    fun `providers preserve prompt training disclosure`() {
        val model = ModelInfo(
            id = "paid",
            name = "Paid",
            attachment = false,
            reasoning = false,
            temperature = false,
            toolCall = true,
            free = false,
            status = null,
            recommendedIndex = null,
            variants = emptyList(),
            limit = null,
            mayTrainOnYourPrompts = true,
        )
        val data = ProviderData(
            providers = listOf(
                ProviderInfo(
                    id = "kilo",
                    name = "Kilo",
                    source = "api",
                    models = mapOf(model.id to model),
                ),
            ),
            connected = listOf("kilo"),
            defaults = emptyMap(),
        )

        val result = KiloWorkspaceDtoMapper.providers(data, PolicyDto())

        assertTrue(result.providers.single().models.getValue("paid").mayTrainOnYourPrompts)
    }

    @Test
    fun `providers preserve model preview metadata`() {
        val model = ModelInfo(
            id = "auto",
            name = "Auto",
            inputPrice = 0.1,
            outputPrice = 0.2,
            contextLength = 128000,
            releaseDate = "2026-06-01",
            latest = true,
            attachment = false,
            reasoning = true,
            temperature = false,
            toolCall = true,
            free = false,
            status = null,
            recommendedIndex = null,
            variants = emptyList(),
            limit = null,
            cost = ModelCostInfo(0.1, 0.2),
            options = ModelOptionsInfo("Preview text"),
            terminalBench = ModelTerminalBenchInfo(0.5, 2.0),
        )
        val data = ProviderData(
            providers = listOf(ProviderInfo("kilo", "Kilo", "api", mapOf(model.id to model))),
            connected = listOf("kilo"),
            defaults = emptyMap(),
        )

        val result = KiloWorkspaceDtoMapper.providers(data, PolicyDto()).providers.single().models.getValue("auto")

        assertEquals(0.1, result.inputPrice)
        assertEquals(0.2, result.outputPrice)
        assertEquals(128000L, result.contextLength)
        assertEquals("2026-06-01", result.releaseDate)
        assertEquals(true, result.latest)
        assertEquals(0.1, result.cost?.input)
        assertEquals("Preview text", result.options?.description)
        assertEquals(0.5, result.terminalBench?.overallScore)
    }

    @Test
    fun `scoped provider catalogs hide local inference without losing saved selections`() {
        val ids = listOf("local", "kilo", "keyless")
        val data = ProviderData(ids.map { ProviderInfo(it, it, "api", emptyMap()) }, ids, ids.associateWith { "auto" })
        val active = PolicyDto(status = "active", organization = "org", revision = 0, disableClientByok = true)
        val authorized = listOf("kilo", "keyless")
        val restricted = KiloWorkspaceDtoMapper.providers(data.copy(connected = authorized), active)
        assertEquals(authorized, restricted.providers.map { it.id })
        assertEquals(authorized, restricted.connected)
        assertEquals(authorized.associateWith { "auto" }, restricted.defaults)
        assertTrue(KiloWorkspaceDtoMapper.providers(data, PolicyDto("unavailable")).providers.isEmpty())
        assertEquals(ids, KiloWorkspaceDtoMapper.providers(data, PolicyDto()).connected)
    }

    @Test
    fun `warning maps path, message and detail`() {
        val warning = ConfigWarning(path = ".kilo/kilo.json", message = "Invalid JSON", detail = "CloseBraceExpected")

        val dto = KiloWorkspaceDtoMapper.warning(warning)

        assertEquals(".kilo/kilo.json", dto.path)
        assertEquals("Invalid JSON", dto.message)
        assertEquals("CloseBraceExpected", dto.detail)
    }

    @Test
    fun `warning maps missing detail to null`() {
        val warning = ConfigWarning(path = ".kilo/kilo.json", message = "Invalid JSON")

        val dto = KiloWorkspaceDtoMapper.warning(warning)

        assertNull(dto.detail)
    }
}
