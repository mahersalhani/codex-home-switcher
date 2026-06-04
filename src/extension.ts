import * as childProcess from "node:child_process";
import { constants as fsConstants, existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as util from "node:util";
import * as os from "node:os";
import * as vscode from "vscode";
import {
  CODEX_HOME_ENV,
  CodexProfile,
  DEFAULT_CODEX_HOME,
  FolderDiagnostics,
  ProfileStore,
  activeCodexHomePath,
  buildProfileDiagnostics,
  classifyFolderDiagnostics,
  createProfile,
  defaultProfilePath,
  deleteProfile,
  ensureUniqueProfileName,
  findProfile,
  normalizeCodexHomePath,
  normalizeStore,
  profileLabel,
  renameProfile,
  replaceProfile,
  withProfile,
} from "./core";
import {
  LAUNCHED_PROFILE_NAME_ENV,
  LAUNCHED_PROFILE_PATH_ENV,
  buildCleanLauncherEnv,
} from "./launcher";

const STORE_KEY = "codexHome.profiles";
const ACTIVE_PROFILE_KEY = "codexHome.activeProfileId";
const CODEX_EXTENSION_IDS = ["OpenAI.chatgpt", "openai.chatgpt"];
const execFile = util.promisify(childProcess.execFile);
const spawn = childProcess.spawn;

interface VsCodeLauncher {
  command: string;
  source: string;
  shell?: boolean;
}

type LauncherOutcome =
  | { kind: "running"; stderr: string }
  | {
      kind: "exit";
      code: number | null;
      signal: NodeJS.Signals | null;
      stderr: string;
    }
  | { kind: "error"; error: Error; stderr: string };

let contextRef: vscode.ExtensionContext;
let statusBarItem: vscode.StatusBarItem;

export function activate(context: vscode.ExtensionContext): void {
  contextRef = context;

  context.environmentVariableCollection.persistent = true;
  context.environmentVariableCollection.description =
    "Codex Home Switcher sets CODEX_HOME for newly created integrated terminals in this workspace.";

  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    96,
  );
  statusBarItem.command = "codexHome.selectProfile";
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(
    vscode.commands.registerCommand("codexHome.selectProfile", selectProfile),
    vscode.commands.registerCommand(
      "codexHome.createProfile",
      createProfileCommand,
    ),
    vscode.commands.registerCommand("codexHome.openActiveHome", openActiveHome),
    vscode.commands.registerCommand("codexHome.resetToDefault", resetToDefault),
    vscode.commands.registerCommand(
      "codexHome.showDiagnostics",
      showDiagnostics,
    ),
    vscode.commands.registerCommand(
      "codexHome.newCodexTerminal",
      newCodexTerminal,
    ),
    vscode.commands.registerCommand(
      "codexHome.openProfileWindow",
      openProfileWindow,
    ),
  );

  refreshEnvironmentAndStatus().catch((error) =>
    reportError("Failed to initialize Codex Home Switcher.", error),
  );
}

export function deactivate(): void {
  // Environment mutations are intentionally persistent per workspace until the user resets them.
}

async function selectProfile(): Promise<void> {
  const store = getStore();
  const activeProfile = getActiveProfile(store);

  type PickAction =
    | "select"
    | "create"
    | "rename"
    | "delete"
    | "reset"
    | "diagnostics"
    | "open-window";
  interface ProfilePickItem extends vscode.QuickPickItem {
    action: PickAction;
    profile?: CodexProfile;
  }

  const items: ProfilePickItem[] = [
    ...store.profiles.map(
      (profile): ProfilePickItem => ({
        action: "select",
        profile,
        label: `${activeProfile?.id === profile.id ? "$(check) " : ""}${profile.name}`,
        description: profile.codexHomePath,
        detail:
          profile.id === activeProfile?.id
            ? "Active profile for this VS Code window/workspace."
            : undefined,
      }),
    ),
    { action: "create", label: "$(add) Create Profile" },
    { action: "rename", label: "$(edit) Rename Profile" },
    { action: "delete", label: "$(trash) Delete Profile Metadata" },
    {
      action: "open-window",
      label: "$(window) Open Isolated VS Code Window with Active CODEX_HOME",
    },
    {
      action: "reset",
      label: "$(debug-restart) Reset to Default",
      description: DEFAULT_CODEX_HOME,
    },
    { action: "diagnostics", label: "$(output) Show Diagnostics" },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: "Codex Home: Select Profile",
    placeHolder: "Choose a CODEX_HOME profile for this workspace/window",
  });

  if (!picked) {
    return;
  }

  if (picked.action === "select" && picked.profile) {
    await setActiveProfile(picked.profile);
  } else if (picked.action === "create") {
    await createProfileCommand();
  } else if (picked.action === "rename") {
    await renameProfileCommand();
  } else if (picked.action === "delete") {
    await deleteProfileCommand();
  } else if (picked.action === "open-window") {
    await openProfileWindow();
  } else if (picked.action === "reset") {
    await resetToDefault();
  } else if (picked.action === "diagnostics") {
    await showDiagnostics();
  }
}

