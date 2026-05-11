import * as os from "node:os";
import * as path from "node:path";

export const DEFAULT_CODEX_HOME = path.join(os.homedir(), ".codex");
export const CODEX_HOME_ENV = "CODEX_HOME";
export const PROFILE_SCHEMA_VERSION = 1;

export interface CodexProfile {
  id: string;
  name: string;
  codexHomePath: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileStore {
  version: number;
  profiles: CodexProfile[];
}

export interface FolderDiagnostics {
  exists: boolean;
  isDirectory: boolean;
  authJsonExists: boolean;
  readable: boolean;
  writable: boolean;
  isSymlink: boolean;
  symlinkTarget?: string;
  error?: string;
}

export interface ProfileDiagnostics {
  activeLabel: string;
  activePath: string;
  isDefault: boolean;
  folder: FolderDiagnostics;
}

export function emptyStore(): ProfileStore {
  return { version: PROFILE_SCHEMA_VERSION, profiles: [] };
}

export function normalizeStore(value: unknown): ProfileStore {
  if (!isRecord(value)) {
    return emptyStore();
  }

  const rawProfiles = Array.isArray(value.profiles) ? value.profiles : [];
  const profiles = rawProfiles
    .map((candidate) => normalizeProfile(candidate))
    .filter((candidate): candidate is CodexProfile => candidate !== undefined);

  return {
    version: PROFILE_SCHEMA_VERSION,
    profiles: dedupeProfilesById(profiles)
  };
}

export function createProfile(name: string, codexHomePath: string, now = new Date()): CodexProfile {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error("Profile name is required.");
  }

  const normalizedPath = normalizeCodexHomePath(codexHomePath);
  if (!normalizedPath) {
    throw new Error("CODEX_HOME path is required.");
  }

  const timestamp = now.toISOString();
  return {
    id: createProfileId(trimmedName, timestamp),
    name: trimmedName,
    codexHomePath: normalizedPath,
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

export function renameProfile(profile: CodexProfile, nextName: string, now = new Date()): CodexProfile {
  const trimmedName = nextName.trim();
  if (!trimmedName) {
    throw new Error("Profile name is required.");
  }

  return {
    ...profile,
    name: trimmedName,
    updatedAt: now.toISOString()
  };
}

export function withProfile(store: ProfileStore, profile: CodexProfile): ProfileStore {
  const existing = new Set(store.profiles.map((item) => item.name.toLocaleLowerCase()));
  if (existing.has(profile.name.toLocaleLowerCase())) {
    throw new Error(`A profile named "${profile.name}" already exists.`);
  }

  return {
    version: PROFILE_SCHEMA_VERSION,
    profiles: [...store.profiles, profile]
  };
}

export function replaceProfile(store: ProfileStore, profile: CodexProfile): ProfileStore {
  const nextProfiles = store.profiles.map((candidate) => (candidate.id === profile.id ? profile : candidate));
  return {
    version: PROFILE_SCHEMA_VERSION,
    profiles: nextProfiles
  };
}

export function deleteProfile(store: ProfileStore, profileId: string): ProfileStore {
  return {
    version: PROFILE_SCHEMA_VERSION,
    profiles: store.profiles.filter((profile) => profile.id !== profileId)
  };
}

export function findProfile(store: ProfileStore, profileId: string | undefined): CodexProfile | undefined {
  if (!profileId) {
    return undefined;
  }
  return store.profiles.find((profile) => profile.id === profileId);
}

export function ensureUniqueProfileName(profiles: readonly CodexProfile[], requestedName: string, ignoredId?: string): boolean {
  const normalized = requestedName.trim().toLocaleLowerCase();
  return profiles.every((profile) => {
    if (ignoredId && profile.id === ignoredId) {
      return true;
    }
    return profile.name.toLocaleLowerCase() !== normalized;
  });
}

export function defaultProfilePath(profileName: string): string {
  const slug = slugify(profileName) || "profile";
  return path.join(os.homedir(), `.codex-${slug}`);
}

export function normalizeCodexHomePath(input: string): string {
  const expanded = expandPath(input.trim());
  if (!expanded) {
    return "";
  }
  return path.resolve(expanded);
}

export function expandPath(input: string): string {
  let expanded = input;
  const home = os.homedir();

  if (expanded === "~") {
    expanded = home;
  } else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = path.join(home, expanded.slice(2));
  }

  expanded = expanded.replace(/\$\{([^}]+)\}/g, (_match, key: string) => process.env[key] ?? "");
  expanded = expanded.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, key: string) => process.env[key] ?? "");
  expanded = expanded.replace(/%([^%]+)%/g, (_match, key: string) => process.env[key] ?? "");

  return expanded;
}

export function profileLabel(profile: CodexProfile | undefined): string {
  return profile ? profile.name : "Default";
}

export function activeCodexHomePath(profile: CodexProfile | undefined): string {
  return profile?.codexHomePath ?? DEFAULT_CODEX_HOME;
}

export function buildProfileDiagnostics(profile: CodexProfile | undefined, folder: FolderDiagnostics): ProfileDiagnostics {
  return {
    activeLabel: profileLabel(profile),
    activePath: activeCodexHomePath(profile),
    isDefault: profile === undefined,
    folder
  };
}

export function classifyFolderDiagnostics(folder: FolderDiagnostics): "ok" | "missing-auth" | "missing-folder" | "not-directory" | "permission" | "error" {
  if (folder.error) {
    return "error";
  }
  if (!folder.exists) {
    return "missing-folder";
  }
  if (!folder.isDirectory) {
    return "not-directory";
  }
  if (!folder.readable || !folder.writable) {
    return "permission";
  }
  if (!folder.authJsonExists) {
    return "missing-auth";
  }
  return "ok";
}

function normalizeProfile(value: unknown): CodexProfile | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const id = typeof value.id === "string" ? value.id : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const codexHomePath = typeof value.codexHomePath === "string" ? normalizeCodexHomePath(value.codexHomePath) : "";
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : new Date(0).toISOString();
  const updatedAt = typeof value.updatedAt === "string" ? value.updatedAt : createdAt;

  if (!id || !name || !codexHomePath) {
    return undefined;
  }

  return { id, name, codexHomePath, createdAt, updatedAt };
}

function dedupeProfilesById(profiles: CodexProfile[]): CodexProfile[] {
  const seen = new Set<string>();
  const result: CodexProfile[] = [];
  for (const profile of profiles) {
    if (seen.has(profile.id)) {
      continue;
    }
    seen.add(profile.id);
    result.push(profile);
  }
  return result;
}

function createProfileId(name: string, timestamp: string): string {
  const slug = slugify(name) || "profile";
  return `${slug}-${Date.parse(timestamp).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function slugify(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
