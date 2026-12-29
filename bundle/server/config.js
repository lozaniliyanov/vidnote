// The settings and the limits. No other module reads the environment variables.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

// The manifest is the one place of the name, the version and the range of minutes_per_model.
const MANIFEST = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
export const { name: NAME, version: VERSION } = MANIFEST;
const MINUTES = MANIFEST.user_config.minutes_per_model;

export const ENV = Object.freeze({
  key: "GEMINI_API_KEY",
  notesFolder: "VIDNOTE_NOTES_FOLDER",
  plentyFirst: "VIDNOTE_PLENTY_FIRST",
  minutesPerModel: "VIDNOTE_MINUTES_PER_MODEL",
  geminiBaseUrl: "VIDNOTE_GEMINI_BASE_URL",
  youtubeBaseUrl: "VIDNOTE_YOUTUBE_BASE_URL",
  // Claude Code sets it to the folder in which the session started. Other hosts do not.
  sessionFolder: "CLAUDE_PROJECT_DIR",
});

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_YOUTUBE_BASE_URL = "https://www.youtube.com";

// Each limit is a field of the configuration, so that a test shortens it. The limit of one attempt is the user's: see
// minutesPerModel.
const LIMITS = Object.freeze({
  testCallMs: 60_000,
  orderCallMs: 60_000,
  listPageMs: 60_000,
  youtubeMs: 30_000,
  deleteMs: 30_000,
  activeWaitMs: 600_000,
  uploadRequestMs: 600_000,
  // The chunk size that Google names in its error for a chunk of another size.
  uploadChunkBytes: 8_388_608,
  activePollMs: 5_000,
});

// Some MCP hosts pass the placeholder itself, such as ${user_config.gemini_api_key}, when the user left a setting
// empty. That counts as no value.
function setValue(env, name) {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  if (raw.trim() === "" || raw.includes("${user_config.")) return null;
  return raw;
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

// Only a test sets these addresses, to a fake server on this computer. Any other host is refused, because the Gemini one
// gets the key with every request.
function baseUrl(env, name, fallback) {
  const raw = setValue(env, name);
  if (raw === null) return fallback;
  const url = URL.canParse(raw.trim()) ? new URL(raw.trim()) : null;
  if (!["http:", "https:"].includes(url?.protocol) || !LOOPBACK.includes(url.hostname)) {
    throw new Error(`${name} must be an http or https address of this computer, got "${raw}"`);
  }
  return raw.trim().replace(/\/+$/, "");
}

function notesFolder(env, homeFolder) {
  const raw = setValue(env, ENV.notesFolder);
  if (raw === null) return { notesFolder: join(homeFolder, `${NAME}-notes`), notesFolderError: null };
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

// In a git worktree, `.git` is a file that points into the main repository, whose name is the project's.
function mainRepository(git) {
  try {
    return /([^\\/]+)[\\/]\.git[\\/]worktrees[\\/]/.exec(readFileSync(git, "utf8"))?.[1];
  } catch {
    return undefined; // `.git` is a folder.
  }
}

// The name of the git top folder at or above the session's folder. Undefined when there is none.
function project(env) {
  let folder = setValue(env, ENV.sessionFolder);
  while (folder !== null) {
    const git = join(folder, ".git");
    if (existsSync(git)) return mainRepository(git) ?? basename(folder);
    folder = dirname(folder) === folder ? null : dirname(folder);
  }
  return undefined;
}

// A host can start the server without checking the range, for example with a value typed into its settings file.
function minutesPerModel(env) {
  const raw = setValue(env, ENV.minutesPerModel);
  const minutes = raw === null ? MINUTES.default : Number(raw);
  if (minutes >= MINUTES.min && minutes <= MINUTES.max) return { attemptMs: minutes * 60_000, error: null };
  const error = `the setting minutes_per_model must be a number from ${MINUTES.min} to ${MINUTES.max}, got "${raw}"`;
  return { attemptMs: null, error };
}

export function readConfig(env, homeFolder) {
  const key = setValue(env, ENV.key);
  const { attemptMs, error: minutesPerModelError } = minutesPerModel(env);
  return {
    key: key === null ? null : key.trim(),
    ...notesFolder(env, homeFolder),
    project: project(env),
    plentyFirst: plentyFirst(env),
    minutesPerModelError,
    geminiBaseUrl: baseUrl(env, ENV.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL),
    youtubeBaseUrl: baseUrl(env, ENV.youtubeBaseUrl, DEFAULT_YOUTUBE_BASE_URL),
    statePath: join(homeFolder, `.${NAME}`, "state.json"),
    limits: { ...LIMITS, attemptMs },
  };
}