async function createProfileCommand(): Promise<void> {
  const store = getStore();
  const name = await vscode.window.showInputBox({
    title: "Codex Home: Create Profile",
    prompt: "Enter a profile name, such as Personal or Work.",
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return "Profile name is required.";
      }
      if (!ensureUniqueProfileName(store.profiles, trimmed)) {
        return `A profile named "${trimmed}" already exists.`;
      }
      return undefined;
    },
  });

  if (!name) {
    return;
  }

  const folderPath = await vscode.window.showInputBox({
    title: "Codex Home: Profile Folder",
    prompt: "Enter the CODEX_HOME folder path for this profile.",
    value: defaultProfilePath(name),
    validateInput: (value) =>
      value.trim() ? undefined : "CODEX_HOME folder path is required.",
  });

  if (!folderPath) {
    return;
  }

  const profile = createProfile(name, folderPath);
  const folder = await inspectFolder(profile.codexHomePath);
  if (!folder.exists) {
    const action = await vscode.window.showWarningMessage(
      `The folder "${profile.codexHomePath}" does not exist.`,
      { modal: true },
      "Create Folder",
      "Keep Profile Anyway",
    );
    if (!action) {
      return;
    }
    if (action === "Create Folder") {
      await fs.mkdir(profile.codexHomePath, { recursive: true });
    }
  } else if (!folder.isDirectory) {
    vscode.window.showErrorMessage(
      `"${profile.codexHomePath}" exists but is not a directory.`,
    );
    return;
  }

  await saveStore(withProfile(store, profile));
  await setActiveProfile(profile);

  const refreshedFolder = await inspectFolder(profile.codexHomePath);
  if (!refreshedFolder.authJsonExists) {
    vscode.window.showWarningMessage(
      `Profile "${profile.name}" does not contain auth.json yet. Sign in with Codex while this CODEX_HOME is active if needed.`,
    );
  }
}

async function renameProfileCommand(): Promise<void> {
  const store = getStore();
  const profile = await pickExistingProfile(
    store,
    "Choose a profile to rename",
  );
  if (!profile) {
    return;
  }

  const nextName = await vscode.window.showInputBox({
    title: "Codex Home: Rename Profile",
    prompt: `Rename "${profile.name}".`,
    value: profile.name,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return "Profile name is required.";
      }
      if (!ensureUniqueProfileName(store.profiles, trimmed, profile.id)) {
        return `A profile named "${trimmed}" already exists.`;
      }
      return undefined;
    },
  });

  if (!nextName) {
    return;
  }

  const renamed = renameProfile(profile, nextName);
  await saveStore(replaceProfile(store, renamed));
  await refreshEnvironmentAndStatus();
}

async function deleteProfileCommand(): Promise<void> {
  const store = getStore();
  const profile = await pickExistingProfile(
    store,
    "Choose profile metadata to delete",
  );
  if (!profile) {
    return;
  }

  const confirmation = await vscode.window.showWarningMessage(
    `Delete profile metadata for "${profile.name}"? This will not delete "${profile.codexHomePath}" or any Codex auth files.`,
    { modal: true },
    "Delete Metadata",
  );

  if (confirmation !== "Delete Metadata") {
    return;
  }

  await saveStore(deleteProfile(store, profile.id));
  if (getActiveProfileId() === profile.id) {
    await contextRef.workspaceState.update(ACTIVE_PROFILE_KEY, undefined);
  }
  await refreshEnvironmentAndStatus();
}

