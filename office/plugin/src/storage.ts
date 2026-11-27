export const STORAGE_KEYS = {
  layout: 'office.layout.v1',
  characters: 'office.characters.v1',
  settings: 'office.settings.v1',
} as const;

export const MAX_STORAGE_SAVE_BYTES = 2 * 1024 * 1024;
const MAX_LAYOUT_DIM = 256;
const MAX_PROFILES = 500;
const MAX_ITEMS = 200;
const MAX_VERSION_CHARS = 32;

export interface OrcaStorageApi {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
}

export interface OrcaOfficeSettings {
  alwaysShowLabels?: boolean;
  showAreas?: boolean;
  lastSeenVersion?: string;
  areaMappings?: Record<string, string[]>;
}

export interface StoredCharacters {
  profiles: Record<string, unknown>[];
  items: Record<string, unknown>[];
}

export interface LoadedOfficeState {
  writable: boolean;
  layout: Record<string, unknown> | null;
  characters: StoredCharacters | null;
  settings: OrcaOfficeSettings | null;
}

export type SaveErrorCode = 'SIZE_LIMIT' | 'INVALID' | 'UNAVAILABLE' | 'STORAGE_ERROR';

export type SaveResult<T = undefined> = [T] extends [object]
  ? | ({ ok: true; bytes: number } & T)
    | ({ ok: false; code: SaveErrorCode; error: string } & Partial<T>)
  : { ok: true; bytes: number } | { ok: false; code: SaveErrorCode; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sizeLimitMessage(bytes: number, maxBytes: number): string {
  const mb = (bytes / (1024 * 1024)).toFixed(2);
  const limitMb = Math.round(maxBytes / (1024 * 1024));
  return `Save refused: data is ${mb} MB, which exceeds the ${limitMb} MB storage limit.`;
}

const utf8Encoder = new TextEncoder();

export function checkSizeLimit(
  value: unknown,
  maxBytes = MAX_STORAGE_SAVE_BYTES,
): { ok: true; bytes: number } | { ok: false; bytes: number; error: string } {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return { ok: false, bytes: 0, error: 'Save refused: data could not be serialized.' };
  }
  if (typeof json !== 'string') {
    return { ok: false, bytes: 0, error: 'Save refused: data could not be serialized.' };
  }
  const bytes = utf8Encoder.encode(json).byteLength;
  if (bytes > maxBytes) {
    return { ok: false, bytes, error: sizeLimitMessage(bytes, maxBytes) };
  }
  return { ok: true, bytes };
}

function isValidFurnitureItem(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    typeof value.uid === 'string' &&
    typeof value.type === 'string' &&
    typeof value.col === 'number' &&
    Number.isFinite(value.col) &&
    typeof value.row === 'number' &&
    Number.isFinite(value.row)
  );
}

const OPTIONAL_LAYOUT_ARRAY_KEYS = [
  'tileColors',
  'carpetTiles',
  'areas',
  'areaTiles',
  'pets',
] as const;

export function parseStoredLayout(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  if (isPlainObject(value.layout) && value.version !== undefined && value.version !== 1) {
    return null;
  }
  const candidate = isPlainObject(value.layout) ? value.layout : value;
  if (candidate.version !== 1) return null;
  const cols = candidate.cols;
  const rows = candidate.rows;
  if (
    typeof cols !== 'number' ||
    !Number.isInteger(cols) ||
    cols < 1 ||
    cols > MAX_LAYOUT_DIM ||
    typeof rows !== 'number' ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > MAX_LAYOUT_DIM
  ) {
    return null;
  }
  if (
    !Array.isArray(candidate.tiles) ||
    candidate.tiles.length !== cols * rows ||
    !candidate.tiles.every((tile) => typeof tile === 'number' && Number.isFinite(tile))
  ) {
    return null;
  }
  if (!Array.isArray(candidate.furniture) || !candidate.furniture.every(isValidFurnitureItem)) {
    return null;
  }
  for (const key of OPTIONAL_LAYOUT_ARRAY_KEYS) {
    if (candidate[key] !== undefined && !Array.isArray(candidate[key])) return null;
  }
  return candidate;
}

