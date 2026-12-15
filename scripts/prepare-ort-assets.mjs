#!/usr/bin/env node
/**
 * Copies ONNX Runtime Web WASM binaries and Kuromoji Japanese dictionary
 * into `public/` so Supertonic 3 TTS and Japanese furigana run offline in the MV3 offscreen document
 * without loading executable code from external CDNs.
 */

import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const ORT_SRC_DIR = path.join(repoRoot, 'node_modules', 'onnxruntime-web', 'dist');
const ORT_OUT_DIR = path.join(repoRoot, 'public', 'ort');

const KUROMOJI_SRC_DIR = path.join(repoRoot, 'node_modules', 'kuromoji', 'dict');
const KUROMOJI_OUT_DIR = path.join(repoRoot, 'public', 'kuromoji-dict');

const ORT_FILES = [
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
];

function copyOrtAssets() {
  rmSync(ORT_OUT_DIR, { recursive: true, force: true });
  mkdirSync(ORT_OUT_DIR, { recursive: true });
  for (const file of ORT_FILES) {
    const src = path.join(ORT_SRC_DIR, file);
    const dst = path.join(ORT_OUT_DIR, file);
    copyFileSync(src, dst);
  }
  console.log(`Copied ${ORT_FILES.length} ONNX Runtime WASM files to public/ort/`);
}

function copyKuromojiDict() {
  mkdirSync(KUROMOJI_OUT_DIR, { recursive: true });
  const files = readdirSync(KUROMOJI_SRC_DIR).filter((f) => f.endsWith('.dat.gz'));
  for (const file of files) {
    copyFileSync(path.join(KUROMOJI_SRC_DIR, file), path.join(KUROMOJI_OUT_DIR, file));
  }
  console.log(`Copied ${files.length} Kuromoji dictionary files to public/kuromoji-dict/`);
}

copyOrtAssets();
copyKuromojiDict();