async function resetToDefault(): Promise<void> {
  await contextRef.workspaceState.update(ACTIVE_PROFILE_KEY, undefined);
  contextRef.environmentVariableCollection.delete(CODEX_HOME_ENV);
  await refreshStatusBar();
  await showSwitchNotice("Reset to default CODEX_HOME.");
}

async function openActiveHome(): Promise<void> {
  const profile = getActiveProfile(getStore());
  const activePath = activeCodexHomePath(profile);
  const folder = await inspectFolder(activePath);

  if (!folder.exists) {
    const action = await vscode.window.showWarningMessage(
      `The active CODEX_HOME folder "${activePath}" does not exist.`,
      "Create Folder",
      "Cancel",
    );
    if (action !== "Create Folder") {
      return;
    }
    await fs.mkdir(activePath, { recursive: true });
  }

  const uri = vscode.Uri.file(activePath);
  try {
    await vscode.commands.executeCommand("revealFileInOS", uri);
  } catch {
    await vscode.env.openExternal(uri);
  }
}

async function newCodexTerminal(): Promise<void> {
  const profile = getActiveProfile(getStore());
  const activePath = activeCodexHomePath(profile);
  const terminal = vscode.window.createTerminal({
    name: `Codex (${profileLabel(profile)})`,
    env: {
      [CODEX_HOME_ENV]: activePath,
    },
    message: `CODEX_HOME=${activePath}\n`,
  });
  terminal.show();
}

async function openProfileWindow(): Promise<void> {
  const profile = getActiveProfile(getStore());
  const activePath = activeCodexHomePath(profile);
  const launcher = await resolveVsCodeLauncher();

  if (!launcher) {
    vscode.window.showErrorMessage(
      "Could not find a VS Code launcher. Install the `code` shell command, then run this command again.",
    );
    return;
  }

  const userDataDir = await isolatedUserDataDir(profile);
  await prepareIsolatedUserDataDir(userDataDir);
  const workspaceTargets = getWorkspaceLaunchTargets();

  const args = [
    "--new-window",
    "--user-data-dir",
    userDataDir,
    ...extensionsDirArgs(),
    ...workspaceTargets,
  ];

  const child = spawn(launcher.command, args, {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: buildCleanLauncherEnv(activePath, profileLabel(profile)),
    shell: launcher.shell,
    windowsHide: true,
  });

  const outcome = await waitForLauncherOutcome(child, 1500);
  if (outcome.kind === "error") {
    vscode.window.showErrorMessage(
      `Failed to launch VS Code with CODEX_HOME=${activePath}: ${outcome.error.message}`,
    );
    return;
  }

  if (outcome.kind === "exit" && outcome.code !== 0) {
    const detail = outcome.stderr.trim() ? ` ${outcome.stderr.trim()}` : "";
    const status =
      outcome.code === null && outcome.signal
        ? `signal ${outcome.signal}`
        : `code ${outcome.code}`;
    vscode.window.showErrorMessage(
      `VS Code launcher exited with ${status}.${detail}`,
    );
    return;
  }

  child.unref();

  const closeAction = await vscode.window.showInformationMessage(
    `Launching ${launcher.source} with CODEX_HOME=${activePath}. This is the recommended path for Codex sidebar/chat sessions.`,
    "Close Current Window",
  );
  if (closeAction === "Close Current Window") {
    await vscode.commands.executeCommand("workbench.action.closeWindow");
  }
}

