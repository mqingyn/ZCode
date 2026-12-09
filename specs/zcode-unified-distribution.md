# ZCode unified Node distribution

## Product rules

- The Node distribution is named `zcode`, with executable `bin/zcode.mjs` and installed command `zcode`.
- `zcode` starts the existing terminal UI. All arguments except a leading `--web` are forwarded unchanged to the existing CLI (including `tui`, prompt, login, resume and internal protocol commands).
- `zcode --web` starts the existing local HTTP/WebSocket server with bundled Web assets and Agent. Existing Web flags remain available: `--workspace`, `--host`, `--port`, `--open`, `--no-open`, `--token`, `--no-token`.
- Only a leading `--web` selects Web mode; a prompt value containing `--web` must remain CLI input. CLI parsing, locale, permissions and sessions keep their existing owner.
- `zcode --help` includes the Web invocation plus existing CLI help; `zcode --web --help` describes Web flags. `zcode --version` reports the distribution version.
- Web keeps localhost binding, automatic port selection and non-loopback token defaults. TUI inherits the real terminal in the same process; the launcher must not consume its stdin or print Web status.

## Ownership and boundaries

The release scripts own archive assembly and installation. They reuse the CLI's existing `collectSeaTuiAssets` build API for the TUI dependency closure, workspace export rewriting, dependency-version placement, native libraries and workers. This build API is not a new runtime service dependency. Root release scripts are outside the runtime module roots in `architecture-policy.yaml`; the referenced CLI module is legacy and has no module contract.

TUI assets are placed under `agent/node_modules`, preserving package-relative paths and keeping their dependency versions separate from server dependencies. The CLI's built `provider/` config and third-party notices accompany `agent/zcode.cjs`; its external Playwright runtime is also included. Assets for the existing six SEA targets are combined; duplicate paths must have identical hashes or packaging fails. Required missing assets fail the build, including with `--skip-build`.

The launcher imports the existing Agent CLI entry in the same process, setting `process.argv[1]` to that entry so self-spawned CLI workers continue to use the canonical Agent. It introduces no session state, persistence, queue, replay or lease owner. The existing Web server owns its Agent process; the launcher forwards shutdown and observes child exit/error.

```mermaid
sequenceDiagram
    participant User
    participant Launcher as zcode launcher
    participant CLI as Existing CLI / TUI
    participant Server as Existing Web server
    participant Agent as Agent app-server
    User->>Launcher: argv
    alt no leading --web
        Launcher->>CLI: import Agent entry with original arguments and terminal
        CLI->>CLI: existing runtime admission and persistence
    else leading --web
        Launcher->>Server: spawn with workspace, static root and Agent command
        Server->>Agent: existing app-server --stdio lifecycle
        User->>Launcher: shutdown
        Launcher->>Server: SIGTERM
    end
```

## Packaging and migration

- Build with `pnpm build:zcode`; output is `dist/zcode/releases/<version>/zcode-<version>.tar.gz`, plus checksum, `latest.json` and `install.sh`.
- Node remains required, at the version pinned in `mise.toml`. The archive includes TUI assets for macOS, Linux and Windows (arm64/x64); native functionality must be verified per platform rather than inferred from asset presence.
- The archive (and `pnpm build:lite`) ships one shared `node-pty` JS tree for every platform, so `@lydell/node-pty-*` prebuilds may only fill platforms the official `node-pty` package does not ship. They must never overwrite the official darwin/win32 prebuilds, because the platform packages are a different version (resize takes 5 arguments, the official JS passes 3). Linux has no official prebuild, so Linux terminal resize in this shared tree still pairs mismatched JS and native; this is a known limit until the shared `node-pty` version changes.
- Build download URL: `--base-url` overrides `ZCODE_DIST_BASE_URL`; environment overrides `.env.local`, which overrides `.env`. Missing URL fails before building. Installer `ZCODE_DIST_BASE_URL` overrides its embedded default.
- Installer `ZCODE_DIST_HOME` overrides `~/.zcode/runtime`; `ZCODE_DIST_BIN_DIR` overrides `~/.local/bin`. These release-only variables do not change CLI/session data directories. Installation writes the `zcode` launcher and preserves existing user data.
- `pnpm build:zcode` coexists with the existing `pnpm build:lite` (`scripts/build-zcode-lite.mjs`), which internal CI and release flows may still use; the two commands produce separate outputs (`dist/zcode` and `dist/zcode-lite`) and neither changes the other. Do not automatically delete old Lite installations. Retiring Lite requires confirming that no internal pipeline still depends on it.

