# Local organization policy lab

This is a local Cloud, UTS, and VS Code setup for testing policy delivery and `/reload`. Use synthetic users and never commit the lab's credentials or generated environment files.

## Resume the existing lab

The prepared Cloud worktree is under the local temporary `kilo/policy-lab.HeRrRh1B/cloud` directory. The signed-in VS Code profile is in sibling directory `kilo/p-zbgPps`. If temporary storage is cleaned, recreate the fixture rather than pointing at an unrelated database or editor profile.

1. Check that ports 3000, 3010, 8800, 8801, 8825, and 8827 are free. Leave Coach Bison and unrelated Cloud sessions alone. Start only the existing lab containers (do not recreate them):

   ```sh
   docker start kilo-policy-curious-app-db kilo-policy-curious-identity-db kilo-policy-curious-redis-1 kilo-policy-curious-redis-http-1 kilo-policy-curious-local-kms-1
   ```

2. In the prepared Cloud worktree, use its configured Node/pnpm toolchain. Run the manager in a separate terminal and start the Cloud app stack:

   ```sh
   ./node_modules/.bin/tsx dev/local/auth/manager.ts
   ```

   ```sh
   KILO_PORT_OFFSET=0 SKIP_STRIPE_API=true PORT=3000 ./node_modules/.bin/tsx dev/local/cli.ts up --no-attach --without=postgres,stripe,redis,redis-http,local-kms,cloudflare-scim-sync app
   ```

   The prepared checkout binds Web and Gateway to loopback and uses app PostgreSQL on 45433, identity PostgreSQL on 55433, and the manager on 8827. It enables `PERMISSION_POLICY_UTS_AUTH` and additive UTS bearer support on Web and Gateway. Check Web at `http://localhost:3000/users/sign_in`, Gateway at `http://localhost:3010/api/v1/models`, and UTS discovery at `http://localhost:8800/.well-known/oauth-authorization-server`.

3. From the Kilo worktree, set `LAB_EDITOR` to the absolute path of the preserved `p-zbgPps` directory and launch without `:clean`:

   ```sh
   KILO_CLI_UTS_ENVIRONMENT=development \
     KILO_CLI_UTS_DEV_ISSUER=http://localhost:8800 \
     KILO_CLI_UTS_DEV_PROFILE=http://localhost:3000/api/profile \
     KILO_CLI_UTS_DEV_GATEWAY=http://localhost:3010/api/v1 \
     KILO_API_URL=http://localhost:3000 \
     bun run extension:isolated -- --preserve-settings --state-dir "$LAB_EDITOR/v" --kilo-storage-dir "$LAB_EDITOR/k"
   ```

   For typecheck watch, run `bun run check-types --watch --preserveWatchOutput` from `packages/kilo-vscode`. Watch mode does not rebuild the CLI.

## Test the policy

- Use Enterprise org `a4f1c2d3-0000-4000-8000-9a1b2c3d4e01`. The local admin is `kilo-policy-admin@example.com`; the VS Code member is `kilo-policy-member@example.com`.
- In local Cloud, open the org's Groups / Policies page. Edit the **VS Code policy smoke test** policy and leave it attached under Defaults.
- Run `/reload` in the isolated VS Code window, then check that `/permission/policy` reports `active` and the expected revision and flags. This verifies delivery, not PostHog network suppression.
- If the profile needs enrollment again, use local UTS email sign-in with the synthetic member and its protected development mail outbox. In VS Code Profile, choose the test organization under **Organization policy** and approve in the local UTS browser. This selects policy scope only; it does not change Gateway inference, billing, or hosted history. Never print the outbox key or credentials.
- To recreate lost fixtures, follow Cloud's `DEVELOPMENT.md` in a dedicated checkout. Migrate both databases and use `dev:seed app:mobile-org-admin` with synthetic users. The test member needs the same account ID and direct org membership in both databases, plus a local UTS email sign-in method. Allowlist the Enterprise org for Organization permission policy and attach a default client policy.

## Stop without deleting state

Close the dedicated VS Code window and stop its watcher, browser, and manager. Verify the `kilo-dev-cloud` tmux session belongs to the prepared lab checkout before stopping it. Stop only the five named lab containers with `docker stop`; do not run Compose `down -v`, remove the databases, or touch `coachbison-db-1`.
