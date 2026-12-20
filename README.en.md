<p align="center">
  <img src="docs/brand/logo-mark.png" alt="" width="96">
</p>

<h1 align="center">Rascal</h1>

<p align="center">
  <strong>A desktop workspace for coding with AI agents without losing control of your repository.</strong>
</p>

<p align="center">
  <img alt="Platform: Windows 11" src="https://img.shields.io/badge/platform-Windows%2011-0D0F14">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-0D0F14">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-0D0F14">
  <img alt="Agents: Claude Code and OpenCode" src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20OpenCode-0D0F14">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-0D0F14">
  <img alt="Status: pre-alpha" src="https://img.shields.io/badge/status-pre--alpha-B4552D">
  <a href="#get-involved"><img alt="Contributors wanted" src="https://img.shields.io/badge/contributors-wanted-2F8F5B"></a>
</p>

<p align="center"><a href="README.md">Español</a> · <a href="#screenshots">Screenshots</a> · <a href="#getting-started">Getting started</a> · <a href="#get-involved">Get involved</a></p>

<p align="center">
  <img src="docs/screenshots/01-build.webp" alt="Rascal in Build: Claude explains the Recetario project and creates task REC-3 in the Tasks panel" width="900">
</p>

Rascal brings together in one window what is usually spread across your editor, several terminals, the agent and Git. You hand the work to **Claude Code** or **OpenCode**. Each attempt works in its own git worktree, sensitive actions wait for your approval, and a task only closes with evidence: a check that passed on exactly the changes you are about to accept. Then you merge with one click, with no push and without touching your own work.

> **Status:** pre-alpha. Its author uses it every day on Windows 11, it has end-to-end tests, and it is looking for people who want to build it together. There are no installers yet and the data format may change.

> **Language:** the app's interface and docs are in Spanish for now. Translating the UI is one of the open tasks.

## Screenshots

