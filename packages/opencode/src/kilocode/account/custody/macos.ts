import { dlopen, FFIType, read, toArrayBuffer, type Pointer } from "bun:ffi"
import { publicJwk, type NativeBackend } from "./types"

type Ref = Pointer | bigint
export type MacKeychain<Key> = {
  create(name: string, extractable: false): void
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
      api.create(name, false)
      withKey(name, (key) => macPublicJwk(api.publicPoint(key)))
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
const user = 0 // kSecPreferencesDomainUser
const utf8 = 0x08000100 // kCFStringEncodingUTF8
const framework = (name: string) => "/System/Library/Frameworks/" + name + ".framework/" + name

function status(operation: string, code: number) {
  if (code !== 0) throw new Error("Kilo macOS Keychain could not " + operation + " (OSStatus " + code + ")")
}

function bind(): MacKeychain<Ref> {
  const security = framework("Security")
  const foundation = framework("CoreFoundation")
  const sys = dlopen("/usr/lib/libSystem.B.dylib", {
    dlopen: { args: ["cstring", "i32"], returns: "ptr" },
    dlsym: { args: ["ptr", "cstring"], returns: "ptr" },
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
  }).symbols
  const os = dlopen(security, {
    SecKeychainCopyDomainDefault: { args: ["i32", "ptr"], returns: "i32" },
    SecKeychainGetUserInteractionAllowed: { args: ["ptr"], returns: "i32" },
    SecKeychainSetUserInteractionAllowed: { args: ["u8"], returns: "i32" },
    SecKeyCreateRandomKey: { args: ["ptr", "ptr"], returns: "ptr" },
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
    password: sec("kSecClassGenericPassword"), service: sec("kSecAttrService"), account: sec("kSecAttrAccount"),
    value: sec("kSecValueData"), data: sec("kSecReturnData"),
    es256: sec("kSecKeyAlgorithmECDSASignatureMessageX962SHA256"),
  }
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
    const out = new BigUint64Array(1)
    status("open the user default Keychain", os.SecKeychainCopyDomainDefault(user, out))
    return keep(out[0] ?? 0n, stack, "open the user default Keychain")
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
  function remove(query: Ref, action: string) {
    const code = os.SecItemDelete(query)
    if (code !== missing) status(action, code)
  }
  function credential(stack: DisposableStack, name: string): [Ref, Ref][] {
    return [[attr.class, attr.password], [attr.service, string(stack, "ai.kilo.cli.uts.refresh")], [attr.account, string(stack, name)]]
  }
  return {
    create(name, extractable) {
      noninteractive(() => {
        using stack = new DisposableStack()
        const chain = keychain(stack)
        const tag = data(stack, Buffer.from(name))
        const match = dict(stack, [[attr.class, attr.key], [attr.tag, tag], search(stack, chain), [attr.ref, yes]])
        if (lookup(stack, match, "check the device key reference")) throw new Error("Kilo macOS device key already exists")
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
        keep(os.SecKeyCreateRandomKey(params, null), stack, "generate the non-exportable device key")
      })
    },
    withKey(name, run) {
      return noninteractive(() => {
        using stack = new DisposableStack()
        const query = dict(stack, [
          [attr.class, attr.key],
          [attr.keyClass, attr.private],
          [attr.keyType, attr.ec],
          [attr.tag, data(stack, Buffer.from(name))],
          search(stack),
          [attr.ref, yes],
        ])
        const key = lookup(stack, query, "open the device key")
        if (!key) throw new Error("Kilo macOS device key is missing")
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
      noninteractive(() => {
        using stack = new DisposableStack()
        const entries: [Ref, Ref][] = [[attr.class, attr.key], [attr.tag, data(stack, Buffer.from(name))], search(stack)]
        for (const role of [attr.private, attr.public]) {
          remove(dict(stack, [...entries, [attr.keyClass, role]]), "delete the device key")
        }
      })
    },
    readRefresh(name) {
      return noninteractive(() => {
        using stack = new DisposableStack()
        const query = dict(stack, [...credential(stack, name), search(stack), [attr.data, yes]])
        const token = lookup(stack, query, "read the refresh token")
        return token ? new TextDecoder("utf-8", { fatal: true }).decode(view(token, 73)) : undefined
      })
    },
    writeRefresh(name, token) {
      noninteractive(() => {
        using stack = new DisposableStack()
        const bytes = Buffer.from(token)
        try {
          const query = dict(stack, [...credential(stack, name), [attr.addTo, keychain(stack)], [attr.value, data(stack, bytes)]])
          status("store the refresh token", os.SecItemAdd(query, null))
        } finally {
          bytes.fill(0)
        }
      })
    },
    deleteRefresh(name) {
      noninteractive(() => {
        using stack = new DisposableStack()
        remove(dict(stack, [...credential(stack, name), search(stack)]), "delete the refresh token")
      })
    },
  }
}

let api: MacKeychain<Ref> | undefined
export function macBackend(): NativeBackend {
  return macKeychain((api ??= bind()))
}
