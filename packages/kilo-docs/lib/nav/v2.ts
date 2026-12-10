import { NavSection } from "../types"

export const V2Nav: NavSection[] = [
  {
    title: "Kilo v2",
    links: [
      { href: "/v2", children: "Overview" },
      { href: "/v2/whats-changed", children: "What Changed from v1" },
      { href: "/v2/config", children: "Configuration" },
      { href: "/v2/enterprise", children: "Enterprise" },
    ],
  },
]
