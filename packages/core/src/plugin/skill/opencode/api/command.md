# command

## GET /api/command

Retrieve currently registered commands.

Returns: `{ location: Location.PublicRef; data: Command.Info[] }`

## Types

- `Command.Info`: `{ name: string; description?: string; template?: string; model?: string | { providerID, model, variant } }`
- `Location.PublicRef`: `{ directory: string }`
