# Codex Home Switcher

Codex Home Switcher is a VS Code extension that launches VS Code with a selected `CODEX_HOME`, helping you use different Codex homes in different VS Code workspaces/windows.

It manages named profiles such as:

- `Personal` -> `~/.codex-personal`
- `Work` -> `~/.codex-work`
- default -> `~/.codex`

The extension is intentionally conservative. It never copies, edits, or deletes Codex `auth.json` files.

## What It Can And Cannot Do

VS Code extensions can set environment variables for newly created integrated terminals through the VS Code terminal environment APIs. This extension uses that supported path to set `CODEX_HOME` for new terminals in the current workspace/window.

VS Code extensions cannot reliably change the environment of:

- already-running integrated terminals
- already-running extension hosts
- already-running child processes
- the official Codex extension process after it has already started, unless Codex itself exposes a reload/runtime API

After switching profiles, new integrated terminals receive the selected `CODEX_HOME`. For the Codex sidebar/chat extension, use `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME`.

## Commands

- `Codex Home: Select Profile`
- `Codex Home: Create Profile`
- `Codex Home: Open Active CODEX_HOME Folder`
- `Codex Home: Reset to Default`
- `Codex Home: Show Diagnostics`
- `Codex Home: New Codex Terminal`
- `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME`

Profile rename and delete actions are available from `Codex Home: Select Profile`.

## Usage

1. Run `Codex Home: Create Profile`.
2. Enter a name such as `Personal` or `Work`.
3. Confirm or edit the generated folder path.
4. If the folder does not exist, choose whether to create it.
5. Use `Codex Home: New Codex Terminal` or open a new integrated terminal.
6. Sign in with Codex in that terminal if the selected `CODEX_HOME` does not have `auth.json` yet.

The status bar shows the active profile as `Codex: <profile>`. Click it to switch profiles or manage profile metadata.

## Codex Sidebar / Chat Sessions

The official Codex sidebar/chat extension reads its environment when its VS Code process starts. A normal window reload does not guarantee a new OS process or a new parent environment.

Use this command when you want the Codex sidebar/chat UI to use the selected profile:

```text
Codex Home: Open Isolated VS Code Window with Active CODEX_HOME
```

The command starts a separate VS Code window with:

- `CODEX_HOME` set to the active Codex Home Switcher profile
- the current workspace/folder reopened
- an isolated VS Code `--user-data-dir` for that Codex profile
- your normal extensions directory passed through with `--extensions-dir` when it can be found
- safe UI settings copied from your normal VS Code user data, including `settings.json`, `keybindings.json`, and snippets

The isolated `--user-data-dir` is intentional for side-by-side windows. Without it, VS Code may route the new window request to an already-running app process, which keeps the old environment.

Here, "isolated" primarily means the separate VS Code process and user-data context needed to launch with the selected `CODEX_HOME`. It is not complete security isolation. Codex Home Switcher intentionally reuses your installed extensions and normal broader environment so the new window remains familiar.

To preserve the existing GitHub Copilot experience, Codex Home Switcher also copies global storage for these extensions into the profile-specific user-data directory:

- `github.copilot`
- `github.copilot-chat`

Other extension global storage, account sign-ins, Settings Sync state, and secure storage are not copied. Copilot and Copilot Chat global storage may contain persistent state, potentially including session- or conversation-related data.

Do not treat a Codex Home Switcher window as an OS-level, credential-level, or general personal/work security sandbox. If you require strict separation, use stronger isolation such as separate OS users, virtual machines, or containers.

If the command cannot find a launcher, install the `code` shell command from VS Code:

```text
Command Palette -> Shell Command: Install 'code' command in PATH
```

On Windows, the command searches for launchers in this order:

- `code`, `code-insiders`, or `codium` on `PATH`
- user installs under `%LOCALAPPDATA%\Programs`
- system installs under `%ProgramFiles%` or `%ProgramFiles(x86)%`

It supports both `Code.exe` and VS Code's `bin\code.cmd` launcher.

