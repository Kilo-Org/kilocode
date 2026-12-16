import { Environment } from "@opencode/core/environment/index"
import { FileSystem } from "@opencode/core/filesystem"
import { Location } from "@opencode/core/location"
import { Effect } from "effect"

// A warm Location skips the filesystem check at boot. Only a confirmed missing
// directory should replace the session composer with the recovery picker.
export const checkLocationDirectory = Effect.gen(function* () {
  const environment = yield* Environment.Service
  if (!environment.local) return
  const location = yield* Location.Service
  yield* Environment.typeFollowing(environment.files, location.directory).pipe(
    Effect.catchTag("Environment.Failed", () => Effect.void),
    Effect.mapError((cause) => new FileSystem.DirectoryNotFoundError({ directory: location.directory, cause })),
  )
})
