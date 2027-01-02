package ai.kilocode.client.session.controller

import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentConfigDto
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ProviderDto

class ConfigSelectionTest : SessionControllerTestBase() {

    fun `test hosted model selection excludes other providers and reasoning variants`() {
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(id = "kilo", name = "Kilo", models = mapOf(
                    "opus" to ModelDto(id = "opus", name = "Opus", variants = listOf("high")),
                )),
                ProviderDto(id = "other", name = "Other", models = mapOf("model" to ModelDto(id = "model", name = "Other"))),
            ),
            connected = listOf("other"),
        )
        appRpc.models = ModelStateDto(model = mapOf("code" to ModelSelectionDto("other", "model")))
        appRpc.state.value = KiloAppStateDto(
            status = KiloAppStatusDto.READY,
            config = ConfigDto(model = "other/model"),
        )
        val hosted = controller("hosted:kilo-cloud:worktree_1:ses_one")
        collect(hosted)
        flush()
        assertEquals(listOf("kilo"), hosted.model.models.map { it.provider }.distinct())
        assertEquals("kilo/opus", hosted.model.model)
        assertTrue(hosted.model.variants.isEmpty())
        assertNull(hosted.model.variant)
        edt {
            hosted.selectModel("other", "model")
            hosted.selectVariant("high")
            hosted.prompt("hello")
        }
        flush()
        val sent = rpc.prompts.single().third
        assertEquals("kilo", sent.providerID)
        assertNull(sent.variant)
        assertNull(sent.noReply)
    }

    fun `test hosted retry replays the optimistic prompt with a new message id`() {
        val id = "hosted:kilo-cloud:worktree_1:ses_one"
        rpc.session = rpc.session.copy(id = id)
        val hosted = controller(id)
        collect(hosted)
        flush()
        edt { hosted.prompt("retry me") }
        flush()
        val first = rpc.prompts.single().third
        assertTrue(hosted.model.isOptimistic(first.messageID!!))
        val info = hosted.model.message(first.messageID!!)!!.info
        emit(ChatEventDto.MessageUpdated(id, info))
        emit(ChatEventDto.MessageTerminal(id, first.messageID!!, "failed", "sent", true))
        assertTrue(hosted.canRetryTerminal())

        edt {
            hosted.retryTerminal()
            hosted.retryTerminal()
        }
        flush()

        assertEquals(2, rpc.prompts.size)
        val second = rpc.prompts.last().third
        assertEquals("retry me", second.parts.single().text)
        assertTrue(first.messageID != second.messageID)
        assertEquals("failed", hosted.model.message(first.messageID!!)?.terminal?.status)
        assertFalse(hosted.canRetryTerminal())
    }

    fun `test selectModel stays in its session`() {
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf(
                        "gpt-5" to ModelDto(id = "gpt-5", name = "GPT-5"),
                        "opus" to ModelDto(id = "opus", name = "Opus"),
                    ),
                ),
            ),
        )
        val first = controller()
        val second = controller()
        collect(first)
        collect(second)
        flush()

        edt { first.selectModel("kilo", "opus") }
        flush()

        assertTrue(appRpc.selections.isEmpty())
        assertSession(
            """
            [code] [kilo/opus] [app: DISCONNECTED] [workspace: READY]
            """,
            first,
            show = false,
        )
        assertSession(
            """
            [code] [kilo/gpt-5] [app: DISCONNECTED] [workspace: READY]
            """,
            second,
            show = false,
        )
        assertTrue(first.model.modelOverride)

        app.toggleModelFavorite("kilo", "opus")
        flush()

        assertEquals("kilo/opus", first.model.model)
        assertTrue(first.model.modelOverride)
        assertEquals("kilo/gpt-5", second.model.model)
    }

    /**
     * A mode switch must stay client-side. Writing it to the CLI's global config made the CLI dispose
     * every instance it held, cancelling every running turn in every worktree.
     */
    fun `test selectAgent stays local and never patches CLI config`() {
        val m = controller()
        collect(m)
        flush()

        edt { m.selectAgent("plan") }
        flush()

        assertEquals("plan", KiloPluginSettings.getAgent())
        assertSession(
            """
            [plan] [app: DISCONNECTED] [workspace: PENDING]
            """,
            m,
            show = false,
        )
    }

    fun `test remembered mode seeds a new session ahead of the CLI default`() {
        edt { KiloPluginSettings.setAgent("plan") }
        projectRpc.state.value = workspaceReady(
            agents = listOf(
                AgentDto(name = "code", displayName = "Code", mode = "code"),
                AgentDto(name = "plan", displayName = "Plan", mode = "code"),
            ),
            default = "code",
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("plan", m.model.agent)
    }

    fun `test CLI default wins when the remembered mode no longer exists`() {
        edt { KiloPluginSettings.setAgent("removed-mode") }
        projectRpc.state.value = workspaceReady(default = "code")
        val m = controller()
        collect(m)
        flush()

        assertEquals("code", m.model.agent)
    }

    fun `test selectModel fires WorkspaceReady event`() {
        projectRpc.state.value = workspaceReady()
        val m = controller()
        val events = collect(m)
        flush()
        events.clear()

        edt { m.selectModel("kilo", "gpt-5") }
        flush()

        assertControllerEvents("WorkspaceReady", events)
    }

    fun `test clearModelOverride restores default model`() {
        appRpc.models = ModelStateDto(model = mapOf("code" to ModelSelectionDto("openai", "gpt")))
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(agent = mapOf("code" to AgentConfigDto(model = "anthropic/claude"))),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("kilo-auto/free" to ModelDto(id = "kilo-auto/free", name = "Auto")),
                ),
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf("claude" to ModelDto(id = "claude", name = "Claude")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("kilo", "anthropic", "openai"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("openai/gpt", m.model.model)
        assertTrue(m.model.modelOverride)

        edt { m.clearModelOverride() }
        flush()

        assertEquals("anthropic/claude", m.model.model)
        assertFalse(m.model.modelOverride)
        assertEquals(listOf("code"), appRpc.cleared)
        assertFalse("code" in app.models.value.model)
    }

    /**
     * The reported bug: the persisted pick outranks every config default, so a reset that left it on
     * disk looked like it worked until the next mode switch resurrected it.
     */
    fun `test clearModelOverride survives a mode switch`() {
        appRpc.models = ModelStateDto(model = mapOf("plan" to ModelSelectionDto("openai", "gpt")))
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "anthropic/claude"),
        )
        projectRpc.state.value = workspaceReady(
            agents = listOf(
                AgentDto(name = "code", displayName = "Code", mode = "code"),
                AgentDto(name = "plan", displayName = "Plan", mode = "code"),
            ),
            providers = listOf(
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf("claude" to ModelDto(id = "claude", name = "Claude")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("anthropic", "openai"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        edt { m.selectAgent("plan") }
        flush()
        assertEquals("openai/gpt", m.model.model)
        assertTrue(m.model.modelOverride)

        edt { m.clearModelOverride() }
        flush()
        assertEquals("anthropic/claude", m.model.model)

        edt { m.selectAgent("code") }
        flush()
        edt { m.selectAgent("plan") }
        flush()

        assertEquals("anthropic/claude", m.model.model)
        assertFalse(m.model.modelOverride)
    }

    fun `test clearModelOverride without a saved pick skips the RPC`() {
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "kilo/gpt-5"),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf(
                        "gpt-5" to ModelDto(id = "gpt-5", name = "GPT-5"),
                        "opus" to ModelDto(id = "opus", name = "Opus"),
                    ),
                ),
            ),
        )
        val m = controller()
        collect(m)
        flush()

        edt { m.selectModel("kilo", "opus") }
        flush()
        assertTrue(m.model.modelOverride)

        edt { m.clearModelOverride() }
        flush()

        assertEquals("kilo/gpt-5", m.model.model)
        assertFalse(m.model.modelOverride)
        assertTrue(appRpc.cleared.isEmpty())
    }

    fun `test global config supplies computed default`() {
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "openai/gpt"),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("kilo-auto/free" to ModelDto(id = "kilo-auto/free", name = "Auto")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("kilo", "openai"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("openai/gpt", m.model.defaultModel)
        assertEquals("openai/gpt", m.model.model)
        assertFalse(m.model.modelOverride)
    }

    fun `test recent supplies computed default when config is absent`() {
        appRpc.models = ModelStateDto(recent = listOf(ModelSelectionDto("anthropic", "claude")))
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY)
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("kilo-auto/free" to ModelDto(id = "kilo-auto/free", name = "Auto")),
                ),
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf("claude" to ModelDto(id = "claude", name = "Claude")),
                ),
            ),
            connected = listOf("kilo", "anthropic"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("anthropic/claude", m.model.defaultModel)
        assertEquals("anthropic/claude", m.model.model)
        assertFalse(m.model.modelOverride)
    }

    fun `test invalid config falls through to recent`() {
        appRpc.models = ModelStateDto(recent = listOf(ModelSelectionDto("anthropic", "claude")))
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "openai/gpt"),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("kilo-auto/free" to ModelDto(id = "kilo-auto/free", name = "Auto")),
                ),
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf("claude" to ModelDto(id = "claude", name = "Claude")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("kilo", "anthropic"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("anthropic/claude", m.model.defaultModel)
        assertEquals("anthropic/claude", m.model.model)
    }

    fun `test no valid candidates falls back to kilo auto`() {
        appRpc.models = ModelStateDto(recent = listOf(ModelSelectionDto("openai", "gpt")))
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "missing/model"),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("kilo-auto/free" to ModelDto(id = "kilo-auto/free", name = "Auto")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("kilo"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("kilo/kilo-auto/free", m.model.defaultModel)
        assertEquals("kilo/kilo-auto/free", m.model.model)
        assertFalse(m.model.modelOverride)
    }

    fun `test reset recomputes variants for computed model`() {
        appRpc.models = ModelStateDto(
            model = mapOf("code" to ModelSelectionDto("openai", "gpt")),
            variant = mapOf("anthropic/claude" to "high"),
        )
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(agent = mapOf("code" to AgentConfigDto(model = "anthropic/claude"))),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf("claude" to ModelDto(id = "claude", name = "Claude", variants = listOf("low", "high"))),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT", variants = listOf("fast"))),
                ),
            ),
            connected = listOf("anthropic", "openai"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("openai/gpt", m.model.model)
        assertEquals(listOf("fast"), m.model.variants)

        edt { m.clearModelOverride() }
        flush()

        assertEquals("anthropic/claude", m.model.model)
        assertEquals(listOf("low", "high"), m.model.variants)
        assertEquals("high", m.model.variant)
    }

    fun `test selectAgent uses saved model for selected agent`() {
        appRpc.models = ModelStateDto(model = mapOf("plan" to ModelSelectionDto("openai", "gpt")))
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady(
            agents = listOf(
                AgentDto(name = "code", displayName = "Code", mode = "code"),
                AgentDto(name = "plan", displayName = "Plan", mode = "code"),
            ),
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf("gpt-5" to ModelDto(id = "gpt-5", name = "GPT-5")),
                ),
                ProviderDto(
                    id = "openai",
                    name = "OpenAI",
                    models = mapOf("gpt" to ModelDto(id = "gpt", name = "GPT")),
                ),
            ),
            connected = listOf("kilo", "openai"),
            defaults = mapOf("code" to "kilo/gpt-5", "plan" to "kilo/gpt-5"),
        )
        val m = controller()
        collect(m)
        flush()

        edt { m.selectAgent("plan") }
        flush()

        assertEquals("openai/gpt", m.model.model)
        assertTrue(m.model.modelOverride)
    }

    fun `test selectVariant stays in its session`() {
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "kilo",
                    name = "Kilo",
                    models = mapOf(
                        "gpt-5" to ModelDto(id = "gpt-5", name = "GPT-5", variants = listOf("low", "medium", "high")),
                    ),
                ),
            ),
        )
        val first = controller()
        val second = controller()
        collect(first)
        collect(second)
        flush()

        edt { first.selectVariant("high") }
        flush()

        assertEquals("high", first.model.variant)
        assertEquals("low", second.model.variant)
        assertTrue(appRpc.variants.isEmpty())
    }

    fun `test configured agent variant seeds a new session`() {
        appRpc.models = ModelStateDto(variant = mapOf("anthropic/claude" to "low"))
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(
                agent = mapOf(
                    "code" to AgentConfigDto(model = "anthropic/claude", variant = "high"),
                ),
            ),
        )
        projectRpc.state.value = workspaceReady(
            providers = listOf(
                ProviderDto(
                    id = "anthropic",
                    name = "Anthropic",
                    models = mapOf(
                        "claude" to ModelDto(id = "claude", name = "Claude", variants = listOf("low", "high")),
                    ),
                ),
            ),
            connected = listOf("anthropic"),
            defaults = emptyMap(),
        )
        val m = controller()
        collect(m)
        flush()

        assertEquals("anthropic/claude", m.model.model)
        assertEquals("high", m.model.variant)
    }
}
