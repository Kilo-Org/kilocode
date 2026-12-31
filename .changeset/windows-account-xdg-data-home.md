---
"@kilocode/cli": patch
---

Honor an absolute `XDG_DATA_HOME` for the Kilo account store on Windows, matching Linux; when unset, Windows keeps using the known Local AppData location (`%LOCALAPPDATA%\kilo-uts`).