## Acceptance and validation

1. Launcher process tests prove default CLI routing, unchanged CLI arguments, help/version, exit-code propagation and no Web startup in TUI mode.
2. Web process tests prove leading flag routing, workspace/static-root/Agent configuration, invalid arguments, help and shutdown behavior without requiring a model or network service.
3. Installer test uses a local fixture archive to prove the installed command is `zcode` and defaults to CLI while forwarding `--web`.
4. Build a real release, extract outside the repository, unset workspace module fallbacks, import its TUI/native runtime and interact with it through a pseudo-terminal. Verify first render and clean keyboard exit without sending a model prompt.
5. Start the same extracted release with `--web`; verify HTML, `/api/server-info`, workspace and WebSocket connection, then stop it.
6. Run root typecheck, lint and architecture checks. Report actual platform and any unexecuted cross-platform or model-call paths.

## Recorded validation (2026-09-20, open-source branch)

- `node --test scripts/zcode-distribution.test.mjs`: 5 process/installer tests passed.
- `pnpm build:zcode --base-url https://downloads.example.com/zcode/`: complete CLI, server and Web build passed. Final assembly was repeated with `--skip-build` after adding the CLI sidecar config.
- `node scripts/zcode-distribution-smoke.mjs dist/zcode/releases/3.14.0/zcode-3.14.0.tar.gz`: passed on macOS arm64, Node 24.14.0, outside the repository with an isolated data directory. Covers native TUI import, initialized screen, keyboard exit, Web HTML, server-info, workspace, WebSocket and shutdown. Exit code 0; no model prompt sent.
- Root `pnpm typecheck`, `pnpm lint` and `pnpm architecture:check --changed` passed; lint retains existing repository warnings.
- Cross-platform assets were collected, but Linux, Windows and macOS x64 execution were not tested. WebSocket connectivity is checked; an authenticated model conversation and browser GUI E2E are outside this packaging smoke test.
- Third-party notice freshness check passed after regenerating the root package manifest hash; the repository still reports 14 pre-existing material-review items, so this is not a strict release-compliance approval.

## Recorded validation (2026-09-24, closed repository `closed/infra-absorb`)

- `node --test scripts/zcode-distribution.test.mjs`: 5 process/installer tests passed.
- `pnpm build:zcode --base-url http://downloads.example.invalid/zcode/`: CLI, server and Web builds passed; assembly first failed because `@zcode/shared` has no build script and its `dist/` only exists after root `pnpm typecheck` (`tsc -b` emit). After `pnpm typecheck`, assembly with `--skip-build` passed. Running `pnpm typecheck` after the server build overwrites `packages/server/dist/entry-http.js` with the unbundled `tsc` output, so rebuild the server before assembling.
- The server HTTP bundle inlined `yauzl` and crashed on load (`Dynamic require of "fs" is not supported`); `yauzl` is now external and declared by `@zcode/server`, and both this distribution and `build:lite` copy it.
- `node scripts/zcode-distribution-smoke.mjs dist/zcode/releases/3.14.3/zcode-3.14.3.tar.gz`: passed on macOS arm64, Node 24.14.0 (native TUI import, initialized render, keyboard exit, Web HTML, server-info, workspace, WebSocket, shutdown). The TUI readiness check now strips terminal control sequences because the renderer interleaves them between characters.
- Linux, Windows and macOS x64 execution were not tested.

## Onyx desktop CLI runtime

### Product rules

