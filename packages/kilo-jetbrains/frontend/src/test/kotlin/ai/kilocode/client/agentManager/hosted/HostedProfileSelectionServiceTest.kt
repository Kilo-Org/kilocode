package ai.kilocode.client.agentManager.hosted

import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.util.xmlb.XmlSerializer
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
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
}
