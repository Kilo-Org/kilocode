export class CredentialFacilityAbsent extends Error {}

export type PublicJwk = { crv: "P-256"; kty: "EC"; x: string; y: string }

export type NativeBackend = {
  generate(name: string): void
  publicJwk(name: string): PublicJwk
  sign(name: string, message: Uint8Array): Uint8Array
  deleteKey(name: string): void
  readRefresh(name: string): string | undefined
  writeRefresh(name: string, token: string): void
  deleteRefresh(name: string): void
}

export function publicJwk(point: Uint8Array): PublicJwk {
  if (point.length !== 64) throw new Error("Kilo native custody returned an invalid P-256 public key")
  return {
    crv: "P-256",
    kty: "EC",
    x: Buffer.from(point.buffer, point.byteOffset, 32).toString("base64url"),
    y: Buffer.from(point.buffer, point.byteOffset + 32, 32).toString("base64url"),
  }
}
