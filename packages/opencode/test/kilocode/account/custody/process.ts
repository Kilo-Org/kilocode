import { createHash, createPublicKey, verify } from "node:crypto"
import { custody, nativeCustody } from "../../../../src/kilocode/account/custody"
import { macBackend } from "../../../../src/kilocode/account/custody/macos"

export const tokens = ["kilo_rt_" + "A".repeat(65), "kilo_rt_" + "B".repeat(65)] as const

export async function proofCustody() {
  if (process.platform !== "darwin") return nativeCustody("development")
  const path = process.env.KILO_NATIVE_CUSTODY_KEYCHAIN
  if (!path) throw new Error("Missing disposable proof Keychain")
  return custody("development", macBackend(path))
}

if (import.meta.main) {
  const [, , action, id, handle] = Bun.argv
  if (!id || !handle) throw new Error("Missing proof references")
  const ref = { kind: "native", id } as const
  const { keys, vault } = await proofCustody()
  console.log("ready")
  const input = await Bun.stdin.text()
  const message = Buffer.from("Kilo isolated native ES256 fixture")
  if (action === "generate" || action === "write-a" || action === "write-b") {
    try {
      if (action === "generate") keys.generate(ref)
      else vault.write(handle, tokens[action === "write-a" ? 0 : 1])
    } catch (err) {
      if (err instanceof Error && /already (exists|contains)|mutation lock.*busy|OSStatus -25299|status 0x8009000f/.test(err.message)) {
        process.exit(2)
      }
      throw err
    }
  } else if (action === "reopen") {
    const [winner, expected] = input.split(":")
    const token = tokens[Number(winner)]
    if (!token || vault.read(handle) !== token) throw new Error("Unexpected credential after reopen")
    const jwk = keys.publicJwk(ref)
    const pub = createPublicKey({ key: jwk, format: "jwk" })
    const signature = keys.sign(ref, message)
    if (createHash("sha256").update(JSON.stringify(jwk)).digest("hex") !== expected) {
      throw new Error("Reopened a different ES256 key")
    }
    if (
      Object.keys(jwk).sort().join(",") !== "crv,kty,x,y" ||
      signature.length !== 64 ||
      !verify("sha256", message, { key: pub, dsaEncoding: "ieee-p1363" }, signature) ||
      verify("sha256", Buffer.from("changed"), { key: pub, dsaEncoding: "ieee-p1363" }, signature)
    ) throw new Error("Invalid persisted ES256 key or signature")
  } else if (action === "gone") {
    if (vault.read(handle) !== undefined) throw new Error("Credential survived deletion")
    try {
      keys.publicJwk(ref)
    } catch (err) {
      if (err instanceof Error && /device key is missing|NCryptOpenKey failed/.test(err.message)) process.exit(0)
      throw err
    }
    throw new Error("Device key survived deletion")
  } else {
    throw new Error("Invalid custody proof action")
  }
}
