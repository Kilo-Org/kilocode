import { enroll, localAccount } from "../../../opencode/src/kilocode/account/local"

const signal = new AbortController().signal
const display = () => undefined
const open = async () => undefined

await localAccount((store, oauth) =>
  enroll(
    store,
    oauth,
    "device",
    display,
    open,
    signal,
    async (grant) => {
      const validated = await oauth.profile(grant, signal)
      return { result: validated.profile.email, subject: grant.sub }
    },
    false,
    { interactivePolicy: false },
  ),
)