Screenshots of the real app driving **real Claude Code and OpenCode** on a sample project, "Recetario" (a small recipe site). They are generated with `pnpm shots` ([how](#reproducible-screenshots)).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/02-tarea-a-peticion.webp" alt="Starting a task drafts the request with its acceptance criterion"><br><b>From task to request.</b> "Start" drafts the request with the task key and criterion; the attempt is created when you send.</td>
    <td width="50%"><img src="docs/screenshots/03-aprobacion.webp" alt="Claude asks permission to edit recetas.js"><br><b>You approve.</b> In Manual mode every edit and every command waits for your permission, with the exact path.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04-conversacion.webp" alt="Conversation with the turn's changes and the task moved to review"><br><b>Reads like a chat.</b> Markdown replies, grouped actions, changed files, and the task moving itself to "In review" with its evidence.</td>
    <td><img src="docs/screenshots/05-revision.webp" alt="Review panel with the diff and the passing check"><br><b>Review with evidence.</b> Per-file diff, line comments, and the project's check run on those very changes.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/06-integrado.webp" alt="Attempt approved, closed and merged into main"><br><b>One-click merge.</b> What you approved becomes a commit; the merge is computed in memory and touches nothing on conflict.</td>
    <td><img src="docs/screenshots/07-modelos.webp" alt="Model picker with Claude Code and OpenCode and the recommendation for the task"><br><b>One picker for every model.</b> Claude Code and OpenCode together, searchable, with a recommendation for the kind of task.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/08-opencode.webp" alt="OpenCode working in its own attempt"><br><b>OpenCode as a second agent.</b> Cheap or free models for mechanical work, with their own permission mode.</td>
    <td><img src="docs/screenshots/09-design.webp" alt="Design with the Recetario preview at mobile width"><br><b>Design.</b> Your app in the Preview at mobile, tablet or desktop width, with its console and "Send to Claude".</td>
  </tr>
</table>

## Why

Coding agents already write good changes. The hard part is everything else: knowing which folder they touched, which commands they ran, whether the tests passed on the final version and not an earlier one, and how to bring that into your branch without clobbering your work. Rascal handles that part.

- **Isolation.** Each attempt lives in its own worktree and `rascal/<task>-<n>` branch. Your checkout is untouched while the agent works.
- **Explicit approval.** Agent edits and commands are approved or rejected from the panel, one by one, or you pick a mode that asks less.
- **Evidence, not promises.** The project's check runs on the worktree and records a SHA-256 fingerprint of the changes. If anything changes afterwards, the result no longer counts.
- **Safe merge.** Approving commits what you reviewed. Merging into your branch is one click: Rascal computes the merge in memory and touches nothing if there is a conflict or it would overwrite local changes. It never pushes.
- **The right model for each task.** Claude Code for planning and hard problems; OpenCode with cheap or free models for mechanical work. Rascal suggests which, based on the task, without spending tokens.
- **Contained processes.** Agents, checks and services run inside Windows Job Objects. Stopping means no process is left alive, and that is confirmed.

## Features

| Area | What it does |
|---|---|
| **Agents** | **Claude Code** (`claude -p`, stream-json) and **OpenCode** (`opencode acp`) in the Session panel behind one contract: turns, approvals, confirmed cancellation, conversations that resume after a restart, and Markdown replies. Permission mode, model and effort change live. Claude account usage (5-hour and weekly limits) and conversation memory. Codex (`codex app-server`) behind the same contract, paused. |
| **Models** | One picker for Claude Code and OpenCode, grouped by provider and searchable. "Recommended for…" suggests a model for the kind of task ([table and sources](docs/product/RECOMENDACION-MODELOS.md)); free models warn that they may use your data. Picking the other agent's model prepares a new attempt. |
| **Permissions** | Manual, Edit without asking, Plan, Auto (Claude) and Full access, which asks for confirmation. With OpenCode every action is requested and Rascal answers by mode: edits inside the worktree yes; commands, web and files outside no. |
| **Tasks for the agent** | Rascal serves Claude its own MCP tools: list and read tasks, create and edit them, set their state and prepare an attempt. When Claude finishes a task and checks its criterion, it moves it to "In review" with the evidence. |
| **Conversation** | "Thinking…" with elapsed time, steady streaming, consecutive actions as one plain-language line with added and removed lines, images the agent reads shown inline, a "N files changed" card per turn, copy buttons, and quick replies when the agent ends with a question. |
| **Composer** | Typing already creates the attempt from the branch you choose. ↑/↓ cycle through previous requests like a terminal. Long pastes become attachments with a preview. Messages typed while the agent works are queued. It suggests a fresh conversation when the current one is heavy or its cache expired, to spend less. |
| **Tasks** | Stable keys (`REC-1`) and acceptance criteria. State is derived from attempts and the roadmap is exported to `docs/rascal-tasks.md` with conflict detection. |
| **Attempts** | One worktree and branch per attempt from the base you pick. SQLite lock, reconciliation on start, per-file diff (unified or side by side) and review fingerprint. |
| **Review** | Files with their counts, a "seen" mark that clears itself if the file changes, the diff next to the check and "Approve and close". Comment any line by clicking its number; "Request changes" sends the comments to the agent. |
| **Design** | References and Preview side by side: browse any site with your session kept, capture or crop, extract the palette in HEX and OKLCH; preview your dev server at mobile, tablet or desktop width with grid, light or dark scheme and its console. "Send to Claude" puts the capture, viewport and errors in the composer. |
| **Check and close** | One command per project, validated and time-limited. Closing requires the latest check to have passed and still be current. |
| **Terminals and services** | Real terminals (ConPTY) with persistent scrollback. Project services (dev server, API) with logs and confirmed stop. |
| **Desktop** | Notifications when the agent needs approval or finishes. Open the project or attempt in VS Code. Dockable panels per activity (Build, Review, Design) and saved spaces. |
| **Accessibility** | The conversation announces each complete reply, not each fragment. Pickers expose their value to screen readers. Reduced motion is respected. Keyboard first (Alt+M model, Alt+P permissions, Alt+E effort). |

## Requirements

- Windows 11
- Stable [Rust](https://rustup.rs) with the MSVC build tools
- Node.js 24 and [pnpm](https://pnpm.io) (`corepack enable` uses the version pinned in `package.json`)
- Git 2.38 or later (merging uses `git merge-tree --write-tree`)
- [Claude Code](https://code.claude.com), signed in (`claude auth login`)
- Optional: [OpenCode](https://opencode.ai) for the second agent and its models (`opencode auth login`)

## Getting started

```powershell
git clone https://github.com/ddturizo-eng/rascal.git
cd rascal
pnpm install
pnpm tauri dev
```

Then, in the app:

1. Register a project: the Git repository you want to work on.
2. In **Ajustes** (Settings), set the check (for example `pnpm test`) and, optionally, services.
3. Create a task with its acceptance criterion and press **Empezar** (Start), or just type in Session.
4. Review the diff, run the check and press **Aprobar y cerrar** (Approve and close).
5. Press **Integrar en `<your branch>`** (Merge). Pushing is still up to you.

> **Security:** Rascal runs the commands of the projects you register: the check, the services and whatever the agent asks for and you approve. Only register repositories you trust.

## Get involved

Rascal is a small open project: every bit of help shows. You don't need to know Rust; there is UI, testing, documentation and design work too.

**Where help is most needed:**

- **macOS and Linux.** It only runs on Windows today (Job Objects, ConPTY, Mica). The core is separated to keep a port manageable.
- **Installer and signed releases** with Tauri's bundler.
- **UI and usability**, so that non-experts understand every control at first sight.
- **More agents** behind the same contract (`AgentSession`): Codex, Gemini CLI, Aider…
- **End-to-end tests** for flows not covered yet, and **docs** for getting started.
- **Translating** the interface (it is Spanish only today).

**How to start:**

1. Browse the [open issues](https://github.com/ddturizo-eng/rascal/issues), especially those labelled `good first issue`, or open one saying what you would like to work on. English is welcome.
2. Read [CONTRIBUTING.md](CONTRIBUTING.md): setup, tests that must pass, and guidelines.
3. Fork, create a `feature/…` branch and open a pull request against `develop`.

## Development

```powershell
pnpm typecheck
pnpm test:ui
cargo test -p rascal-core
cargo clippy -p rascal-core
pnpm e2e
```

`pnpm e2e` launches the real app with isolated data and simulated agents and drives it over CDP: task, attempt, approval, diff, check, close, merge, roadmap, notifications, conversation, OpenCode, Design, settings and project registration. `--keep` saves a screenshot per step.

### Reproducible screenshots

```powershell
pnpm shots
```

Creates "Recetario" in `%USERPROFILE%\.rascal-lab`, opens Rascal with isolated data and drives it with **your** Claude Code and OpenCode (it uses some quota). The screenshots in this README come from there, in `docs/screenshots`. Needs `ffmpeg` on the PATH for WebP. `pnpm shots -- --solo opencode,design` repeats only those parts.

## Architecture

```
ui/                 React 19 · dockview · xterm.js · CodeMirror 6
   │  Tauri commands and events
src-tauri/          desktop app: state, commands, notifications
   │
crates/rascal-core  UI-free core
   ├─ contained     Job Objects, process registry, confirmed shutdown
   ├─ claude        Claude Code (stream-json) and the task MCP tools
   ├─ codex         JSON-RPC client (app-server and ACP), also used by OpenCode
   ├─ opencode      OpenCode over ACP: models, modes and permissions
   ├─ attempt/git   attempts, worktrees, fingerprinted review, commit and merge
   ├─ check/task    check with evidence, tasks and Markdown roadmap
   └─ pty/services  ConPTY terminals and supervised services
```

The core doesn't depend on Tauri and is tested on its own. Decisions live in [`docs/product`](docs/product) (ADRs and specs, in Spanish) and what each prototype taught in [`docs/spikes`](docs/spikes).

## Roadmap

- [x] Full cycle: task, attempt, approval, check, close and merge
- [x] Start by typing: the composer creates the attempt and drafts the request from the task
- [x] Second agent in real use: OpenCode with its models and permission modes
- [ ] Plan with Claude and run the plan with a cheap model in the same attempt
- [ ] Two agents at once on the same project
- [ ] macOS and Linux
- [ ] Installer and signed releases

Up-to-date status (Spanish) is in [docs/HANDOFF.md](docs/HANDOFF.md).

## License

[MIT](LICENSE) © 2026 ddturizo-eng.
