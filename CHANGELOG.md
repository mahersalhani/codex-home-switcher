# Change Log

All notable changes to Codex Home Switcher are documented in this file.

## 0.0.1

Initial release.

- Manage named Codex profiles mapped to separate `CODEX_HOME` directories.
- Persist the selected profile per VS Code workspace/window when possible.
- Apply the active `CODEX_HOME` to newly created integrated terminals.
- Open an isolated VS Code window with the active `CODEX_HOME` for Codex sidebar/chat sessions.
- Show the active Codex profile in the VS Code status bar.
- Provide profile creation, selection, reset, folder opening, diagnostics, and dedicated Codex terminal commands.
- Include diagnostics for folder existence, `auth.json`, permissions, symlinks, remote context, workspace trust, Codex extension state, Codex CLI availability, and launcher resolution.
- Avoid destructive behavior; deleting a profile removes only extension metadata.
