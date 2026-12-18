import { dlopen, FFIType, read, toArrayBuffer, type Pointer } from "bun:ffi"
import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs"
import { userInfo } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { publicJwk, type NativeBackend } from "./types"

type Ref = Pointer | bigint
export type MacKeychain<Key> = {
  create(name: string, extractable: false, verify: (key: Key) => void): void
  withKey<T>(name: string, run: (key: Key) => T): T
  nonExportable(key: Key): boolean
  publicPoint(key: Key): Uint8Array
  signature(key: Key, message: Uint8Array): Uint8Array
  deleteKey(name: string): void
  readRefresh(name: string): string | undefined
  writeRefresh(name: string, token: string): void
  deleteRefresh(name: string): void
}

export function macKeychain<Key>(api: MacKeychain<Key>): NativeBackend {
  function withKey<T>(name: string, run: (key: Key) => T) {
    return api.withKey(name, (key) => {
      if (!api.nonExportable(key)) throw new Error("Kilo macOS device key is not marked non-exportable")
      return run(key)
    })
  }
  return {
    generate(name) {
      api.create(name, false, (key) => {
        if (!api.nonExportable(key)) throw new Error("Kilo macOS device key is not marked non-exportable")
        macPublicJwk(api.publicPoint(key))
      })
    },
    publicJwk: (name) => withKey(name, (key) => macPublicJwk(api.publicPoint(key))),
    sign: (name, message) => withKey(name, (key) => signature(api.signature(key, message))),
    deleteKey: (name) => api.deleteKey(name),
    readRefresh: (name) => api.readRefresh(name),
    writeRefresh: (name, token) => api.writeRefresh(name, token),
    deleteRefresh: (name) => api.deleteRefresh(name),
  }
}

function macPublicJwk(point: Uint8Array) {
  if (point[0] !== 4) throw new Error("Kilo macOS Keychain returned an invalid EC point")
  return publicJwk(point.subarray(1))
}

// SecKey emits an ASN.1 sequence of two positive DER integers; ES256 takes fixed-width r || s.
function signature(der: Uint8Array) {
  const invalid = () => new Error("Kilo macOS Keychain returned an invalid ES256 signature")
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) throw invalid()
  const raw = new Uint8Array(64)
  let at = 2
  for (const end of [32, 64]) {
    const length = der[at + 1] ?? 0
    if (der[at] !== 2 || length < 1 || length > 33 || at + 2 + length > der.length) throw invalid()
    at += 2
    const stop = at + length
    if (((der[at] ?? 0) & 0x80) !== 0) throw invalid()
    if (der[at] === 0) {
      if (length === 1 || ((der[at + 1] ?? 0) & 0x80) === 0) throw invalid()
      at++
    }
    if (stop - at > 32) throw invalid()
    raw.set(der.subarray(at, stop), end - (stop - at))
    at = stop
  }
  if (at !== der.length) throw invalid()
  return raw
}

const missing = -25300 // errSecItemNotFound
const unlocked = 1 // kSecUnlockStateStatus
const exclusive = 2 | 4 // LOCK_EX | LOCK_NB
const utf8 = 0x08000100 // kCFStringEncodingUTF8
const framework = (name: string) => "/System/Library/Frameworks/" + name + ".framework/" + name

function status(operation: string, code: number) {
  if (code !== 0) throw new Error("Kilo macOS Keychain could not " + operation + " (OSStatus " + code + ")")
}

export function removeMatches(remove: () => number, action: string) {
  const first = remove()
  for (let code = first; code !== missing; code = remove()) status(action, code)
  return first !== missing
}

