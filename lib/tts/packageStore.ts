import {
  SUPERTONIC_HF_BASE_URL,
  SUPERTONIC_MODEL_ID,
  SUPERTONIC_VOICE_IDS,
  type SupertonicVoiceId,
} from './languages';

export const SUPERTONIC_INSTALLED_STORAGE_KEY = 'tm_supertonic3_installed';

const IDB_NAME = 'transmatrix-supertonic3-v2';
const IDB_VERSION = 1;
const IDB_MANIFEST_STORE = 'models';
const IDB_CHUNK_STORE = 'chunks';

/** 16 MB per IndexedDB record stays well below Chrome's ~128 MB IPC/structured-clone limit. */
const IDB_CHUNK_BYTES = 16 * 1024 * 1024;

export interface SupertonicConfig {
  tts_version?: string;
  ae: {
    sample_rate: number;
    base_chunk_size: number;
    chunk_compress_factor?: number;
    ldim?: number;
  };
  ttl: {
    latent_dim: number;
    chunk_compress_factor: number;
  };
  dp?: {
    latent_dim?: number;
    chunk_compress_factor?: number;
  };
}

export interface SupertonicVoiceStyleTensorData {
  dims: number[];
  data: unknown;
}

export interface SupertonicVoiceStyleJson {
  style_ttl: SupertonicVoiceStyleTensorData;
  style_dp: SupertonicVoiceStyleTensorData;
}

type OnnxAssetKey = 'durationPredictor' | 'textEncoder' | 'vectorEstimator' | 'vocoder';

interface StoredSupertonicManifest {
  id: typeof SUPERTONIC_MODEL_ID;
  config: SupertonicConfig;
  unicodeIndexer: number[];
  voiceStyles: Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  chunkCounts: Record<OnnxAssetKey, number>;
  byteLengths: Record<OnnxAssetKey, number>;
  sizeBytes: number;
  installedAt: number;
}

interface StoredChunkRecord {
  key: string;
  data: Uint8Array;
}

export interface StoredSupertonicModel {
  id: typeof SUPERTONIC_MODEL_ID;
  config: SupertonicConfig;
  unicodeIndexer: number[];
  durationPredictorBuffer: ArrayBuffer;
  textEncoderBuffer: ArrayBuffer;
  vectorEstimatorBuffer: ArrayBuffer;
  vocoderBuffer: ArrayBuffer;
  voiceStyles: Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  sizeBytes: number;
  installedAt: number;
}

export interface TtsModelDownloadProgress {
  phase: 'downloading' | 'saving' | 'installed' | 'error' | 'cancelled';
  loaded: number;
  total: number;
  ratio: number;
  currentFile?: string;
  error?: string;
}

interface OnnxAssetSpec {
  readonly key: OnnxAssetKey;
  readonly label: string;
  readonly path: string;
  readonly approxBytes: number;
}

const ONNX_ASSETS: readonly OnnxAssetSpec[] = [
  {
    key: 'durationPredictor',
    label: 'Duration predictor',
    path: 'onnx/duration_predictor.onnx',
    approxBytes: 3_700_147,
  },
  {
    key: 'textEncoder',
    label: 'Text encoder',
    path: 'onnx/text_encoder.onnx',
    approxBytes: 36_416_150,
  },
  {
    key: 'vectorEstimator',
    label: 'Vector estimator',
    path: 'onnx/vector_estimator.onnx',
    approxBytes: 256_534_781,
  },
  {
    key: 'vocoder',
    label: 'Vocoder',
    path: 'onnx/vocoder.onnx',
    approxBytes: 101_424_195,
  },
] as const;

const TOTAL_APPROX_ONNX_BYTES = ONNX_ASSETS.reduce((acc, item) => acc + item.approxBytes, 0);
const METADATA_APPROX_BYTES = 3_200_000;

function chunkKey(assetKey: OnnxAssetKey, index: number): string {
  return `${SUPERTONIC_MODEL_ID}:${assetKey}:${index}`;
}

function openModelDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this context.'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_MANIFEST_STORE)) {
        db.createObjectStore(IDB_MANIFEST_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(IDB_CHUNK_STORE)) {
        db.createObjectStore(IDB_CHUNK_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error('Failed to open Supertonic 3 model database.'));
  });
}

