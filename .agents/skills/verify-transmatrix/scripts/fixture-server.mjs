#!/usr/bin/env node
/**
 * Disposable local HTTP server for TransMatrix verification.
 * Serves:
 *   - GET /health                 -> 200 OK JSON status
 *   - GET /fixture.html           -> Multi-language selectable test page
 *   - GET /v1/models              -> OpenAI-compatible model list (when stub enabled)
 *   - POST /v1/chat/completions   -> Deterministic SSE streaming stub for translation,
 *                                    phrase matching, and grammar explanation
 *
 * Logs every /v1/* request to --log <path> (JSONL) so verification can prove
 * real network side effects and L2 session-cache hits.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function getArg(flag, fallback = null) {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : fallback;
}
const hasFlag = (flag) => args.includes(flag);

const port = Number(getArg('--port', '0'));
const logPath = getArg('--log', null);
const disableStub = hasFlag('--no-stub');
const stubModel = getArg('--model', 'qwen3.5-4b-verify');

const LONG_TEXT = Array.from(
  { length: 45 },
  (_, i) => `Sentence ${i + 1}: TransMatrix translates selected text locally without sending data to external servers.`,
).join(' ');

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>TransMatrix Verification Fixture</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 24px; line-height: 1.7; color: #1f2937; }
    h1 { font-size: 22px; margin-bottom: 16px; }
    section { margin-bottom: 24px; padding: 16px; border: 1px solid #e5e7eb; border-radius: 8px; }
    h2 { font-size: 15px; margin: 0 0 8px; color: #4b5563; }
    p { margin: 0; font-size: 16px; }
    #outside-area { margin-top: 32px; padding: 12px; background: #f9fafb; border-radius: 6px; font-size: 13px; color: #6b7280; }
  </style>
</head>
<body>
  <h1>TransMatrix Verification Fixture</h1>

  <section>
    <h2>English sample</h2>
    <p id="sample-en">The quick brown fox jumps over the lazy dog.</p>
  </section>

  <section>
    <h2>Japanese sample</h2>
    <p id="sample-ja">東京の天気はとても暖かいです。</p>
  </section>

  <section>
    <h2>Chinese sample</h2>
    <p id="sample-zh">今天的天气非常温暖，适合去公园散步。</p>
  </section>

  <section>
    <h2>Long sample (&gt;2000 chars)</h2>
    <p id="sample-long">${LONG_TEXT}</p>
  </section>

  <div id="outside-area">Outside click target area</div>
</body>
</html>
`;

function appendLog(entry) {
  if (!logPath) return;
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
}

function deterministicTranslation(sourceText, targetLangName) {
  const normalized = sourceText.trim();
  const table = {
    'The quick brown fox jumps over the lazy dog.': {
      Chinese: '敏捷的棕色狐狸跳过了懒狗。',
      Japanese: '素早い茶色の狐が怠けた犬を飛び越える。',
      Korean: '재빠른 갈색 여우가 게으른 개를 뛰어넘는다.',
      French: 'Le rapide renard brun saute par-dessus le chien paresseux.',
      German: 'Der schnelle braune Fuchs springt über den faulen Hund.',
      Spanish: 'El rápido zorro marrón salta sobre el perro perezoso.',
    },
    '東京の天気はとても暖かいです。': {
      English: 'The weather in Tokyo is very warm.',
      Chinese: '东京的天气非常暖和。',
      Korean: '도쿄의 날씨는 매우 따뜻합니다.',
    },
    '今天的天气非常温暖，适合去公园散步。': {
      English: 'The weather today is very warm, great for a walk in the park.',
      Japanese: '今日の天気はとても暖かく、公園を散歩するのに最適です。',
      Korean: '오늘 날씨가 매우 따뜻해서 공원을 산책하기 좋습니다.',
    },
  };

  if (table[normalized]?.[targetLangName]) {
    return table[normalized][targetLangName];
  }
  return `[${targetLangName}] ${normalized.slice(0, 120)}`;
}

function buildGrammarJson() {
  return JSON.stringify({
    points: [
      {
        title: 'Present simple action verb',
        explanation: 'Describes a general or habitual action using the third-person singular -s form.',
        examples: [
          {
            sentence: 'The fox jumps over the fence.',
            translation: 'The subject performs a direct action.',
          },
          {
            sentence: 'She reads every morning.',
            translation: 'Expresses a regular routine.',
          },
        ],
      },
    ],
  });
}

function buildMatchPhraseJson(body) {
  const schemaProps = body?.response_format?.json_schema?.schema?.properties?.matches?.properties ?? {};
  const keys = Object.keys(schemaProps);
  const userMsg = (body.messages ?? []).find((m) => m.role === 'user')?.content ?? '';

  // Extract row texts from production prompt lines like: `zh [Chinese (zh)]: "敏捷的棕色狐狸跳过了懒狗。"`
  // (see lib/alignment/prompts.ts buildMatchPhraseMessages). Text is JSON.stringify'd.
  const matches = {};
  for (const key of keys) {
    const lineMatch = userMsg.match(new RegExp(`^${key}\\s*(?:\\[[^\\n]*?\\])?\\s*:\\s*(.+)$`, 'm'));
    if (lineMatch) {
      let raw = lineMatch[1].trim();
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = raw.replace(/^["']|["'],?$/g, '');
      }
      // Pick the first 2-4 characters or first word as a guaranteed verbatim substring.
      const firstToken = raw.split(/\s+/)[0] || raw;
      matches[key] = firstToken.length > 6 ? firstToken.slice(0, 4) : firstToken;
    } else {
      matches[key] = '';
    }
  }
  return JSON.stringify({ matches });
}

function writeSseStream(res, content, includeThink = false) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  const chunks = [];
  if (includeThink) {
    chunks.push('<think>analyzing request</think>');
  }
  const mid = Math.max(1, Math.floor(content.length / 2));
  chunks.push(content.slice(0, mid));
  if (mid < content.length) {
    chunks.push(content.slice(mid));
  }

  for (const delta of chunks) {
    const payload = {
      id: 'chatcmpl-verify',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
    };
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
  res.write(
    `data: ${JSON.stringify({
      id: 'chatcmpl-verify',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\n`,
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, stubEnabled: !disableStub, model: stubModel }));
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/fixture.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
    return;
  }

  if (!disableStub && req.method === 'GET' && url.pathname === '/v1/models') {
    appendLog({ method: 'GET', path: '/v1/models' });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(
      JSON.stringify({
        object: 'list',
        data: [{ id: stubModel, object: 'model', owned_by: 'transmatrix-verify' }],
      }),
    );
    return;
  }

  if (!disableStub && req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid JSON' } }));
        return;
      }

      const schemaName = body?.response_format?.json_schema?.name ?? null;
      const systemMsg = (body.messages ?? []).find((m) => m.role === 'system')?.content ?? '';
      const userMsg = (body.messages ?? []).find((m) => m.role === 'user')?.content ?? '';

      appendLog({
        method: 'POST',
        path: '/v1/chat/completions',
        model: body.model ?? null,
        schemaName,
      });

      if (schemaName === 'grammar_explanation') {
        writeSseStream(res, buildGrammarJson(), true);
        return;
      }

      if (schemaName === 'phrase_match') {
        writeSseStream(res, buildMatchPhraseJson(body), false);
        return;
      }

      const langMatch = systemMsg.match(/from\s+([A-Za-z]+)\s+to\s+([A-Za-z]+)/i);
      const targetLangName = langMatch ? langMatch[2] : 'Target';
      const sourceMatch = userMsg.match(/<source_text>\s*([\s\S]*?)\s*<\/source_text>/);
      const sourceText = sourceMatch ? sourceMatch[1] : userMsg;
      const translated = deterministicTranslation(sourceText, targetLangName);

      writeSseStream(res, translated, false);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(JSON.stringify({ ready: true, port: actualPort, stubEnabled: !disableStub, model: stubModel }));
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
