import { describe, expect, it } from "bun:test"
import { contains, escapeGlob, expandHome, isAbsolutePath } from "../../src/path-utils"

describe("isAbsolutePath", () => {
  // ── Unix absolute paths ──────────────────────────────────────────────
  describe("Unix absolute paths", () => {
    it("detects root /", () => {
      expect(isAbsolutePath("/")).toBe(true)
    })

    it("detects simple path", () => {
      expect(isAbsolutePath("/foo/bar")).toBe(true)
    })

    it("detects deep path", () => {
      expect(isAbsolutePath("/Users/marius/Documents/project/src/index.ts")).toBe(true)
    })

    it("detects path with spaces", () => {
      expect(isAbsolutePath("/home/user/my project/file.ts")).toBe(true)
    })

    it("detects path with dots", () => {
      expect(isAbsolutePath("/home/user/../other/./file.ts")).toBe(true)
    })

    it("detects path with special chars", () => {
      expect(isAbsolutePath("/tmp/@scope/pkg/index.js")).toBe(true)
    })
  })

  // ── Windows drive-letter paths ───────────────────────────────────────
  describe("Windows drive-letter paths", () => {
    it("detects uppercase drive with backslash", () => {
      expect(isAbsolutePath("C:\\Users\\marius\\file.ts")).toBe(true)
    })

    it("detects uppercase drive with forward slash", () => {
      expect(isAbsolutePath("C:/Users/marius/file.ts")).toBe(true)
    })

    it("detects lowercase drive letter", () => {
      expect(isAbsolutePath("c:\\users\\file.ts")).toBe(true)
    })

    it("detects various drive letters", () => {
      expect(isAbsolutePath("D:\\data")).toBe(true)
      expect(isAbsolutePath("Z:/files")).toBe(true)
      expect(isAbsolutePath("e:\\temp")).toBe(true)
    })

    it("detects drive root with backslash", () => {
      expect(isAbsolutePath("C:\\")).toBe(true)
    })

    it("detects drive root with forward slash", () => {
      expect(isAbsolutePath("C:/")).toBe(true)
    })

    it("detects mixed separators", () => {
      expect(isAbsolutePath("C:\\Users/marius\\project/file.ts")).toBe(true)
    })
  })

  // ── Windows UNC paths ────────────────────────────────────────────────
  describe("Windows UNC paths", () => {
    it("detects simple UNC path", () => {
      expect(isAbsolutePath("\\\\server\\share")).toBe(true)
    })

    it("detects deeply nested UNC path", () => {
      expect(isAbsolutePath("\\\\server\\share\\folder\\file.ts")).toBe(true)
    })

    it("detects minimal UNC path", () => {
      expect(isAbsolutePath("\\\\ab")).toBe(true)
    })
  })

  // ── Relative paths (should return false) ─────────────────────────────
  describe("relative paths", () => {
    it("rejects bare filename with extension", () => {
      expect(isAbsolutePath("file.ts")).toBe(false)
    })

    it("rejects relative path with directory", () => {
      expect(isAbsolutePath("src/index.ts")).toBe(false)
    })

    it("rejects dot-relative path", () => {
      expect(isAbsolutePath("./foo/bar.ts")).toBe(false)
    })

    it("rejects parent-relative path", () => {
      expect(isAbsolutePath("../foo/bar.ts")).toBe(false)
    })

    it("rejects bare filename without extension", () => {
      expect(isAbsolutePath("Makefile")).toBe(false)
    })

    it("rejects package-style path", () => {
      expect(isAbsolutePath("@scope/package/index.js")).toBe(false)
    })
  })

  // ── Edge cases ───────────────────────────────────────────────────────
  describe("edge cases", () => {
    it("rejects empty string", () => {
      expect(isAbsolutePath("")).toBe(false)
    })

    it("rejects URL with protocol", () => {
      expect(isAbsolutePath("https://example.com/path")).toBe(false)
      expect(isAbsolutePath("http://localhost:3000")).toBe(false)
    })

    it("rejects file:// URL", () => {
      expect(isAbsolutePath("file:///foo/bar")).toBe(false)
    })

    it("rejects drive-relative path (C:file without separator)", () => {
      // C:file is a Windows drive-relative path, not absolute
      expect(isAbsolutePath("C:file.ts")).toBe(false)
    })

    it("rejects bare drive letter with colon only", () => {
      expect(isAbsolutePath("C:")).toBe(false)
    })

    it("rejects single backslash (not UNC)", () => {
      expect(isAbsolutePath("\\foo")).toBe(false)
    })

    it("rejects number-prefixed colon paths", () => {
      expect(isAbsolutePath("1:\\foo")).toBe(false)
    })

    it("rejects symbol-prefixed colon paths", () => {
      expect(isAbsolutePath("@:\\foo")).toBe(false)
    })

    it("rejects tilde home path", () => {
      expect(isAbsolutePath("~/Documents/file.ts")).toBe(false)
    })

    it("treats /C:/foo as absolute (Unix-style prefix)", () => {
      // Starts with / so it's Unix-absolute regardless of Windows-like suffix
      expect(isAbsolutePath("/C:/Users/foo")).toBe(true)
    })

    it("rejects whitespace-only strings", () => {
      expect(isAbsolutePath(" ")).toBe(false)
      expect(isAbsolutePath("  ")).toBe(false)
    })

    it("rejects path starting with dot-dot alone", () => {
      expect(isAbsolutePath("..")).toBe(false)
    })

    it("rejects path starting with single dot", () => {
      expect(isAbsolutePath(".")).toBe(false)
    })
  })
})

