import * as assert from "node:assert/strict";
import * as os from "node:os";
import * as path from "node:path";
import {
  DEFAULT_CODEX_HOME,
  FolderDiagnostics,
  activeCodexHomePath,
  buildProfileDiagnostics,
  classifyFolderDiagnostics,
  createProfile,
  defaultProfilePath,
  deleteProfile,
  emptyStore,
  ensureUniqueProfileName,
  findProfile,
  normalizeCodexHomePath,
  normalizeStore,
  profileLabel,
  renameProfile,
  withProfile
} from "../src/core";

function fixedDate(): Date {
  return new Date("2026-05-11T00:00:00.000Z");
}

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

test("normalizes empty or invalid store", () => {
  assert.deepEqual(normalizeStore(undefined), emptyStore());
  assert.deepEqual(normalizeStore({ profiles: [{ id: "", name: "Bad", codexHomePath: "" }] }), emptyStore());
});

test("creates profile with normalized path", () => {
  const profile = createProfile("Work", "~/.codex-work", fixedDate());
  assert.equal(profile.name, "Work");
  assert.equal(profile.codexHomePath, path.join(os.homedir(), ".codex-work"));
  assert.equal(profile.createdAt, "2026-05-11T00:00:00.000Z");
});

test("normalizes environment variables and absolute paths", () => {
  process.env.CODEX_HOME_SWITCHER_TEST = "codex-env-test";
  const normalized = normalizeCodexHomePath("~/tmp/$CODEX_HOME_SWITCHER_TEST");
  assert.equal(normalized, path.join(os.homedir(), "tmp", "codex-env-test"));
});

test("default profile path uses name slug", () => {
  assert.equal(defaultProfilePath("Personal Account"), path.join(os.homedir(), ".codex-personal-account"));
});

test("prevents duplicate profile names case-insensitively", () => {
  const store = withProfile(emptyStore(), createProfile("Work", "~/.codex-work", fixedDate()));
  assert.equal(ensureUniqueProfileName(store.profiles, "work"), false);
  assert.throws(() => withProfile(store, createProfile("work", "~/.codex-work-2", fixedDate())));
});

test("renames profile without changing path", () => {
  const profile = createProfile("Old", "~/.codex-old", fixedDate());
  const renamed = renameProfile(profile, "New", new Date("2026-05-12T00:00:00.000Z"));
  assert.equal(renamed.name, "New");
  assert.equal(renamed.codexHomePath, profile.codexHomePath);
  assert.equal(renamed.updatedAt, "2026-05-12T00:00:00.000Z");
});

test("delete removes only profile metadata from store", () => {
  const profile = createProfile("Personal", "~/.codex-personal", fixedDate());
  const store = withProfile(emptyStore(), profile);
  const next = deleteProfile(store, profile.id);
  assert.equal(next.profiles.length, 0);
});

test("active profile resolution falls back to default", () => {
  const profile = createProfile("Personal", "~/.codex-personal", fixedDate());
  const store = withProfile(emptyStore(), profile);
  assert.equal(findProfile(store, profile.id)?.name, "Personal");
  assert.equal(profileLabel(undefined), "Default");
  assert.equal(activeCodexHomePath(undefined), DEFAULT_CODEX_HOME);
});

test("diagnostics classification covers common states", () => {
  const base: FolderDiagnostics = {
    exists: true,
    isDirectory: true,
    authJsonExists: true,
    readable: true,
    writable: true,
    isSymlink: false
  };
  assert.equal(classifyFolderDiagnostics(base), "ok");
  assert.equal(classifyFolderDiagnostics({ ...base, authJsonExists: false }), "missing-auth");
  assert.equal(classifyFolderDiagnostics({ ...base, exists: false }), "missing-folder");
  assert.equal(classifyFolderDiagnostics({ ...base, isDirectory: false }), "not-directory");
  assert.equal(classifyFolderDiagnostics({ ...base, readable: false }), "permission");
  assert.equal(classifyFolderDiagnostics({ ...base, error: "boom" }), "error");
});

test("buildProfileDiagnostics reports default state", () => {
  const folder: FolderDiagnostics = {
    exists: false,
    isDirectory: false,
    authJsonExists: false,
    readable: false,
    writable: false,
    isSymlink: false
  };
  const diagnostics = buildProfileDiagnostics(undefined, folder);
  assert.equal(diagnostics.activeLabel, "Default");
  assert.equal(diagnostics.activePath, DEFAULT_CODEX_HOME);
  assert.equal(diagnostics.isDefault, true);
});
