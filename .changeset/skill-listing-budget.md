---
"@kilocode/cli": minor
---

Keep the skill listing in the system prompt within a character budget so large skill collections no longer overflow the context window. When the full listing is too long, Kilo drops skill locations and then shortens descriptions, keeping the name of every skill that has a description. Set `skills.listing_budget` to change the limit (default 100,000 characters).
