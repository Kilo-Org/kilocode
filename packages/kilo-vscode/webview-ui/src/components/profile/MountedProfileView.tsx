import { Component } from "solid-js"
import { useServer } from "../../context/server"
import ProfileView, { type ProfileViewProps } from "./ProfileView"

interface MountedProfileViewProps {
  /** Why the latest profile read returned no profile; only the sidebar surface reports it. */
  profileStatus?: ProfileViewProps["profileStatus"]
}

/**
 * Wires the live server context into the Profile view so every surface shares
 * one prop bundle. Props stay accessors, so each surface keeps the same
 * reactivity it had when it bound the context itself.
 */
const MountedProfileView: Component<MountedProfileViewProps> = (props) => {
  const server = useServer()
  return (
    <ProfileView
      profileData={server.profileData()}
      profileStatus={props.profileStatus}
      providerUsage={server.providerUsage()}
      providerUsageLoading={server.providerUsageLoading()}
      providerUsageError={server.providerUsageError()}
      deviceAuth={server.deviceAuth()}
      reconnectAvailable={server.reconnectAvailable()}
      reconnectConfirm={server.reconnectConfirm()}
      onReconnect={server.startReconnect}
      onConfirmReconnect={server.confirmReconnect}
      onLogin={server.startLogin}
      onRequestProviderUsage={server.requestProviderUsage}
      onRefreshProviderUsage={server.refreshProviderUsage}
    />
  )
}

export default MountedProfileView
