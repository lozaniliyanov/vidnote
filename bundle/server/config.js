// The settings and the constants. This is the only module that knows the names of the environment variables.
import { isAbsolute, join } from "node:path";

export const NAME = "vidnote";
export const VERSION = "0.1.0";

export const ENV = Object.freeze({
  key: "GEMINI_API_KEY",
  notesFolder: "VIDNOTE_NOTES_FOLDER",
  plentyFirst: "VIDNOTE_PLENTY_FIRST",
  geminiBaseUrl: "VIDNOTE_GEMINI_BASE_URL",
  youtubeBaseUrl: "VIDNOTE_YOUTUBE_BASE_URL",
});

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_YOUTUBE_BASE_URL = "https://www.youtube.com";

// Each limit is a field of the configuration, so that a test shortens it.
const LIMITS = Object.freeze({
  attemptMs: 600_000,
  testCallMs: 60_000,
  orderCallMs: 60_000,
  listPageMs: 60_000,
  youtubeMs: 30_000,
  deleteMs: 30_000,
  activeWaitMs: 600_000,
  uploadRequestMs: 600_000,
  // The chunk size that Google's error names, and the pause between two looks at an uploaded file's state (S-18).
  uploadChunkBytes: 8_388_608,
  activePollMs: 5_000,
});

// A host that passed the placeholder text of an unfilled setting is the same as no value.
function setValue(env, name) {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  if (raw.trim() === "" || raw.includes("${user_config.")) return null;
  return raw;
}

function baseUrl(env, name, fallback) {
  const raw = setValue(env, name);
  if (raw === null) return fallback;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`${name} must be an http or https address, got "${raw}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must be an http or https address, got "${raw}"`);
  }
  return raw.trim().replace(/\/+$/, "");
}

function notesFolder(env, homeFolder) {
  const raw = setValue(env, ENV.notesFolder);
  if (raw === null) return { notesFolder: join(homeFolder, "vidnote-notes"), notesFolderError: null };
  const value = raw.startsWith("${HOME}") ? homeFolder + raw.slice("${HOME}".length) : raw;
  if (!isAbsolute(value)) {
    return { notesFolder: null, notesFolderError: `the setting notes_folder must be an absolute path, got "${raw}"` };
  }
  return { notesFolder: value, notesFolderError: null };
}

function plentyFirst(env) {
  const raw = setValue(env, ENV.plentyFirst);
  if (raw === null) return false;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`the setting plenty_first must be true or false, got "${raw}"`);
}

export function readConfig(env, homeFolder) {
  const key = setValue(env, ENV.key);
  return {
    key: key === null ? null : key.trim(),
    ...notesFolder(env, homeFolder),
    plentyFirst: plentyFirst(env),
    geminiBaseUrl: baseUrl(env, ENV.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL),
    youtubeBaseUrl: baseUrl(env, ENV.youtubeBaseUrl, DEFAULT_YOUTUBE_BASE_URL),
    statePath: join(homeFolder, `.${NAME}`, "state.json"),
    limits: { ...LIMITS },
  };
}
