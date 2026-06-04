import { CODEX_HOME_ENV } from "./core";

export const LAUNCHED_PROFILE_NAME_ENV = "CODEX_HOME_SWITCHER_PROFILE_NAME";
export const LAUNCHED_PROFILE_PATH_ENV = "CODEX_HOME_SWITCHER_PROFILE_PATH";

const BLOCKED_LAUNCH_ENV_PREFIXES = ["VSCODE_", "ELECTRON_"] as const;
const BLOCKED_LAUNCH_ENV_KEYS = new Set([
  "NODE_OPTIONS",
  "NODE_REPL_EXTERNAL_MODULE",
]);

export function buildCleanLauncherEnv(
  codexHomePath: string,
  profileName?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };

  for (const key of Object.keys(env)) {
    if (
      BLOCKED_LAUNCH_ENV_KEYS.has(key) ||
      BLOCKED_LAUNCH_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      delete env[key];
    }
  }

  env[CODEX_HOME_ENV] = codexHomePath;
  env[LAUNCHED_PROFILE_PATH_ENV] = codexHomePath;

  if (profileName) {
    env[LAUNCHED_PROFILE_NAME_ENV] = profileName;
  } else {
    delete env[LAUNCHED_PROFILE_NAME_ENV];
  }

  return env;
}
