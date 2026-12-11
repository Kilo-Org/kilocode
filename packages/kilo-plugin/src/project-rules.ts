import { Config } from "@opencode/core/config"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { projectMarkdown } from "@opencode/core/kilocode/config/project-markdown"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { Effect, Option, Stream } from "effect"
import path from "node:path"

const folders = ["rules", "rules-code", "rules-architect", "rules-ask", "rules-debug", "rules-orchestrator"]

export const KiloProjectRules = define({
  id: "kilocode.project-rules",
  effect: Effect.fn(function* (ctx) {
    if (!KiloConfigFiles.releaseNames || ctx.location.workspaceID) return
    const config = Option.getOrUndefined(yield* Effect.serviceOption(Config.Service))
    const discovery = Option.getOrUndefined(yield* Effect.serviceOption(InstructionDiscovery.Service))
    if (!config || !discovery?.project) return
    const project = ctx.location.directory
    const root = ctx.location.project.directory
    const scope = root === path.parse(root).root ? project : root
    const directory = path.join(project, ".kilo")
    const current = { files: [] as InstructionDiscovery.File[], references: new Set<string>() }
    const load = Effect.fnUntraced(function* () {
      const entries = yield* config.entries()
      const references = new Set<string>()
      // These directory names identify shared instruction sources, not an agent selection predicate.
      const active = entries.some((entry) => entry.type === "directory" && entry.path === directory)
      const groups = active
        ? yield* Effect.promise(() =>
            Promise.all(folders.map((folder) => projectMarkdown(project, folder, references, scope))),
          )
        : []
      current.references = references
      current.files = groups.flat().filter((file) => file.content)
    })
    yield* Stream.merge(
      config
        .changes()
        .pipe(
          Stream.filter(
            (update) =>
              current.references.has(update.path) ||
              folders.includes(path.relative(directory, update.path).split(path.sep)[0]),
          ),
        ),
      ctx.event.subscribe({ types: ["config.updated"] }),
    ).pipe(
      Stream.debounce("100 millis"),
      Stream.runForEach(() => load().pipe(Effect.andThen(discovery.reload()))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* load()
    yield* discovery.transform((editor) => {
      for (const file of current.files) editor.add(new InstructionDiscovery.File(file))
    })
  }),
})
