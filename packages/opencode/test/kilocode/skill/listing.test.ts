import { describe, expect, test } from "bun:test"
import { Skill } from "../../../src/skill"
import * as SkillListing from "../../../src/kilocode/skill/listing"

const skill = (name: string, description?: string): Skill.Info => ({
  name,
  description,
  location: `/skills/${name}/SKILL.md`,
  content: `# ${name}`,
})

const long =
  "Handles the first part of the job, covering setup, validation, and the opening checks before any work starts. Then it goes on to cover a great many other details that only matter once the skill is loaded and read in full."

const catalog = (count: number) =>
  Array.from({ length: count }, (_, i) => skill(`skill-${String(i).padStart(4, "0")}`, long))

describe("SkillListing.format", () => {
  test("returns the unchanged verbose listing when it fits the budget", () => {
    const list = [skill("beta", "Second skill."), skill("alpha", "First skill.")]
    const full = Skill.fmt(list, { verbose: true })

    // Same text as before the budget existed, with locations
    expect(SkillListing.format(list)).toBe(full)
    expect(full).toContain("<location>/skills/alpha/SKILL.md</location>")
    // An explicit budget at the exact size still keeps the verbose listing
    expect(SkillListing.format(list, full.length)).toBe(full)
  })

  test("drops locations, then shortens descriptions, then keeps names only as the budget shrinks", () => {
    const list = catalog(200)
    const full = Skill.fmt(list, { verbose: true })

    // Locations go first; full descriptions stay
    const compact = SkillListing.format(list, full.length - 1)
    expect(compact).not.toContain("<location>")
    expect(compact).toContain(`- skill-0000: ${long}`)
    expect(compact.length).toBeLessThan(full.length)

    // Descriptions are cut to their first sentence
    const first = SkillListing.format(list, compact.length - 1)
    expect(first).toContain("- skill-0000: Handles the first part of the job, covering setup, validation, and the opening checks before any work starts.\n")
    expect(first).not.toContain("great many other details")

    // Below that, descriptions are cut further at a word boundary, still within budget
    const budget = first.length - 200 * 10
    const cut = SkillListing.format(list, budget)
    expect(cut.length).toBeLessThanOrEqual(budget)
    expect(cut).toMatch(/- skill-0000: Handles the first part of the job, covering [^\n]*\S…\n/)
    expect(cut).not.toContain("work starts.")

    // When descriptions would be too short to be useful, only names remain
    const names = SkillListing.format(list, 200 * 20)
    expect(names).toContain("- skill-0000\n")
    expect(names).not.toContain("Handles")
  })

  test("keeps every skill listed by name in every tier", () => {
    const list = catalog(300)
    for (const budget of [Infinity, 60_000, 40_000, 20_000, 1]) {
      const text = SkillListing.format(list, budget)
      for (const item of list) expect(text).toContain(item.name)
      expect(text.split("<available_skills>").length - 1).toBe(1)
    }
  })

  test("collapses multi-line descriptions and skips skills without one", () => {
    const list = [skill("multi", "Line one\n  continues here.  Second sentence."), skill("bare"), ...catalog(100)]
    const text = SkillListing.format(list, Skill.fmt(list, { verbose: true }).length - 1)

    // One line per skill; undescribed skills stay out, as in the verbose listing
    expect(text).toContain("- multi: Line one continues here. Second sentence.\n")
    expect(text).not.toContain("bare")
  })

  test("uses the default budget when none is configured", () => {
    const list = catalog(1_000)
    expect(Skill.fmt(list, { verbose: true }).length).toBeGreaterThan(SkillListing.DEFAULT_BUDGET)
    expect(SkillListing.format(list).length).toBeLessThanOrEqual(SkillListing.DEFAULT_BUDGET)
  })
})