async function showDiagnostics(): Promise<void> {
  const profile = getActiveProfile(getStore());
  const activePath = activeCodexHomePath(profile);
  const folder = await inspectFolder(activePath);
  const profileDiagnostics = buildProfileDiagnostics(profile, folder);
  const codexExtension = findCodexExtension();
  const cli = await inspectCodexCli(activePath);
  const mutator = contextRef.environmentVariableCollection.get(CODEX_HOME_ENV);
  const launcher = await resolveVsCodeLauncher();
  const extensionsDir = resolveExtensionsDir();

  const content = [
    "# Codex Home Switcher Diagnostics",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "## Active Profile",
    "",
    `- Profile: ${profileDiagnostics.activeLabel}`,
    `- Uses default: ${profileDiagnostics.isDefault ? "yes" : "no"}`,
    `- CODEX_HOME path: \`${profileDiagnostics.activePath}\``,
    `- Folder status: ${classifyFolderDiagnostics(folder)}`,
    `- Exists: ${yesNo(folder.exists)}`,
    `- Directory: ${yesNo(folder.isDirectory)}`,
    `- auth.json exists: ${yesNo(folder.authJsonExists)}`,
    `- Readable: ${yesNo(folder.readable)}`,
    `- Writable: ${yesNo(folder.writable)}`,
    `- Symlink: ${yesNo(folder.isSymlink)}`,
    folder.symlinkTarget
      ? `- Symlink target: \`${folder.symlinkTarget}\``
      : undefined,
    folder.error ? `- Folder error: ${folder.error}` : undefined,
    "",
    "## VS Code Environment",
    "",
    `- Remote name: ${vscode.env.remoteName ?? "none"}`,
    `- Workspace trusted: ${yesNo(vscode.workspace.isTrusted)}`,
    `- Workspace folders: ${vscode.workspace.workspaceFolders?.map((item) => item.uri.fsPath).join(", ") || "none"}`,
    `- Active env mutator: ${mutator ? `${mutator.type} \`${mutator.value}\`` : "none"}`,
    `- Env mutator applies at process creation: ${mutator?.options.applyAtProcessCreation === false ? "no" : mutator ? "yes" : "n/a"}`,
    `- Env mutator applies at shell integration: ${mutator?.options.applyAtShellIntegration ? "yes" : mutator ? "no" : "n/a"}`,
    `- Profile window launcher: ${launcher ? `\`${launcher.command}\` (${launcher.source})` : "not found"}`,
    `- Shared extensions dir: ${extensionsDir ? `\`${extensionsDir}\`` : "not found"}`,
    "",
    "## Codex Extension",
    "",
    `- Installed: ${codexExtension ? "yes" : "no"}`,
    codexExtension ? `- Extension id: ${codexExtension.id}` : undefined,
    codexExtension ? `- Active: ${yesNo(codexExtension.isActive)}` : undefined,
    "",
    "## Codex CLI",
    "",
    `- Available: ${yesNo(cli.available)}`,
    cli.version ? `- Version: \`${cli.version}\`` : undefined,
    cli.error ? `- Error: ${cli.error}` : undefined,
    "",
    "## Notes",
    "",
    "- CODEX_HOME changes apply to newly created integrated terminals.",
    "- Already-running terminals, Codex sessions, extension hosts, and child processes keep the environment they started with.",
    "- For Codex sidebar/chat sessions, use `Codex Home: Open Isolated VS Code Window with Active CODEX_HOME` so VS Code starts with the selected environment.",
    "- The launched window uses an isolated VS Code user-data directory to avoid reusing the existing app process.",
    "- The isolated window reuses your normal extensions directory and copies safe user UI settings, but it does not copy account/global extension state.",
    "- This extension never copies, edits, or deletes Codex auth files.",
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");

  const document = await vscode.workspace.openTextDocument({
    language: "markdown",
    content,
  });
  await vscode.window.showTextDocument(document, { preview: false });
}

async function setActiveProfile(profile: CodexProfile): Promise<void> {
  await contextRef.workspaceState.update(ACTIVE_PROFILE_KEY, profile.id);
  await refreshEnvironmentAndStatus();
  await showSwitchNotice(`Activated Codex profile "${profile.name}".`);
}

async function refreshEnvironmentAndStatus(): Promise<void> {
  const profile = getActiveProfile(getStore());
  if (profile) {
    contextRef.environmentVariableCollection.replace(
      CODEX_HOME_ENV,
      profile.codexHomePath,
      {
        applyAtProcessCreation: true,
        applyAtShellIntegration: true,
      },
    );
  } else {
    contextRef.environmentVariableCollection.delete(CODEX_HOME_ENV);
  }
  await refreshStatusBar();
}