## Storage Model

Profiles are stored in VS Code global extension state on the local machine:

```json
{
  "id": "work-...",
  "name": "Work",
  "codexHomePath": "/Users/you/.codex-work",
  "createdAt": "2026-05-11T00:00:00.000Z",
  "updatedAt": "2026-05-11T00:00:00.000Z"
}
```

The active profile id is stored in VS Code workspace state, so each workspace/window can remember a different active profile when VS Code can persist workspace state.

Profile paths are not added to Settings Sync because they are machine-specific.

## Safety

Deleting a profile deletes only this extension's profile metadata. It does not delete the `CODEX_HOME` directory, `auth.json`, sessions, config files, skills, MCP settings, or any other Codex data.

The extension does not modify `.vscode/settings.json` automatically.

The extension does not copy credentials between profiles. Codex auth files can contain refresh/session data that should not be duplicated casually.

## Diagnostics

Run `Codex Home: Show Diagnostics` to inspect:

- active profile and path
- folder existence
- `auth.json` presence
- read/write permissions
- symlink information
- VS Code remote context
- workspace trust
- current terminal environment mutator
- official Codex extension install/active state
- Codex CLI availability, when `codex --version` can be executed
- profile-window launcher path and shared extensions directory

## Remote Windows

This extension runs as a workspace extension. In Remote SSH, WSL, and Dev Containers, paths are interpreted on the remote/workspace side. For example, `~/.codex-work` points to the remote user's home directory in a remote window, not necessarily your local machine.

## Multi-root Workspaces

Version 1 uses one active Codex profile per VS Code window/workspace. It does not support different profiles for different root folders in the same multi-root workspace.

## macOS Dock Launches

Launching VS Code from the macOS Dock may produce a different inherited environment than launching `code` from a terminal. Codex Home Switcher avoids relying on shell startup files for new integrated terminals by using VS Code's terminal environment API, but already-running VS Code and extension processes still keep the environment they started with.

## Windows Notes

Codex supports Windows, but some workflows may prefer WSL2. In WSL windows, use Linux/WSL paths such as `/home/you/.codex-work`. In native Windows windows, use Windows paths such as `C:\Users\you\.codex-work`.

Paths with spaces are supported because the extension passes environment variables through VS Code APIs rather than shell-quoting them.

For Codex sidebar/chat, `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME` launches VS Code with the active `CODEX_HOME`. Native Windows windows use Windows paths. WSL windows should use the WSL-side extension host and WSL paths.

## Troubleshooting

### The status bar changed, but Codex sidebar still uses the old account

Run `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME`. Already-running VS Code and Codex processes keep their original environment, so a normal reload is not enough.

### New terminals do not show the expected CODEX_HOME

Open a brand-new integrated terminal after switching profiles. Existing terminals do not receive environment changes retroactively.

You can also run `Codex Home: New Codex Terminal`, which creates a terminal with the active `CODEX_HOME` explicitly set.

### The folder is missing

Run `Codex Home: Open Active CODEX_HOME Folder` and choose `Create Folder`, or edit/recreate the profile with the intended path.

### auth.json is missing

Sign in to Codex while the desired profile is active. The extension will not copy auth from another profile.

### The Codex extension is missing

Install the official `OpenAI.chatgpt` / `openai.chatgpt` Codex extension from the Visual Studio Marketplace. Codex Home Switcher can still manage terminal `CODEX_HOME` without it.

## Development

Install dependencies:

```sh
npm install
```

Compile:

```sh
npm run compile
```

Run tests:

```sh
npm test
```

Manual verification:

- Create, switch, rename, and delete a profile.
- Confirm the status bar updates.
- Confirm a new terminal receives `CODEX_HOME`.
- Confirm `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME` opens a separate side-by-side window for the active profile.
- Confirm reset removes the terminal environment mutator.
- Confirm diagnostics handles missing folders, missing `auth.json`, symlinks, paths with spaces, and missing Codex extension.
