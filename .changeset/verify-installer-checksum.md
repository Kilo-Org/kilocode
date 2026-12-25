---
"@kilocode/cli": patch
---

Verify the SHA-256 checksum of the downloaded release archive in the standalone `install` script before extracting it. Verification uses the `kilo-cli-SHA256SUMS` manifest published with each release and fails closed on a mismatch or a missing digest; releases published before the manifest existed still install with a warning.
