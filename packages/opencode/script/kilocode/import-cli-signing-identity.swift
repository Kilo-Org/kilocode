// kilocode_change - new file
import Foundation
import Security

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let certificate = try Data(contentsOf: directory.appendingPathComponent("certificate.p12"))
let password = try String(contentsOf: directory.appendingPathComponent("OSX_P12_PASSWORD"), encoding: .utf8)

func check(_ status: OSStatus) {
    guard status == errSecSuccess else {
        FileHandle.standardError.write(Data("Could not import the Developer ID identity (OSStatus \(status)).\n".utf8))
        exit(1)
    }
}

var keychain: SecKeychain?
check(SecKeychainOpen(directory.appendingPathComponent("signing.keychain-db").path, &keychain))
var app: SecTrustedApplication?
check(SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &app))
guard let app else { exit(1) }
var access: SecAccess?
check(SecAccessCreate("Kilo CLI signing" as CFString, [app] as CFArray, &access))
guard let access else { exit(1) }
guard let keychain else { exit(1) }
let options = [
    kSecImportExportPassphrase as String: password,
    kSecImportExportAccess as String: access,
    kSecImportExportKeychain as String: keychain,
] as [String: Any]
var items: CFArray?
check(SecPKCS12Import(certificate as CFData, options as CFDictionary, &items))