async function refreshStatusBar(): Promise<void> {
  const profile = getActiveProfile(getStore());
  const activePath = activeCodexHomePath(profile);
  statusBarItem.text = `$(account) Codex: ${profileLabel(profile)}`;
  statusBarItem.tooltip = new vscode.MarkdownString(
    [
      `**Codex Home Switcher**`,
      "",
      `Profile: ${profileLabel(profile)}`,
      "",
      `CODEX_HOME: \`${activePath}\``,
      "",
      "Applies to new integrated terminals. Use the profile-window command for Codex sidebar/chat sessions.",
    ].join("\n"),
  );
  statusBarItem.show();
}

function getStore(): ProfileStore {
  return normalizeStore(contextRef.globalState.get(STORE_KEY));
}

async function saveStore(store: ProfileStore): Promise<void> {
  await contextRef.globalState.update(STORE_KEY, store);
}

function getActiveProfileId(): string | undefined {
  return contextRef.workspaceState.get<string>(ACTIVE_PROFILE_KEY);
}

function getActiveProfile(store: ProfileStore): CodexProfile | undefined {
  const activeId = getActiveProfileId();
  const profile = findProfile(store, activeId);
  if (!profile && activeId) {
    contextRef.workspaceState.update(ACTIVE_PROFILE_KEY, undefined);
  }
  return profile ?? launchedProfileFromEnvironment();
}

async function pickExistingProfile(
  store: ProfileStore,
  placeHolder: string,
): Promise<CodexProfile | undefined> {
  if (store.profiles.length === 0) {
    vscode.window.showInformationMessage(
      "No Codex profiles have been created yet.",
    );
    return undefined;
  }

  const picked = await vscode.window.showQuickPick(
    store.profiles.map((profile) => ({
      label: profile.name,
      description: profile.codexHomePath,
      profile,
    })),
    { placeHolder },
  );
  return picked?.profile;
}

async function inspectFolder(folderPath: string): Promise<FolderDiagnostics> {
  const normalized = normalizeCodexHomePath(folderPath);
  const result: FolderDiagnostics = {
    exists: false,
    isDirectory: false,
    authJsonExists: false,
    readable: false,
    writable: false,
    isSymlink: false,
  };

  try {
    const lstat = await fs.lstat(normalized);
    result.exists = true;
    result.isSymlink = lstat.isSymbolicLink();
    if (result.isSymlink) {
      result.symlinkTarget = await fs.readlink(normalized);
    }

    const stat = await fs.stat(normalized);
    result.isDirectory = stat.isDirectory();
    if (!result.isDirectory) {
      return result;
    }

    try {
      await fs.access(normalized, fsConstants.R_OK);
      result.readable = true;
    } catch {
      result.readable = false;
    }

    try {
      await fs.access(normalized, fsConstants.W_OK);
      result.writable = true;
    } catch {
      result.writable = false;
    }

    try {
      const authStat = await fs.stat(path.join(normalized, "auth.json"));
      result.authJsonExists = authStat.isFile();
    } catch {
      result.authJsonExists = false;
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return result;
    }
    result.error = error instanceof Error ? error.message : String(error);
  }

  return result;
}

