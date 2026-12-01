// The real services contend for the same port. The fixture uses ephemeral ports, so a
// speculative contender must not register over the old owner while eviction is in progress.
export function evictionContender(registration: string) {
  return [process.execPath, import.meta.path, registration, "delayed", "10"]
}

if (import.meta.main && !(await Bun.file(process.argv[2]).exists())) await import("../fixture/service")