function putChunk(db: IDBDatabase, key: string, data: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CHUNK_STORE, 'readwrite');
    tx.objectStore(IDB_CHUNK_STORE).put({ key, data } satisfies StoredChunkRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed to store chunk "${key}".`));
  });
}

function getChunk(db: IDBDatabase, key: string): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CHUNK_STORE, 'readonly');
    const req = tx.objectStore(IDB_CHUNK_STORE).get(key);
    req.onsuccess = () => {
      const rec = req.result as StoredChunkRecord | undefined;
      resolve(rec ? rec.data : null);
    };
    req.onerror = () => reject(req.error ?? new Error(`Failed to read chunk "${key}".`));
  });
}

async function saveAssetChunks(
  db: IDBDatabase,
  assetKey: OnnxAssetKey,
  buffer: ArrayBuffer,
): Promise<number> {
  const bytes = new Uint8Array(buffer);
  const count = Math.max(1, Math.ceil(bytes.byteLength / IDB_CHUNK_BYTES));
  for (let i = 0; i < count; i += 1) {
    const start = i * IDB_CHUNK_BYTES;
    const end = Math.min(bytes.byteLength, start + IDB_CHUNK_BYTES);
    // Copy slice into its own compact buffer so structured clone only transfers this chunk.
    const slice = bytes.slice(start, end);
    await putChunk(db, chunkKey(assetKey, i), slice);
  }
  return count;
}

async function readAssetChunks(
  db: IDBDatabase,
  assetKey: OnnxAssetKey,
  count: number,
  byteLength: number,
): Promise<ArrayBuffer> {
  const out = new Uint8Array(byteLength);
  let offset = 0;
  for (let i = 0; i < count; i += 1) {
    const chunk = await getChunk(db, chunkKey(assetKey, i));
    if (!chunk) {
      throw new Error(`Missing model chunk "${assetKey}:${i}". Reinstall the Supertonic 3 model.`);
    }
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

export async function isSupertonicModelInstalledInIdb(): Promise<boolean> {
  const db = await openModelDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_MANIFEST_STORE, 'readonly');
    const store = tx.objectStore(IDB_MANIFEST_STORE);
    const req = store.getKey(SUPERTONIC_MODEL_ID);
    req.onsuccess = () => {
      db.close();
      resolve(req.result === SUPERTONIC_MODEL_ID);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to check Supertonic 3 installation state.'));
    };
  });
}

export async function getStoredSupertonicModel(): Promise<StoredSupertonicModel | null> {
  const db = await openModelDb();
  try {
    const manifest = await new Promise<StoredSupertonicManifest | null>((resolve, reject) => {
      const tx = db.transaction(IDB_MANIFEST_STORE, 'readonly');
      const req = tx.objectStore(IDB_MANIFEST_STORE).get(SUPERTONIC_MODEL_ID);
      req.onsuccess = () =>
        resolve((req.result as StoredSupertonicManifest | undefined) ?? null);
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to read Supertonic 3 manifest from IndexedDB.'));
    });

    if (!manifest) {
      return null;
    }

    const durationPredictorBuffer = await readAssetChunks(
      db,
      'durationPredictor',
      manifest.chunkCounts.durationPredictor,
      manifest.byteLengths.durationPredictor,
    );
    const textEncoderBuffer = await readAssetChunks(
      db,
      'textEncoder',
      manifest.chunkCounts.textEncoder,
      manifest.byteLengths.textEncoder,
    );
    const vectorEstimatorBuffer = await readAssetChunks(
      db,
      'vectorEstimator',
      manifest.chunkCounts.vectorEstimator,
      manifest.byteLengths.vectorEstimator,
    );
    const vocoderBuffer = await readAssetChunks(
      db,
      'vocoder',
      manifest.chunkCounts.vocoder,
      manifest.byteLengths.vocoder,
    );

    return {
      id: manifest.id,
      config: manifest.config,
      unicodeIndexer: manifest.unicodeIndexer,
      voiceStyles: manifest.voiceStyles,
      durationPredictorBuffer,
      textEncoderBuffer,
      vectorEstimatorBuffer,
      vocoderBuffer,
      sizeBytes: manifest.sizeBytes,
      installedAt: manifest.installedAt,
    };
  } finally {
    db.close();
  }
}

export async function deleteStoredSupertonicModel(): Promise<void> {
  const db = await openModelDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_MANIFEST_STORE, IDB_CHUNK_STORE], 'readwrite');
    tx.objectStore(IDB_MANIFEST_STORE).clear();
    tx.objectStore(IDB_CHUNK_STORE).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to delete Supertonic 3 model from IndexedDB.'));
    };
  });
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status}) for ${url}`);
  }
  return (await response.json()) as T;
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
  let lastReportedBytes = 0;
  let lastReportedAt = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = Date.now();
      if (
        loaded - lastReportedBytes >= 128 * 1024 ||
        now - lastReportedAt >= 200 ||
        (total > 0 && loaded >= total)
      ) {
        lastReportedBytes = loaded;
        lastReportedAt = now;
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
 * Downloads the Supertonic 3 multilingual ONNX model bundle and all 10 voice style presets
 * from Hugging Face (`Supertone/supertonic-3`) and persists them in IndexedDB in 16 MB chunks.
 */
export async function downloadAndInstallSupertonicModel(
  onProgress?: (progress: TtsModelDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  let estimatedTotalBytes = TOTAL_APPROX_ONNX_BYTES + METADATA_APPROX_BYTES;
  let completedBytes = 0;

  const reportProgress = (loaded: number, currentFile: string): void => {
    const effectiveTotal = Math.max(estimatedTotalBytes, loaded, 1);
    const ratio = Math.min(0.99, loaded / effectiveTotal);
    onProgress?.({
      phase: 'downloading',
      loaded,
      total: effectiveTotal,
      ratio,
      currentFile,
    });
  };

  reportProgress(0, 'Config & voice presets');

  const config = await fetchJson<SupertonicConfig>(`${SUPERTONIC_HF_BASE_URL}/onnx/tts.json`, signal);
  completedBytes += 8_253;
  reportProgress(completedBytes, 'Tokenizer');

  const unicodeIndexer = await fetchJson<number[]>(
    `${SUPERTONIC_HF_BASE_URL}/onnx/unicode_indexer.json`,
    signal,
  );
  completedBytes += 277_676;
  reportProgress(completedBytes, `Voice presets (0/${SUPERTONIC_VOICE_IDS.length})`);

  const voiceStyles = {} as Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  let voicesCompleted = 0;
  const voiceQueue = [...SUPERTONIC_VOICE_IDS];
  const workerCount = 4;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (voiceQueue.length > 0) {
        const voiceId = voiceQueue.shift();
        if (!voiceId) break;
        const style = await fetchJson<SupertonicVoiceStyleJson>(
          `${SUPERTONIC_HF_BASE_URL}/voice_styles/${voiceId}.json`,
          signal,
        );
        voiceStyles[voiceId] = style;
        voicesCompleted += 1;
        completedBytes += 291_500;
        reportProgress(
          completedBytes,
          `Voice presets (${voicesCompleted}/${SUPERTONIC_VOICE_IDS.length})`,
        );
      }
    }),
  );

  const db = await openModelDb();
  const chunkCounts: Record<OnnxAssetKey, number> = {
    durationPredictor: 0,
    textEncoder: 0,
    vectorEstimator: 0,
    vocoder: 0,
  };
  const byteLengths: Record<OnnxAssetKey, number> = {
    durationPredictor: 0,
    textEncoder: 0,
    vectorEstimator: 0,
    vocoder: 0,
  };

  try {
    for (const asset of ONNX_ASSETS) {
      let adjustedForAsset = false;
      reportProgress(completedBytes, asset.label);

      const buffer = await fetchBinaryWithProgress(
        `${SUPERTONIC_HF_BASE_URL}/${asset.path}`,
        (loaded, total) => {
          if (!adjustedForAsset && total > 0) {
            estimatedTotalBytes += total - asset.approxBytes;
            adjustedForAsset = true;
          }
          reportProgress(completedBytes + loaded, asset.label);
        },
        signal,
      );

      if (!adjustedForAsset) {
        estimatedTotalBytes += buffer.byteLength - asset.approxBytes;
      }
      completedBytes += buffer.byteLength;
      byteLengths[asset.key] = buffer.byteLength;

      // Persist each ONNX file in 16 MB chunks immediately to keep peak RAM bounded
      // and avoid Chrome's single-record IndexedDB size limit.
      reportProgress(completedBytes, `Saving ${asset.label}`);
      chunkCounts[asset.key] = await saveAssetChunks(db, asset.key, buffer);
    }

    onProgress?.({
      phase: 'saving',
      loaded: completedBytes,
      total: completedBytes,
      ratio: 0.99,
      currentFile: 'Finalizing local storage',
    });

    const manifest: StoredSupertonicManifest = {
      id: SUPERTONIC_MODEL_ID,
      config,
      unicodeIndexer,
      voiceStyles,
      chunkCounts,
      byteLengths,
      sizeBytes: completedBytes,
      installedAt: Date.now(),
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_MANIFEST_STORE, 'readwrite');
      tx.objectStore(IDB_MANIFEST_STORE).put(manifest);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to store Supertonic 3 manifest in IndexedDB.'));
    });
  } finally {
    db.close();
  }

  onProgress?.({
    phase: 'installed',
    loaded: completedBytes,
    total: completedBytes,
    ratio: 1,
  });
}

/**
 * Loads whether the Supertonic 3 model is installed from `chrome.storage.local`.
 */
export async function loadTtsModelInstalled(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return false;
  }
  const raw = await chrome.storage.local.get(SUPERTONIC_INSTALLED_STORAGE_KEY);
  return raw[SUPERTONIC_INSTALLED_STORAGE_KEY] === true;
}

/**
 * Persists the Supertonic 3 installation flag to `chrome.storage.local`.
 */
export async function saveTtsModelInstalled(installed: boolean): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  await chrome.storage.local.set({ [SUPERTONIC_INSTALLED_STORAGE_KEY]: Boolean(installed) });
}

/**
 * Subscribes to `chrome.storage.local` updates for `SUPERTONIC_INSTALLED_STORAGE_KEY`.
 */
export function subscribeTtsModelInstalled(onChange: (installed: boolean) => void): () => void {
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
    if (areaName !== 'local' || !(SUPERTONIC_INSTALLED_STORAGE_KEY in changes)) {
      return;
    }
    onChange(changes[SUPERTONIC_INSTALLED_STORAGE_KEY]?.newValue === true);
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