async function inspectCodexCli(
  codexHomePath: string,
): Promise<{ available: boolean; version?: string; error?: string }> {
  try {
    const { stdout, stderr } = await execFile("codex", ["--version"], {
      timeout: 5000,
      env: {
        ...process.env,
        [CODEX_HOME_ENV]: codexHomePath,
      },
    });
    return {
      available: true,
      version: (stdout || stderr).trim() || "unknown",
    };
  } catch (error) {
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function findCodexExtension(): vscode.Extension<unknown> | undefined {
  for (const id of CODEX_EXTENSION_IDS) {
    const extension = vscode.extensions.getExtension(id);
    if (extension) {
      return extension;
    }
  }
  return undefined;
}

async function showSwitchNotice(prefix: string): Promise<void> {
  const action = await vscode.window.showInformationMessage(
    `${prefix} New terminals will use this CODEX_HOME. For Codex sidebar/chat, open an isolated VS Code window with the selected environment.`,
    "Open Isolated Window",
    "New Codex Terminal",
  );

  if (action === "Open Isolated Window") {
    await openProfileWindow();
  } else if (action === "New Codex Terminal") {
    await newCodexTerminal();
  }
}

async function isolatedUserDataDir(
  profile: CodexProfile | undefined,
): Promise<string> {
  const id = profile?.id ?? "default";

  const baseDir = path.join(
    os.homedir(),
    ".codex-home-switcher",
    "vscode-user-data",
  );

  const dir = path.join(baseDir, sanitizeFileName(id));
  await fs.mkdir(dir, { recursive: true });

  return dir;
}

async function prepareIsolatedUserDataDir(userDataDir: string): Promise<void> {
  const sourceUserDir = currentUserDir();
  if (!sourceUserDir) {
    return;
  }

  const targetUserDir = path.join(userDataDir, "User");
  await fs.mkdir(targetUserDir, { recursive: true });

  await copyFileIfExists(
    path.join(sourceUserDir, "settings.json"),
    path.join(targetUserDir, "settings.json"),
  );

  await copyFileIfExists(
    path.join(sourceUserDir, "keybindings.json"),
    path.join(targetUserDir, "keybindings.json"),
  );

  await copyDirectoryIfExists(
    path.join(sourceUserDir, "snippets"),
    path.join(targetUserDir, "snippets"),
  );

  await copyDirectoryIfExists(
    path.join(sourceUserDir, "globalStorage", "github.copilot"),
    path.join(targetUserDir, "globalStorage", "github.copilot"),
  );

  await copyDirectoryIfExists(
    path.join(sourceUserDir, "globalStorage", "github.copilot-chat"),
    path.join(targetUserDir, "globalStorage", "github.copilot-chat"),
  );

  await copyFileIfExists(
    path.join(sourceUserDir, "state.vscdb"),
    path.join(targetUserDir, "state.vscdb"),
  );

  await copyFileIfExists(
    path.join(sourceUserDir, "state.vscdb.backup"),
    path.join(targetUserDir, "state.vscdb.backup"),
  );
}
function getWorkspaceLaunchTargets(): string[] {
  const workspaceFile = vscode.workspace.workspaceFile?.fsPath;
  if (workspaceFile) {
    return [workspaceFile];
  }

  const folders =
    vscode.workspace.workspaceFolders
      ?.map((folder) => folder.uri.fsPath)
      .filter(Boolean) ?? [];
  return folders.length > 0 ? folders : [];
}

function extensionsDirArgs(): string[] {
  const extensionsDir = resolveExtensionsDir();
  return extensionsDir ? ["--extensions-dir", extensionsDir] : [];
}

function resolveExtensionsDir(): string | undefined {
  const fromExtensionUri = extensionsDirFromExtensionUri();
  if (fromExtensionUri) {
    return fromExtensionUri;
  }

  const fallback = defaultExtensionsDir();
  return fallback && existsSync(fallback) ? fallback : undefined;
}

function extensionsDirFromExtensionUri(): string | undefined {
  const extensionPath = contextRef.extensionUri.fsPath;
  const parent = path.dirname(extensionPath);
  if (
    path.basename(parent).toLocaleLowerCase() === "extensions" &&
    existsSync(parent)
  ) {
    return parent;
  }
  return undefined;
}

function defaultExtensionsDir(): string | undefined {
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (!home) {
    return undefined;
  }

  const appName = vscode.env.appName.toLocaleLowerCase();
  if (appName.includes("insiders")) {
    return path.join(home, ".vscode-insiders", "extensions");
  }
  if (appName.includes("codium")) {
    return path.join(home, ".vscode-oss", "extensions");
  }
  return path.join(home, ".vscode", "extensions");
}

function currentUserDir(): string | undefined {
  const globalStorageDir = path.dirname(contextRef.globalStorageUri.fsPath);
  if (path.basename(globalStorageDir) !== "globalStorage") {
    return undefined;
  }
  const userDir = path.dirname(globalStorageDir);
  return path.basename(userDir) === "User" && existsSync(userDir)
    ? userDir
    : undefined;
}

async function resolveVsCodeLauncher(): Promise<VsCodeLauncher | undefined> {
  const configured = process.env.CODEX_HOME_SWITCHER_VSCODE_COMMAND;
  if (configured) {
    const configuredLauncher = await resolveConfiguredLauncher(configured);
    if (configuredLauncher) {
      return configuredLauncher;
    }
  }

  if (process.platform === "darwin") {
    const fromCurrentApp = macExecutableFromCurrentProcess();
    if (fromCurrentApp && (await canExecute(fromCurrentApp))) {
      return { command: fromCurrentApp, source: "current app bundle" };
    }

    const installedApp = await findMacInstalledAppExecutable();
    if (installedApp) {
      return installedApp;
    }
  }

  if (process.platform === "win32") {
    const fromPath = await resolveWindowsCommandFromPath(
      launcherCommandCandidates(),
    );
    if (fromPath) {
      return fromPath;
    }

    const installedApp = findWindowsInstalledLauncher();
    if (installedApp) {
      return installedApp;
    }
  }

  if (process.platform !== "win32") {
    const candidates = launcherCommandCandidates();
    for (const candidate of candidates) {
      if (await commandExists(candidate)) {
        return { command: candidate, source: "PATH" };
      }
    }
  }

  if (process.platform !== "darwin" && (await canExecute(process.execPath))) {
    return { command: process.execPath, source: "current executable" };
  }

  return undefined;
}

async function resolveConfiguredLauncher(
  command: string,
): Promise<VsCodeLauncher | undefined> {
  if (process.platform === "win32" && !path.isAbsolute(command)) {
    return resolveWindowsCommandFromPath(
      [command],
      "CODEX_HOME_SWITCHER_VSCODE_COMMAND",
    );
  }

  if (await canExecute(command)) {
    return {
      command,
      source: "CODEX_HOME_SWITCHER_VSCODE_COMMAND",
      shell: process.platform === "win32" && isWindowsCommandScript(command),
    };
  }

  if (process.platform !== "win32" && (await commandExists(command))) {
    return { command, source: "CODEX_HOME_SWITCHER_VSCODE_COMMAND" };
  }

  return undefined;
}

function macExecutableFromCurrentProcess(): string | undefined {
  const frameworkMarker = ".app/Contents/Frameworks/";
  const frameworkIndex = process.execPath.indexOf(frameworkMarker);
  if (frameworkIndex !== -1) {
    const appBundle = process.execPath.slice(0, frameworkIndex + ".app".length);
    return firstExistingMacExecutableCandidate(appBundle);
  }

  const appMarker = ".app/Contents/";
  const appIndex = process.execPath.indexOf(appMarker);
  if (appIndex !== -1) {
    const appBundle = process.execPath.slice(0, appIndex + ".app".length);
    return firstExistingMacExecutableCandidate(appBundle);
  }

  return undefined;
}

async function findMacInstalledAppExecutable(): Promise<
  VsCodeLauncher | undefined
> {
  const candidates = [
    "/Applications/Visual Studio Code.app",
    "/Applications/Visual Studio Code - Insiders.app",
    "/Applications/VSCodium.app",
    path.join(process.env.HOME ?? "", "Applications", "Visual Studio Code.app"),
    path.join(
      process.env.HOME ?? "",
      "Applications",
      "Visual Studio Code - Insiders.app",
    ),
    path.join(process.env.HOME ?? "", "Applications", "VSCodium.app"),
  ].filter(Boolean);

  for (const appBundle of candidates) {
    const executable = firstExistingMacExecutableCandidate(appBundle);
    if (executable && (await canExecute(executable))) {
      return { command: executable, source: appBundle };
    }
  }

  return undefined;
}

function findWindowsInstalledLauncher(): VsCodeLauncher | undefined {
  const localAppData = process.env.LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const candidates = [
    localAppData &&
      path.join(
        localAppData,
        "Programs",
        "Microsoft VS Code",
        "bin",
        "code.cmd",
      ),
    localAppData &&
      path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"),
    localAppData &&
      path.join(
        localAppData,
        "Programs",
        "Microsoft VS Code Insiders",
        "bin",
        "code-insiders.cmd",
      ),
    localAppData &&
      path.join(
        localAppData,
        "Programs",
        "Microsoft VS Code Insiders",
        "Code - Insiders.exe",
      ),
    localAppData &&
      path.join(localAppData, "Programs", "VSCodium", "bin", "codium.cmd"),
    localAppData &&
      path.join(localAppData, "Programs", "VSCodium", "VSCodium.exe"),
    programFiles &&
      path.join(programFiles, "Microsoft VS Code", "bin", "code.cmd"),
    programFiles && path.join(programFiles, "Microsoft VS Code", "Code.exe"),
    programFiles &&
      path.join(
        programFiles,
        "Microsoft VS Code Insiders",
        "bin",
        "code-insiders.cmd",
      ),
    programFiles && path.join(programFiles, "VSCodium", "bin", "codium.cmd"),
    programFilesX86 &&
      path.join(programFilesX86, "Microsoft VS Code", "bin", "code.cmd"),
    programFilesX86 &&
      path.join(programFilesX86, "Microsoft VS Code", "Code.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        command: candidate,
        source: "installed Windows app",
        shell: isWindowsCommandScript(candidate),
      };
    }
  }

  return undefined;
}

function firstExistingMacExecutableCandidate(
  appBundle: string,
): string | undefined {
  const candidates = [
    path.join(appBundle, "Contents", "Resources", "app", "bin", "code"),
    path.join(
      appBundle,
      "Contents",
      "Resources",
      "app",
      "bin",
      "code-insiders",
    ),
    path.join(appBundle, "Contents", "Resources", "app", "bin", "codium"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function launcherCommandCandidates(): string[] {
  const appName = vscode.env.appName.toLocaleLowerCase();
  if (appName.includes("insiders")) {
    return ["code-insiders", "code"];
  }
  if (appName.includes("codium")) {
    return ["codium", "code"];
  }
  if (appName.includes("cursor")) {
    return ["cursor", "code"];
  }
  return ["code"];
}

async function commandExists(command: string): Promise<boolean> {
  const checker = process.platform === "win32" ? "where" : "command";
  const args = process.platform === "win32" ? [command] : ["-v", command];
  const shell = process.platform !== "win32";
  try {
    await execFile(checker, args, { timeout: 3000, shell });
    return true;
  } catch {
    return false;
  }
}

async function resolveWindowsCommandFromPath(
  commands: readonly string[],
  source = "PATH",
): Promise<VsCodeLauncher | undefined> {
  for (const command of commands) {
    try {
      const { stdout } = await execFile("where", [command], { timeout: 3000 });
      const firstMatch = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (firstMatch) {
        return {
          command: firstMatch,
          source,
          shell: isWindowsCommandScript(firstMatch),
        };
      }
    } catch {
      continue;
    }
  }

  return undefined;
}

async function canExecute(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function copyFileIfExists(source: string, target: string): Promise<void> {
  try {
    await fs.copyFile(source, target);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function copyDirectoryIfExists(
  source: string,
  target: string,
): Promise<void> {
  try {
    const stat = await fs.stat(source);
    if (!stat.isDirectory()) {
      return;
    }
    await fs.cp(source, target, { recursive: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function sanitizeFileName(value: string): string {
  return (
    value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "profile"
  );
}

function isWindowsCommandScript(filePath: string): boolean {
  const extension = path.extname(filePath).toLocaleLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

function launchedProfileFromEnvironment(): CodexProfile | undefined {
  const name = process.env[LAUNCHED_PROFILE_NAME_ENV];
  const codexHomePath =
    process.env[LAUNCHED_PROFILE_PATH_ENV] ?? process.env[CODEX_HOME_ENV];
  if (!name || !codexHomePath) {
    return undefined;
  }

  const timestamp = new Date(0).toISOString();
  return {
    id: "launched-profile",
    name,
    codexHomePath,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function reportError(message: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  vscode.window.showErrorMessage(`${message} ${detail}`);
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function waitForLauncherOutcome(
  child: childProcess.ChildProcess,
  timeoutMs: number,
): Promise<LauncherOutcome> {
  return new Promise((resolve) => {
    let stderr = "";
    let settled = false;

    const finish = (outcome: LauncherOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      child.stderr?.removeAllListeners("data");
      child.removeAllListeners("error");
      child.removeAllListeners("exit");
      resolve(outcome);
    };

    const timeout = setTimeout(() => {
      child.stderr?.destroy();
      finish({ kind: "running", stderr });
    }, timeoutMs);

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      finish({ kind: "error", error, stderr });
    });
    child.on("exit", (code, signal) => {
      finish({ kind: "exit", code, signal, stderr });
    });
  });
}