export function verifyGenerated<Key>(keys: readonly Key[], verify: () => void, remove: (key: Key) => void) {
  try {
    verify()
  } catch (error) {
    const failures: unknown[] = [error]
    for (const key of keys) {
      try {
        remove(key)
      } catch (cleanup) {
        failures.push(cleanup)
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, "Kilo macOS Keychain could not roll back the generated key pair")
    throw error
  }
}

function load() {
  const security = framework("Security")
  const foundation = framework("CoreFoundation")
  const sys = dlopen("/usr/lib/libSystem.B.dylib", {
    dlopen: { args: ["cstring", "i32"], returns: "ptr" },
    dlsym: { args: ["ptr", "cstring"], returns: "ptr" },
    flock: { args: ["i32", "i32"], returns: "i32" },
  }).symbols
  function symbols(path: string) {
    const lib = sys.dlopen(Buffer.from(path + "\0"), 1) // RTLD_LAZY
    if (!lib) throw new Error("Cannot load macOS custody framework")
    return (name: string, address = false): Ref => {
      const symbol = sys.dlsym(lib, Buffer.from(name + "\0"))
      if (!symbol) throw new Error("Missing macOS custody symbol: " + name)
      return address ? symbol : BigInt(read.ptr(symbol))
    }
  }
  const sec = symbols(security)
  const core = symbols(foundation)
  const cf = dlopen(foundation, {
    CFRelease: { args: ["ptr"], returns: "void" },
    CFStringCreateWithCString: { args: ["ptr", "cstring", "u32"], returns: "ptr" },
    CFDataCreate: { args: ["ptr", "ptr", FFIType.i64_fast], returns: "ptr" },
    CFDataGetLength: { args: ["ptr"], returns: FFIType.i64_fast },
    CFDataGetBytePtr: { args: ["ptr"], returns: "ptr" },
    CFDictionaryCreate: { args: ["ptr", "ptr", "ptr", FFIType.i64_fast, "ptr", "ptr"], returns: "ptr" },
    CFDictionaryGetValue: { args: ["ptr", "ptr"], returns: "ptr" },
    CFArrayCreate: { args: ["ptr", "ptr", FFIType.i64_fast, "ptr"], returns: "ptr" },
    CFArrayGetCount: { args: ["ptr"], returns: FFIType.i64_fast },
    CFArrayGetValueAtIndex: { args: ["ptr", FFIType.i64_fast], returns: "ptr" },
    CFEqual: { args: ["ptr", "ptr"], returns: "u8" },
  }).symbols
  const os = dlopen(security, {
    SecCodeCopySelf: { args: ["u32", "ptr"], returns: "i32" },
    SecRequirementCreateWithString: { args: ["ptr", "u32", "ptr"], returns: "i32" },
    SecCodeCheckValidity: { args: ["u64", "u32", "u64"], returns: "i32" },
    SecKeychainOpen: { args: ["cstring", "ptr"], returns: "i32" },
    SecKeychainGetStatus: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainGetUserInteractionAllowed: { args: ["ptr"], returns: "i32" },
    SecKeychainSetUserInteractionAllowed: { args: ["u8"], returns: "i32" },
    SecKeyGeneratePair: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    SecKeychainItemDelete: { args: ["ptr"], returns: "i32" },
    SecKeyCopyAttributes: { args: ["ptr"], returns: "ptr" },
    SecKeyCopyPublicKey: { args: ["ptr"], returns: "ptr" },
    SecKeyCopyExternalRepresentation: { args: ["ptr", "ptr"], returns: "ptr" },
    SecKeyCreateSignature: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
    SecItemCopyMatching: { args: ["ptr", "ptr"], returns: "i32" },
    SecItemAdd: { args: ["ptr", "ptr"], returns: "i32" },
    SecItemDelete: { args: ["ptr"], returns: "i32" },
  }).symbols
  const yes = core("kCFBooleanTrue")
  const no = core("kCFBooleanFalse")
  const dictKeys = core("kCFTypeDictionaryKeyCallBacks", true)
  const dictValues = core("kCFTypeDictionaryValueCallBacks", true)
  const array = core("kCFTypeArrayCallBacks", true)
  const attr = {
    class: sec("kSecClass"), key: sec("kSecClassKey"), tag: sec("kSecAttrApplicationTag"),
    keyClass: sec("kSecAttrKeyClass"), private: sec("kSecAttrKeyClassPrivate"), public: sec("kSecAttrKeyClassPublic"),
    keyType: sec("kSecAttrKeyType"), ec: sec("kSecAttrKeyTypeECSECPrimeRandom"), size: sec("kSecAttrKeySizeInBits"),
    extractable: sec("kSecAttrIsExtractable"), permanent: sec("kSecAttrIsPermanent"),
    derive: sec("kSecAttrCanDerive"), decrypt: sec("kSecAttrCanDecrypt"), unwrap: sec("kSecAttrCanUnwrap"),
    addTo: sec("kSecUseKeychain"), search: sec("kSecMatchSearchList"), ref: sec("kSecReturnRef"),
    limit: sec("kSecMatchLimit"), all: sec("kSecMatchLimitAll"),
    password: sec("kSecClassGenericPassword"), service: sec("kSecAttrService"), account: sec("kSecAttrAccount"),
    value: sec("kSecValueData"), data: sec("kSecReturnData"),
    es256: sec("kSecKeyAlgorithmECDSASignatureMessageX962SHA256"),
  }
  return { sys, cf, os, yes, no, dictKeys, dictValues, array, attr }
}

let library: ReturnType<typeof load> | undefined

// Keychain ACLs trust a designated requirement. Only the Developer ID release keeps the same requirement across
// updates; ad-hoc and unsigned builds get a new one per build, so every Keychain read would prompt again.
const designated =
  'identifier "ai.kilo.cli.v2" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "Z5788K4JT7"'

export function hasStableCliSignature(): boolean {
  const { cf, os } = (library ??= load())
  using stack = new DisposableStack()
  const keep = (ref: Ref | null, description: string) => {
    if (!ref) throw new Error("Kilo macOS could not inspect " + description)
    stack.defer(() => cf.CFRelease(ref))
    return ref
  }
  const check = (code: number) => {
    if (code === -67062 || code === -67050) return false // errSecCSUnsigned or errSecCSReqFailed
    if (code !== 0) throw new Error("Kilo macOS code signature verification failed (OSStatus " + code + ")")
    return true
  }
  const code = new BigUint64Array(1)
  if (!check(os.SecCodeCopySelf(0, code))) return false
  const self = BigInt(keep(code[0] ?? 0n, "the running CLI"))
  const source = keep(
    cf.CFStringCreateWithCString(null, Buffer.from(designated + "\0"), utf8),
    "the signature requirement",
  )
  const requirement = new BigUint64Array(1)
  status("compile the code signature requirement", os.SecRequirementCreateWithString(source, 0, requirement))
  const compiled = BigInt(keep(requirement[0] ?? 0n, "the compiled signature requirement"))
  return check(os.SecCodeCheckValidity(self, 1 << 29, compiled)) // kSecCSNoNetworkAccess
}

export type MacPasswords = {
  read(name: string, min: number, max?: number): string | undefined
  add(name: string, value: string): void
  delete(name: string): boolean
}

export function openMacKeychain(path: string): MacKeychain<Ref> & { passwords(service: string): MacPasswords } {
  if (!isAbsolute(path)) throw new Error("Kilo macOS Keychain path must be absolute")
  const uid = userInfo().uid
  const { sys, cf, os, yes, no, dictKeys, dictValues, array, attr } = (library ??= load())
  function keep(ref: Ref | null, stack: DisposableStack, action: string): Ref {
    if (!ref) throw new Error("Kilo macOS Keychain could not " + action)
    stack.defer(() => cf.CFRelease(ref))
    return ref
  }
  function dict(stack: DisposableStack, entries: [Ref, Ref][]) {
    const keys = BigUint64Array.from(entries, ([key]) => BigInt(key))
    const values = BigUint64Array.from(entries, ([, value]) => BigInt(value))
    return keep(cf.CFDictionaryCreate(null, keys, values, entries.length, dictKeys, dictValues), stack, "create a query")
  }
  function data(stack: DisposableStack, bytes: Uint8Array) {
    return keep(cf.CFDataCreate(null, bytes.length ? bytes : null, bytes.length), stack, "create a data value")
  }
  function string(stack: DisposableStack, value: string) {
    return keep(cf.CFStringCreateWithCString(null, Buffer.from(value + "\0"), utf8), stack, "create a string value")
  }
  function view(data: Ref, min: number, max = min) {
    const size = Number(cf.CFDataGetLength(data))
    const bytes = cf.CFDataGetBytePtr(data)
    if (!bytes || size < min || size > max) throw new Error("Kilo macOS Keychain returned an invalid data value")
    return new Uint8Array(toArrayBuffer(bytes, 0, size))
  }
  function noninteractive<T>(run: () => T) {
    const allowed = new Uint8Array(1)
    status("check interaction settings", os.SecKeychainGetUserInteractionAllowed(allowed))
    if (!allowed[0]) return run()
    status("disable interactive prompts", os.SecKeychainSetUserInteractionAllowed(0))
    try {
      return run()
    } finally {
      status("restore interaction settings", os.SecKeychainSetUserInteractionAllowed(1))
    }
  }
  function keychain(stack: DisposableStack) {
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info?.isFile() || info.uid !== uid || (info.mode & 0o022) !== 0) {
      throw new Error("Kilo macOS login Keychain is missing or unsafe")
    }
    const out = new BigUint64Array(1)
    status("open the pinned Keychain", os.SecKeychainOpen(Buffer.from(path + "\0"), out))
    const chain = keep(out[0] ?? 0n, stack, "open the pinned Keychain")
    const flags = new Uint32Array(1)
    status("check the pinned Keychain", os.SecKeychainGetStatus(chain, flags))
    if (((flags[0] ?? 0) & unlocked) === 0) throw new Error("Kilo macOS login Keychain is locked")
    return chain
  }
  function mutate<T>(run: () => T) {
    const dir = dirname(path)
    const info = lstatSync(dir, { throwIfNoEntry: false })
    if (!info?.isDirectory() || info.uid !== uid || (info.mode & 0o022) !== 0) {
      throw new Error("Kilo macOS Keychain directory is missing or unsafe")
    }
    // Keep the inode stable across opens. Closing the fd releases the lock on normal exit or crash.
    const fd = openSync(
      join(dir, ".kilo2-uts-native.lock"),
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    )
    try {
      const lock = fstatSync(fd)
      if (!lock.isFile() || lock.uid !== uid || lock.nlink !== 1 || (lock.mode & 0o077) !== 0) {
        throw new Error("Kilo macOS Keychain lock is not private")
      }
      if (sys.flock(fd, exclusive) !== 0) throw new Error("Kilo macOS Keychain mutation lock is unavailable or busy")
      return noninteractive(run)
    } finally {
      closeSync(fd)
    }
  }
  function search(stack: DisposableStack, chain = keychain(stack)): [Ref, Ref] {
    const refs = new BigUint64Array([BigInt(chain)])
    return [attr.search, keep(cf.CFArrayCreate(null, refs, 1, array), stack, "scope the Keychain search")]
  }
  function lookup(stack: DisposableStack, query: Ref, action: string) {
    const out = new BigUint64Array(1)
    const code = os.SecItemCopyMatching(query, out)
    if (code === missing) return undefined
    status(action, code)
    return keep(out[0] ?? 0n, stack, action)
  }
  function keyQuery(tag: Ref, scope: [Ref, Ref], role: Ref): [Ref, Ref][] {
    return [[attr.class, attr.key], [attr.tag, tag], [attr.keyClass, role], scope, [attr.limit, attr.all]]
  }
  function oneKey(stack: DisposableStack, entries: [Ref, Ref][]) {
    const list = lookup(stack, dict(stack, [...entries, [attr.ref, yes]]), "open the device key")
    if (!list) return undefined
    if (Number(cf.CFArrayGetCount(list)) !== 1) throw new Error("Kilo macOS device key reference has duplicate matches")
    const key = cf.CFArrayGetValueAtIndex(list, 0)
    if (!key) throw new Error("Kilo macOS Keychain returned an invalid device key reference")
    return key
  }
  // Generic passwords go through SecItem with prompts disabled: a missing ACL grant fails with
  // errSecInteractionNotAllowed instead of a modal that blocks the calling thread.
  function passwords(service: string): MacPasswords {
    function item(stack: DisposableStack, name: string): [Ref, Ref][] {
      return [[attr.class, attr.password], [attr.service, string(stack, service)], [attr.account, string(stack, name)]]
    }
    return {
      read(name, min, max = min) {
        return noninteractive(() => {
          using stack = new DisposableStack()
          const found = lookup(stack, dict(stack, [...item(stack, name), search(stack), [attr.data, yes]]), "read a credential")
          return found ? new TextDecoder("utf-8", { fatal: true }).decode(view(found, min, max)) : undefined
        })
      },
      add(name, value) {
        noninteractive(() => {
          using stack = new DisposableStack()
          const bytes = Buffer.from(value)
          try {
            const query = dict(stack, [...item(stack, name), [attr.addTo, keychain(stack)], [attr.value, data(stack, bytes)]])
            status("store a credential", os.SecItemAdd(query, null))
          } finally {
            bytes.fill(0)
          }
        })
      },
      delete(name) {
        return noninteractive(() => {
          using stack = new DisposableStack()
          const query = dict(stack, [...item(stack, name), search(stack), [attr.limit, attr.all]])
          return removeMatches(() => os.SecItemDelete(query), "delete a credential")
        })
      },
    }
  }
  const refresh = passwords("ai.kilo.cli.v2.uts.refresh")
  return {
    passwords,
    create(name, extractable, verify) {
      mutate(() => {
        using stack = new DisposableStack()
        const chain = keychain(stack)
        const tag = data(stack, Buffer.from(name))
        const scope = search(stack, chain)
        const priv = keyQuery(tag, scope, attr.private)
        const pub = keyQuery(tag, scope, attr.public)
        if (oneKey(stack, priv) || oneKey(stack, pub)) throw new Error("Kilo macOS device key already exists")
        // Keep both halves so the public key can be reopened without extracting the private key.
        const params = dict(stack, [
          [attr.addTo, chain],
          [attr.keyType, attr.ec],
          [attr.size, string(stack, "256")],
          [attr.tag, tag],
          [attr.permanent, yes],
          [attr.extractable, extractable ? yes : no],
          [attr.derive, no],
          [attr.decrypt, no],
          [attr.unwrap, no],
        ])
        const publicOut = new BigUint64Array(1)
        const privateOut = new BigUint64Array(1)
        const code = os.SecKeyGeneratePair(params, publicOut, privateOut)
        const publicKey = publicOut[0] || undefined
        const privateKey = privateOut[0] || undefined
        const created = [privateKey, publicKey].filter((key) => key !== undefined)
        for (const key of created) keep(key, stack, "retain the generated key")
        verifyGenerated(created, () => {
          status("generate the non-exportable device key", code)
          const opened = oneKey(stack, priv)
          const paired = oneKey(stack, pub)
          if (!privateKey || !publicKey || !opened || !paired || !cf.CFEqual(opened, privateKey) || !cf.CFEqual(paired, publicKey)) {
            throw new Error("Kilo macOS Keychain could not reopen the generated key pair")
          }
          verify(opened)
        }, (key) => {
          const result = os.SecKeychainItemDelete(key)
          if (result !== missing) status("roll back the generated device key", result)
        })
      })
    },
    withKey(name, run) {
      return noninteractive(() => {
        using stack = new DisposableStack()
        const tag = data(stack, Buffer.from(name))
        const scope = search(stack)
        const key = oneKey(stack, keyQuery(tag, scope, attr.private))
        if (!key) throw new Error("Kilo macOS device key is missing")
        if (!oneKey(stack, keyQuery(tag, scope, attr.public))) throw new Error("Kilo macOS public device key is missing")
        return run(key)
      })
    },
    nonExportable(key) {
      using stack = new DisposableStack()
      const attrs = keep(os.SecKeyCopyAttributes(key), stack, "read the device key policy")
      const value = cf.CFDictionaryGetValue(attrs, attr.extractable)
      return value != null && BigInt(value) === BigInt(no)
    },
    publicPoint(key) {
      using stack = new DisposableStack()
      const pub = keep(os.SecKeyCopyPublicKey(key), stack, "open the public key")
      const data = keep(os.SecKeyCopyExternalRepresentation(pub, null), stack, "export the public key")
      return view(data, 65).slice()
    },
    signature(key, message) {
      using stack = new DisposableStack()
      const result = keep(os.SecKeyCreateSignature(key, attr.es256, data(stack, message), null), stack, "sign with the device key")
      return view(result, 8, 72).slice()
    },
    deleteKey(name) {
      mutate(() => {
        using stack = new DisposableStack()
        const tag = data(stack, Buffer.from(name))
        const scope = search(stack)
        for (const role of [attr.private, attr.public]) {
          const query = dict(stack, keyQuery(tag, scope, role))
          removeMatches(() => os.SecItemDelete(query), "delete the device key")
        }
      })
    },
    readRefresh: (name) => refresh.read(name, 73),
    writeRefresh: (name, token) => refresh.add(name, token),
    deleteRefresh(name) {
      refresh.delete(name)
    },
  }
}

// The default Keychain can change. All production lookups target the same user login file.
export function loginKeychain() {
  return join(userInfo().homedir, "Library", "Keychains", "login.keychain-db")
}

export function macBackend(path = loginKeychain()): NativeBackend {
  return macKeychain(openMacKeychain(path))
}
