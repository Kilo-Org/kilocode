package ai.kilocode.client.agentManager.hosted

import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.util.xmlb.XmlSerializer
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class HostedProfileSelectionServiceTest {
    @Test
    fun `non-default selections are stored per repository`() = runBlocking {
        val service = HostedProfileSelectionService()

        service.remember("https://github.com/Kilo-Org/kilocode.git", "profile-a", "profile-default")
        service.remember("https://gitlab.com/Kilo-Org/other.git", "profile-b", null)

        assertEquals("profile-a", service.selected("git@github.com:kilo-org/KILOCODE.git"))
        assertEquals("profile-b", service.selected("git@gitlab.com:Kilo-Org/other.git"))
        assertNull(service.selected("https://github.com/Kilo-Org/other.git"))
    }

    @Test
    fun `default blank and absent selections remove an override`() = runBlocking {
        val service = HostedProfileSelectionService()
        val repo = "https://github.com/Kilo-Org/kilocode.git"

        service.remember(repo, "profile-a", "profile-default")
        service.remember(repo, "profile-default", "profile-default")
        assertNull(service.selected(repo))

        service.remember(repo, "profile-a", "profile-default")
        service.remember(repo, "", "profile-default")
        assertNull(service.selected(repo))

        service.remember(repo, "profile-a", "profile-default")
        service.remember(repo, null, "profile-default")
        assertNull(service.selected(repo))
    }

    @Test
    fun `state map round trips through IDE XML serialization`() = runBlocking {
        val service = HostedProfileSelectionService()
        service.remember("https://github.com/Kilo-Org/kilocode.git", "profile-a", null)

        val xml = XmlSerializer.serialize(service.getState())
        val state = XmlSerializer.deserialize(xml, HostedProfileSelectionService.State::class.java)
        val restored = HostedProfileSelectionService().apply { loadState(state) }

        assertEquals("profile-a", restored.selected("git@github.com:kilo-org/kilocode.git"))
    }

    @Test
    fun `additional selections are stored with the profile and cleared when absent`() = runBlocking {
        val service = HostedProfileSelectionService()
        val repo = "https://github.com/Kilo-Org/kilocode.git"
        val saved = HostedRepositorySelection(
            scope = HostedWorkspaceRepositoryRequestDto("dev@example.com", "org-1", "kilo-org/kilocode"),
            integrationID = "installation",
            repositories = listOf(
                HostedWorkspaceRepositoryDto(1, "kilo-org/extra", isPrivate = false),
                HostedWorkspaceRepositoryDto(2, "kilo-org/other", isPrivate = true),
            ),
        )

        service.remember(repo, "profile-a", null, saved)

        assertEquals("profile-a", service.selected(repo))
        assertEquals(saved, service.additional("git@github.com:kilo-org/kilocode.git"))
        assertNull(service.additional("https://github.com/Kilo-Org/other.git"))

        service.remember(repo, "profile-a", null, null)

        assertEquals("profile-a", service.selected(repo))
        assertNull(service.additional(repo))
    }

    @Test
    fun `additional selections round trip through IDE XML serialization`() = runBlocking {
        val service = HostedProfileSelectionService()
        val saved = HostedRepositorySelection(
            scope = HostedWorkspaceRepositoryRequestDto("dev@example.com", "org-1", "kilo-org/kilocode"),
            integrationID = "installation",
            repositories = listOf(HostedWorkspaceRepositoryDto(1, "kilo-org/extra", isPrivate = true)),
        )
        service.remember("https://github.com/Kilo-Org/kilocode.git", "profile-a", null, saved)

        val xml = XmlSerializer.serialize(service.getState())
        val state = XmlSerializer.deserialize(xml, HostedProfileSelectionService.State::class.java)
        val restored = HostedProfileSelectionService().apply { loadState(state) }

        assertEquals(saved, restored.additional("git@github.com:kilo-org/KILOCODE.git"))
    }
    @Test
    fun `environment selections are stored per repository account and organization scope`() = runBlocking {
        val service = HostedProfileSelectionService()
        val repo = "https://github.com/Kilo-Org/kilocode.git"
        val org = HostedWorkspaceEnvironmentSelectionDto("00000000-0000-4000-8000-000000000011", 7)
        val personal = HostedWorkspaceEnvironmentSelectionDto("00000000-0000-4000-8000-000000000012", 4)

        assertNull(service.environment(repo, "dev@example.com", "org-1"))
        service.remember(
            repo, "profile-a", null, null,
            HostedEnvironmentSave("Dev@Example.com", "org-1", HostedEnvironmentPreference(org)),
        )
        service.remember(
            repo, null, null, null,
            HostedEnvironmentSave("dev@example.com", null, HostedEnvironmentPreference(personal)),
        )

        assertEquals(org, service.environment("git@github.com:kilo-org/KILOCODE.git", "dev@example.com", "ORG-1")?.environment)
        assertEquals(personal, service.environment(repo, "DEV@example.com", null)?.environment)
        assertNull(service.environment(repo, "other@example.com", "org-1"))

        service.remember(repo, "profile-b", null, null)
        assertEquals(org, service.environment(repo, "dev@example.com", "org-1")?.environment)

        service.remember(
            repo, null, null, null,
            HostedEnvironmentSave("dev@example.com", "org-1", HostedEnvironmentPreference(null)),
        )
        val none = assertNotNull(service.environment(repo, "dev@example.com", "org-1"))
        assertNull(none.environment)
        assertEquals(personal, service.environment(repo, "dev@example.com", null)?.environment)
    }

    @Test
    fun `environment selections round trip through IDE XML serialization`() = runBlocking {
        val service = HostedProfileSelectionService()
        val repo = "https://github.com/Kilo-Org/kilocode.git"
        val org = HostedWorkspaceEnvironmentSelectionDto("00000000-0000-4000-8000-000000000011", 7)
        service.remember(
            repo, "profile-a", null, null,
            HostedEnvironmentSave("dev@example.com", "org-1", HostedEnvironmentPreference(org)),
        )
        service.remember(
            repo, null, null, null,
            HostedEnvironmentSave("dev@example.com", null, HostedEnvironmentPreference(null)),
        )

        val xml = XmlSerializer.serialize(service.getState())
        val state = XmlSerializer.deserialize(xml, HostedProfileSelectionService.State::class.java)
        val restored = HostedProfileSelectionService().apply { loadState(state) }

        assertEquals(org, restored.environment("git@github.com:kilo-org/KILOCODE.git", "dev@example.com", "org-1")?.environment)
        val none = assertNotNull(restored.environment(repo, "dev@example.com", null))
        assertNull(none.environment)
    }

}