describe("expandHome", () => {
  it("expands a home reference outside the workspace", () => {
    expect(expandHome("~/.config/foo", "/Users/x")).toBe("/Users/x/.config/foo")
  })

  it("expands bare tilde to the home directory", () => {
    expect(expandHome("~", "/Users/x")).toBe("/Users/x")
  })

  it("expands a Windows-style home reference", () => {
    expect(expandHome("~\\.config\\foo", "/Users/x")).toContain("foo")
    expect(expandHome("~\\.config\\foo", "/Users/x")).not.toStartWith("~")
  })

  it("leaves other paths unchanged", () => {
    expect(expandHome("/Users/x/.config/foo", "/Users/x")).toBe("/Users/x/.config/foo")
    expect(expandHome("src/index.ts", "/Users/x")).toBe("src/index.ts")
    expect(expandHome("~other/file.ts", "/Users/x")).toBe("~other/file.ts")
  })
})

describe("contains", () => {
  it("accepts relative paths inside the root", () => {
    expect(contains("/work", "src/a.ts")).toBe(true)
    expect(contains("/work", "./src/a.ts")).toBe(true)
    expect(contains("/work", "a.ts")).toBe(true)
  })

  it("rejects parent traversal that escapes the root", () => {
    expect(contains("/work", "../etc/passwd")).toBe(false)
    expect(contains("/work", "../../secret.ts")).toBe(false)
  })

  it("rejects absolute paths outside the root", () => {
    expect(contains("/work", "/etc/passwd")).toBe(false)
  })

  it("rejects UNC candidates", () => {
    expect(contains("/work", "\\\\server\\share\\file.ts")).toBe(false)
    expect(contains("/work", "//server/share/file.ts")).toBe(false)
  })

  it("rejects empty inputs", () => {
    expect(contains("", "a.ts")).toBe(false)
    expect(contains("/work", "")).toBe(false)
  })
})

describe("escapeGlob", () => {
  it("bracket-escapes dynamic-route filenames", () => {
    expect(escapeGlob("[id].tsx")).toBe("[[]id[]].tsx")
    expect(escapeGlob("[...slug].tsx")).toBe("[[]...slug[]].tsx")
  })

  it("escapes wildcard and brace metacharacters", () => {
    expect(escapeGlob("a*b?.ts")).toBe("a[*]b[?].ts")
    expect(escapeGlob("{x,y}.ts")).toBe("[{]x,y[}].ts")
  })

  it("leaves ordinary filenames unchanged", () => {
    expect(escapeGlob("index.ts")).toBe("index.ts")
    expect(escapeGlob("file-path.test.ts")).toBe("file-path.test.ts")
  })
})
