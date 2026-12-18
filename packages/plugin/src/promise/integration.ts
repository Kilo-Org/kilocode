import type { ConnectionInfo } from "@opencode/client"
import type { IntegrationApi } from "@opencode/client/promise/api"
import { Connection } from "@opencode/schema/connection"
import { Credential } from "@opencode/schema/credential"
import { Form } from "@opencode/schema/form"
import type { Transform } from "./registration.js"

type IntegrationRef = { id: string; name: string }

export interface IntegrationOAuthMethod {
  readonly id: string
  readonly type: "oauth"
  readonly label: string
  readonly form?: Form.Fields
}

export interface IntegrationCommandMethod {
  readonly id: string
  readonly type: "command"
  readonly label: string
  readonly command: ReadonlyArray<string>
}

export interface IntegrationKeyMethod {
  readonly type: "key"
  readonly label?: string
  readonly form?: Form.Fields
}

export interface IntegrationExternalMethod {
  readonly id: string
  readonly type: "external"
  readonly label: string
  readonly form?: Form.Fields
}

export interface IntegrationEnvMethod {
  readonly type: "env"
  readonly names: ReadonlyArray<string>
}

export type IntegrationMethod =
  | IntegrationOAuthMethod
  | IntegrationCommandMethod
  | IntegrationKeyMethod
  | IntegrationExternalMethod
  | IntegrationEnvMethod

export type IntegrationOAuthAuthorization = {
  readonly url: string
  readonly instructions: string
  readonly expiresAt?: number
} & (
  | {
      readonly mode: "auto"
      readonly callback: Promise<IntegrationOAuthResult> // kilocode_change(managed-account) - managed completion
      /**
       * Accepts the redirect URL a user pasted when the browser could not reach this machine, and settles `callback`
       * with it. Check the URL's `state` as the browser path does; a rejection rejects only this paste.
       */
      readonly submit?: (redirect: string) => Promise<void>
    }
  | {
      readonly mode: "code"
      readonly callback: (code: string) => Promise<IntegrationOAuthResult> // kilocode_change(managed-account) - managed completion
    }
)

// kilocode_change start - managed-account: the plugin-facing completion union
/**
 * What a managed authorization yields instead of token material: a safe display name for the plugin-owned
 * connection, or a failure that core reports without exposing its raw cause.
 */
export type IntegrationManagedCompletion =
  | { readonly type: "active"; readonly displayName: string }
  | { readonly type: "failed"; readonly failure: { readonly message: string } }

export type IntegrationOAuthResult = Credential.OAuth | IntegrationManagedCompletion
// kilocode_change end

export type IntegrationOAuthMethodRegistration = {
  readonly integrationID: string
  readonly method: IntegrationOAuthMethod
  readonly authorize: (answer: Form.Answer) => Promise<IntegrationOAuthAuthorization>
  readonly refresh?: (credential: Credential.OAuth) => Promise<Credential.OAuth>
  /** Signs the credential out remotely before it is removed. A rejection is logged and the credential is still removed. */
  readonly revoke?: (credential: Credential.OAuth) => Promise<void>
  readonly label?: (credential: Credential.OAuth) => string | undefined
  // kilocode_change start - managed-account: opt-in marker for a plugin-owned connection
  /** Opts the method into credentialless completion; the plugin exposes its account through its own RPC. */
  readonly managed?: true
  // kilocode_change end
}

export type IntegrationMethodRegistration =
  | IntegrationOAuthMethodRegistration
  | { readonly integrationID: string; readonly method: IntegrationCommandMethod }
  | {
      readonly integrationID: string
      readonly method: IntegrationKeyMethod
    }
  | { readonly integrationID: string; readonly method: IntegrationExternalMethod }
  | { readonly integrationID: string; readonly method: IntegrationEnvMethod }

export interface IntegrationEditor {
  list(): readonly IntegrationRef[]
  get(id: string): IntegrationRef | undefined
  update(id: string, update: (integration: IntegrationRef) => void): void
  remove(id: string): void
  readonly method: {
    list(integrationID: string): readonly IntegrationMethod[]
    update(input: IntegrationMethodRegistration): void
    remove(integrationID: string, method: IntegrationMethod): void
  }
}

export interface IntegrationDomain extends Omit<IntegrationApi, "wellknown"> {
  readonly transform: Transform<IntegrationEditor>
  readonly reload: () => Promise<void>
  readonly connection: {
    readonly active: (integrationID: string) => Promise<ConnectionInfo | undefined>
    readonly resolve: (connection: ConnectionInfo) => Promise<Credential.Value | undefined>
    /** Reports a problem with a connection, such as a required sign-in; `undefined` clears it. */
    readonly status: (input: {
      readonly integrationID: string
      readonly connection: ConnectionInfo
      readonly status: Connection.Status | undefined
    }) => Promise<void>
  }
}