const CHARACTER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID_RE = /^custom_[a-z0-9]{1,40}$/;
const BASE_RE = /^[a-z0-9_]{1,64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_LABEL_CHARS = 64;

function isValidProfile(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value) || typeof value.body !== 'string') return false;
  if (value.id !== undefined && (typeof value.id !== 'string' || !CHARACTER_ID_RE.test(value.id))) {
    return false;
  }
  if (value.name !== undefined && typeof value.name !== 'string') return false;
  return true;
}

function isValidItem(value: unknown): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    ITEM_ID_RE.test(value.id) &&
    typeof value.piece === 'string' &&
    value.piece.length > 0 &&
    typeof value.label === 'string' &&
    value.label.trim().length > 0 &&
    value.label.length <= MAX_LABEL_CHARS &&
    typeof value.base === 'string' &&
    BASE_RE.test(value.base) &&
    typeof value.png === 'string' &&
    BASE64_RE.test(value.png)
  );
}

export function parseStoredCharacters(value: unknown): StoredCharacters | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== undefined && value.version !== 1) return null;
  const rawProfiles = value.profiles;
  if (
    !Array.isArray(rawProfiles) ||
    rawProfiles.length === 0 ||
    rawProfiles.length > MAX_PROFILES ||
    !rawProfiles.every(isValidProfile)
  ) {
    return null;
  }
  const rawItems = value.items;
  if (rawItems === undefined) {
    return { profiles: rawProfiles, items: [] };
  }
  if (!Array.isArray(rawItems) || rawItems.length > MAX_ITEMS || !rawItems.every(isValidItem)) {
    return null;
  }
  const ids = new Set(rawItems.map((item) => item.id));
  if (ids.size !== rawItems.length) return null;
  return { profiles: rawProfiles, items: rawItems };
}

function parseAreaMappings(value: unknown): Record<string, string[]> | undefined {
  if (!isPlainObject(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [key, labels] of Object.entries(value)) {
    if (!Array.isArray(labels) || !labels.every((label) => typeof label === 'string')) {
      return undefined;
    }
    out[key] = labels;
  }
  return out;
}

export function parseStoredSettings(value: unknown): OrcaOfficeSettings | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== undefined && value.version !== 1) return null;
  const out: OrcaOfficeSettings = {};
  if (value.alwaysShowLabels !== undefined) {
    if (typeof value.alwaysShowLabels !== 'boolean') return null;
    out.alwaysShowLabels = value.alwaysShowLabels;
  }
  if (value.showAreas !== undefined) {
    if (typeof value.showAreas !== 'boolean') return null;
    out.showAreas = value.showAreas;
  }
  if (value.lastSeenVersion !== undefined) {
    if (
      typeof value.lastSeenVersion !== 'string' ||
      value.lastSeenVersion.length > MAX_VERSION_CHARS
    ) {
      return null;
    }
    out.lastSeenVersion = value.lastSeenVersion;
  }
  if (value.areaMappings !== undefined) {
    const mappings = parseAreaMappings(value.areaMappings);
    if (!mappings) return null;
    out.areaMappings = mappings;
  }
  return out;
}

