import {
  MELO_HF_BASE_URL,
  type MeloLanguageCode,
  getMeloLanguageInfo,
  sanitizeInstalledMeloLanguages,
} from './languages';

export const MELO_INSTALLED_STORAGE_KEY = 'tm_melo_installed_langs';

const IDB_NAME = 'transmatrix-melotts-v1';
const IDB_VERSION = 1;
const IDB_STORE = 'packages';

export interface MeloModelMetadata {
  language: string;
  language_code: string;
  add_blank: number;
  n_speakers: number;
  sample_rate: number;
  speaker_id: number;
  lang_id: number;
  tone_start: number;
}

export interface StoredMeloPackage {
  code: MeloLanguageCode;
  metadata: MeloModelMetadata;
  tokensText: string;
  lexiconText: string;
  modelBuffer: ArrayBuffer;
  sizeBytes: number;
  installedAt: number;
}

export interface MeloDownloadProgress {
  code: MeloLanguageCode;
  phase: 'downloading' | 'saving' | 'installed' | 'error' | 'cancelled';
  loaded: number;
  total: number;
  ratio: number;
  error?: string;
}

function openPackageDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this context.'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'code' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open MeloTTS package database.'));
  });
}

export async function listInstalledPackageCodesFromIdb(): Promise<MeloLanguageCode[]> {
  const db = await openPackageDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      db.close();
      resolve(sanitizeInstalledMeloLanguages(req.result));
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to list installed MeloTTS packages.'));
    };
  });
}

export async function getStoredMeloPackage(
  code: MeloLanguageCode,
): Promise<StoredMeloPackage | null> {
  const db = await openPackageDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(code);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as StoredMeloPackage | undefined) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error(`Failed to read MeloTTS package "${code}".`));
    };
  });
}

export async function saveStoredMeloPackage(pkg: StoredMeloPackage): Promise<void> {
  const db = await openPackageDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(pkg);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error(`Failed to store MeloTTS package "${pkg.code}".`));
    };
  });
}

export async function deleteStoredMeloPackage(code: MeloLanguageCode): Promise<void> {
  const db = await openPackageDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(code);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error(`Failed to delete MeloTTS package "${code}".`));
    };
  });
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status}) for ${url}`);
  }
  return response.text();
}

async function fetchBinaryWithProgress(
  url: string,
  onChunk: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status}) for ${url}`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  const total = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;

  if (!response.body) {
    const buf = await response.arrayBuffer();
    onChunk(buf.byteLength, total || buf.byteLength);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastReported = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      if (loaded - lastReported >= 512 * 1024 || (total > 0 && loaded >= total)) {
        lastReported = loaded;
        onChunk(loaded, total);
      }
    }
  }

  onChunk(loaded, total || loaded);

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

/**
 * Downloads a MeloTTS language package from Hugging Face (`MiaoMint/MeloTTS-ONNX`)
 * and stores it persistently in IndexedDB.
 */
export async function downloadAndInstallMeloPackage(
  code: MeloLanguageCode,
  onProgress?: (progress: MeloDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<StoredMeloPackage> {
  const info = getMeloLanguageInfo(code);
  const baseUrl = `${MELO_HF_BASE_URL}/${info.remoteFolder}`;

  onProgress?.({
    code,
    phase: 'downloading',
    loaded: 0,
    total: info.approxSizeMb * 1024 * 1024,
    ratio: 0,
  });

  const [metadataRaw, tokensText, lexiconText] = await Promise.all([
    fetchText(`${baseUrl}/metadata.json`, signal),
    fetchText(`${baseUrl}/tokens.txt`, signal),
    fetchText(`${baseUrl}/lexicon.txt`, signal),
  ]);

  const metadata = JSON.parse(metadataRaw) as MeloModelMetadata;

  const modelBuffer = await fetchBinaryWithProgress(
    `${baseUrl}/model.onnx`,
    (loaded, total) => {
      const effectiveTotal = total > 0 ? total : info.approxSizeMb * 1024 * 1024;
      const ratio = effectiveTotal > 0 ? Math.min(0.99, loaded / effectiveTotal) : 0;
      onProgress?.({
        code,
        phase: 'downloading',
        loaded,
        total: effectiveTotal,
        ratio,
      });
    },
    signal,
  );

  onProgress?.({
    code,
    phase: 'saving',
    loaded: modelBuffer.byteLength,
    total: modelBuffer.byteLength,
    ratio: 0.99,
  });

  const pkg: StoredMeloPackage = {
    code,
    metadata,
    tokensText,
    lexiconText,
    modelBuffer,
    sizeBytes: modelBuffer.byteLength + tokensText.length + lexiconText.length,
    installedAt: Date.now(),
  };

  await saveStoredMeloPackage(pkg);

  onProgress?.({
    code,
    phase: 'installed',
    loaded: pkg.sizeBytes,
    total: pkg.sizeBytes,
    ratio: 1,
  });

  return pkg;
}

/**
 * Loads the list of installed MeloTTS language packages from `chrome.storage.local`.
 */
export async function loadInstalledTtsLanguages(): Promise<MeloLanguageCode[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }
  const raw = await chrome.storage.local.get(MELO_INSTALLED_STORAGE_KEY);
  return sanitizeInstalledMeloLanguages(raw[MELO_INSTALLED_STORAGE_KEY]);
}

/**
 * Persists the installed MeloTTS language codes to `chrome.storage.local`.
 */
export async function saveInstalledTtsLanguages(codes: readonly MeloLanguageCode[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  const sanitized = sanitizeInstalledMeloLanguages(codes);
  await chrome.storage.local.set({ [MELO_INSTALLED_STORAGE_KEY]: sanitized });
}

/**
 * Subscribes to `chrome.storage.local` updates for `installedTtsLanguages`.
 */
export function subscribeInstalledTtsLanguages(
  onChange: (languages: MeloLanguageCode[]) => void,
): () => void {
  let onChanged: typeof chrome.storage.onChanged | undefined;
  try {
    onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
    if (!onChanged?.addListener) {
      return () => {};
    }
  } catch {
    return () => {};
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local' || !(MELO_INSTALLED_STORAGE_KEY in changes)) {
      return;
    }
    const next = sanitizeInstalledMeloLanguages(changes[MELO_INSTALLED_STORAGE_KEY]?.newValue);
    onChange(next);
  };

  try {
    onChanged.addListener(listener);
  } catch {
    return () => {};
  }
  return () => {
    try {
      chrome.storage?.onChanged?.removeListener?.(listener);
    } catch {
      // Ignore Extension context invalidated errors during teardown/reload.
    }
  };
}