- The desktop app ships two independent agent chains: the in-app Agent runs on Electron's Node (app-server, never loads the TUI), while the installed `onyx` command runs CLI and TUI on a bundled standalone Node executing `Resources/glm/zcode.cjs`.
- The bundled Node exists because Electron's V8 memory cage rejects `napi_create_external_arraybuffer`, which `unsafe-pointer` (a TUI terminal-rendering native dependency) calls; Electron-as-node fails at runtime with `Failed to create external ArrayBuffer` even when every file is present.
- The TUI runtime closure (`@zcode/tui` plus its workspace and native dependencies) is staged into `Resources/glm/node_modules` by reusing the release collector `collectSeaTuiAssets`. The desktop app-server path never loads the TUI, so upstream ships none and Onyx stages it itself.
- The `Resources/glm/onyx` launcher resolves the bundled Node and `zcode.cjs` relative to its own location, sets `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` when `Resources/config/provider/zcode-builtin.json` exists, and stays valid after the app moves.
- The Help menu item「安装 onyx 命令行工具」writes `~/.local/bin/onyx` as a thin pointer (`exec '<app>/Contents/Resources/glm/onyx' "$@"`). It touches no shell rc file and no PATH; the completion dialog prints the `export PATH` line when `~/.local/bin` is missing from PATH.
- Bundled Node staging runs only on registered platforms (`BUNDLED_NODE_ARCHIVES`, currently `darwin-arm64`); other platforms stage the TUI but ship no bundled Node and no launcher. The Node download honours `ZCODE_NODE_DIST_MIRROR` (default `https://cdn.npmmirror.com/binaries/node`) and is verified against a pinned SHA-256 before extraction.
- `signIgnore` keeps skipping `Contents/Resources/glm` but no longer skips `glm/node_modules` or `glm/node-runtime`, so the bundled natives and the Node binary join the macOS signing pass when signing is enabled.
- Packaging fails when the staged TUI entry is missing, so an install package that errors on first launch is never produced.

### Ownership and boundaries

- Staging and build order: `packages/desktop/scripts/stage-agent-bundle.mjs` (`stageAgentTuiRuntime`, `stageAgentNodeRuntime`), `prepare-agent-node-bundle.mjs` (`buildTuiRuntime`), `scripts/build-desktop-agent-cli.mjs` (build manifest).
- Packaging: `packages/desktop/electron-builder.config.js` (`afterPack` copies `glm/node_modules`, the bundled Node and the launcher; `signIgnore` scope).
- Command install: `packages/desktop/scripts/onyx-cli-command.mjs` (command content, file write, PATH detection; Electron-free and injectable bin dir) and `packages/desktop/src/main/installOnyxCliCommand.ts` (launcher check, dialogs); menu wiring in `desktopApplicationMenu.ts` / `desktopCommandHandlers.ts` / `packages/shared/src/platform.ts` / `packages/shared/src/desktopMenu.ts`.
- Regression: `scripts/test/desktop-tui-runtime.test.mjs`, registered in `test:engineering-tools`.
- The desktop Agent chain and the remote Source Server chain keep their existing owners; nothing here adds session, queue, snapshot or persistence state.

### Acceptance and validation

1. The packaged app contains `Resources/glm/node_modules/@zcode/tui`, and on registered platforms `Resources/glm/node-runtime/bin/node` and `Resources/glm/onyx`; `afterPack` fails the build when the TUI entry is missing.
2. From a pseudo-terminal the installed command renders the TUI first frame, exits cleanly on Ctrl+C with exit code 0, and shows neither `Cannot find package '@zcode/tui'` nor `Failed to create external ArrayBuffer`.
3. A direct check runs the previously failing native call (an `unsafe-pointer` external buffer) on the bundled Node.
4. The menu item writes `~/.local/bin/onyx` (mode 0755) pointing at the launcher; re-running the menu after moving or updating the app refreshes it.
5. `pnpm typecheck`, `pnpm lint` and `pnpm architecture:check --changed` pass, and the engineering regression test passes.