export function createOfficeStorage(storage?: OrcaStorageApi) {
  let writeChain: Promise<unknown> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = writeChain.then(fn, fn);
    writeChain = run.catch(() => {});
    return run;
  }

  async function safeGet(key: string): Promise<unknown> {
    if (!storage) return undefined;
    try {
      return await storage.get(key);
    } catch {
      return undefined;
    }
  }

  async function readCurrentCharacters(): Promise<StoredCharacters | null> {
    return parseStoredCharacters(await safeGet(STORAGE_KEYS.characters));
  }

  async function loadState(): Promise<LoadedOfficeState> {
    return serialize(async () => {
      if (!storage) {
        return { writable: false, layout: null, characters: null, settings: null };
      }
      const [rawLayout, rawCharacters, rawSettings] = await Promise.all([
        safeGet(STORAGE_KEYS.layout),
        safeGet(STORAGE_KEYS.characters),
        safeGet(STORAGE_KEYS.settings),
      ]);
      return {
        writable: true,
        layout: parseStoredLayout(rawLayout),
        characters: parseStoredCharacters(rawCharacters),
        settings: parseStoredSettings(rawSettings),
      };
    });
  }

  async function saveLayout(input: unknown): Promise<SaveResult> {
    return serialize(async () => {
      if (!storage) {
        return { ok: false, code: 'UNAVAILABLE', error: 'Orca storage is unavailable.' };
      }
      const layout = parseStoredLayout(input);
      if (!layout) {
        return { ok: false, code: 'INVALID', error: 'Save refused: invalid layout payload.' };
      }
      const record = { version: 1, layout };
      const size = checkSizeLimit(record);
      if (!size.ok) {
        return { ok: false, code: 'SIZE_LIMIT', error: size.error };
      }
      try {
        await storage.set(STORAGE_KEYS.layout, record);
        return { ok: true, bytes: size.bytes };
      } catch {
        return {
          ok: false,
          code: 'STORAGE_ERROR',
          error: 'Failed to save layout to Orca storage.',
        };
      }
    });
  }

  async function saveCharacters(input: unknown): Promise<
    SaveResult<{
      profiles: Record<string, unknown>[] | null;
      items: Record<string, unknown>[] | null;
      saveId?: string;
    }>
  > {
    return serialize(async () => {
      const saveId =
        isPlainObject(input) && typeof input.saveId === 'string' ? input.saveId : undefined;
      if (!storage) {
        return {
          ok: false,
          code: 'UNAVAILABLE',
          error: 'Orca storage is unavailable.',
          profiles: null,
          items: null,
          saveId,
        };
      }
      const current = await readCurrentCharacters();
      if (!isPlainObject(input)) {
        return {
          ok: false,
          code: 'INVALID',
          error: 'Save refused: invalid character profiles payload.',
          profiles: current?.profiles ?? null,
          items: current?.items ?? null,
          saveId,
        };
      }
      const candidate =
        input.items === undefined
          ? { profiles: input.profiles, items: current?.items ?? [] }
          : { profiles: input.profiles, items: input.items };
      const parsed = parseStoredCharacters(candidate);
      if (!parsed) {
        return {
          ok: false,
          code: 'INVALID',
          error: 'Save refused: invalid character profiles payload.',
          profiles: current?.profiles ?? null,
          items: current?.items ?? null,
          saveId,
        };
      }
      const record = { version: 1, profiles: parsed.profiles, items: parsed.items };
      const size = checkSizeLimit(record);
      if (!size.ok) {
        return {
          ok: false,
          code: 'SIZE_LIMIT',
          error: size.error,
          profiles: current?.profiles ?? null,
          items: current?.items ?? null,
          saveId,
        };
      }
      try {
        await storage.set(STORAGE_KEYS.characters, record);
        return {
          ok: true,
          bytes: size.bytes,
          profiles: parsed.profiles,
          items: parsed.items,
          saveId,
        };
      } catch {
        return {
          ok: false,
          code: 'STORAGE_ERROR',
          error: 'Failed to save characters to Orca storage.',
          profiles: current?.profiles ?? null,
          items: current?.items ?? null,
          saveId,
        };
      }
    });
  }

  async function saveSettings(
    input: unknown,
  ): Promise<SaveResult<{ settings: OrcaOfficeSettings }>> {
    return serialize(async () => {
      if (!storage) {
        return { ok: false, code: 'UNAVAILABLE', error: 'Orca storage is unavailable.' };
      }
      const patch = parseStoredSettings(input);
      if (!patch) {
        return { ok: false, code: 'INVALID', error: 'Save refused: invalid settings payload.' };
      }
      const existing = parseStoredSettings(await safeGet(STORAGE_KEYS.settings)) ?? {};
      const merged: OrcaOfficeSettings = { ...existing, ...patch };
      const size = checkSizeLimit(merged);
      if (!size.ok) {
        return { ok: false, code: 'SIZE_LIMIT', error: size.error };
      }
      try {
        await storage.set(STORAGE_KEYS.settings, merged);
        return { ok: true, bytes: size.bytes, settings: merged };
      } catch {
        return {
          ok: false,
          code: 'STORAGE_ERROR',
          error: 'Failed to save settings to Orca storage.',
        };
      }
    });
  }

  return { loadState, saveLayout, saveCharacters, saveSettings };
}
