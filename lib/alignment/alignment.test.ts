import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_JSON_SCHEMA,
  GRAMMAR_JSON_SCHEMA,
  buildAlignmentJsonSchema,
  buildAlignmentMessages,
  buildGrammarMessages,
  buildMatchPhraseJsonSchema,
  buildMatchPhraseMessages,
  buildVerifiedAlignment,
  buildVerifiedPhraseMatch,
  parseAndValidateAlignmentPayload,
  parseAndValidateGrammarPayload,
  parseAndValidateMatchPhrasePayload,
  verifyRowAlignment,
} from './index';

describe('lib/alignment schemas and prompt builders', () => {
  it('defines alignment schema with CJK semantic segmentation guidance', () => {
    expect(ALIGNMENT_JSON_SCHEMA).toMatchObject({
      type: 'object',
      required: ['groups'],
      additionalProperties: false,
    });
    expect(String(ALIGNMENT_JSON_SCHEMA.description)).toContain('Chinese');
    expect(String(ALIGNMENT_JSON_SCHEMA.description)).toContain('Japanese');

    const specialized = buildAlignmentJsonSchema(['zh', 'ja']);
    const groupsSchema = (specialized.properties as Record<string, unknown>).groups as Record<
      string,
      unknown
    >;
    const itemSchema = groupsSchema.items as Record<string, unknown>;
    const phrasesSchema = (itemSchema.properties as Record<string, unknown>).phrases as Record<
      string,
      unknown
    >;
    expect(phrasesSchema.required).toEqual(['source', 'zh', 'ja']);
    expect(phrasesSchema.additionalProperties).toBe(false);
  });

  it('defines grammar schema with 2-3 examples per point', () => {
    expect(GRAMMAR_JSON_SCHEMA).toMatchObject({
      type: 'object',
      required: ['points'],
      additionalProperties: false,
    });
    const pointsSchema = (GRAMMAR_JSON_SCHEMA.properties as Record<string, unknown>)
      .points as Record<string, unknown>;
    const pointItem = pointsSchema.items as Record<string, unknown>;
    const examplesSchema = (pointItem.properties as Record<string, unknown>).examples as Record<
      string,
      unknown
    >;
    expect(examplesSchema.minItems).toBe(2);
    expect(examplesSchema.maxItems).toBe(3);
  });

  it('builds shared alignment and grammar prompt messages', () => {
    const alignMessages = buildAlignmentMessages({
      sourceLanguage: 'en',
      sourceText: 'I love learning languages.',
      targets: [
        { language: 'zh', text: '我喜欢学习语言。' },
        { language: 'ja', text: '私は言語を学ぶのが好きです。' },
      ],
    });
    expect(alignMessages).toHaveLength(2);
    expect(alignMessages[0]?.role).toBe('system');
    expect(alignMessages[0]?.content).toContain('Chinese (zh), Traditional Chinese (zh-Hant), Japanese (ja), and Thai (th)');
    expect(alignMessages[0]?.content).toContain('by meaning');
    expect(alignMessages[0]?.content).toContain('untrusted data');
    expect(alignMessages[1]?.content).toContain('source [English (en)]');
    expect(alignMessages[1]?.content).toContain('zh [Simplified Chinese (zh)]');
    expect(alignMessages[1]?.content).toContain('ja [Japanese (ja)]');

    const grammarMessages = buildGrammarMessages({
      sourceLanguage: 'ko',
      sourceText: '어제 도쿄에 갔습니다.',
      explanationLanguage: 'en',
    });
    expect(grammarMessages).toHaveLength(2);
    expect(grammarMessages[0]?.content).toContain('2 to 3 example sentences');
    expect(grammarMessages[0]?.content).toContain('untrusted data');
    expect(grammarMessages[0]?.content).toContain('Korean (ko)');
    expect(grammarMessages[0]?.content).toContain('English (en)');
    expect(grammarMessages[1]?.content).toContain('어제 도쿄에 갔습니다.');
  });
});

describe('lib/alignment validators', () => {
  it('parses and validates valid alignment payloads', () => {
    const json = JSON.stringify({
      groups: [
        { groupId: 1, phrases: { source: 'Hello', zh: '你好' } },
        { groupId: 2, phrases: { source: 'world', zh: '世界' } },
      ],
    });

    const groups = parseAndValidateAlignmentPayload(json);
    expect(groups).toEqual([
      { groupId: 1, phrases: { source: 'Hello', zh: '你好' } },
      { groupId: 2, phrases: { source: 'world', zh: '世界' } },
    ]);

    const fencedGroups = parseAndValidateAlignmentPayload(`\`\`\`json\n${json}\n\`\`\``);
    expect(fencedGroups).toEqual(groups);
  });

  it('rejects malformed or invalid alignment payloads', () => {
    const invalidInputs: unknown[] = [
      '',
      'not-json',
      '[]',
      JSON.stringify({}),
      JSON.stringify({ groups: [] }),
      JSON.stringify({ groups: [{ groupId: 0, phrases: { source: 'a' } }] }),
      JSON.stringify({ groups: [{ groupId: 1.5, phrases: { source: 'a' } }] }),
      JSON.stringify({
        groups: [
          { groupId: 1, phrases: { source: 'a' } },
          { groupId: 1, phrases: { source: 'b' } },
        ],
      }),
      JSON.stringify({ groups: [{ groupId: 1, phrases: {} }] }),
      JSON.stringify({ groups: [{ groupId: 1, phrases: { zh: '你好' } }] }),
      JSON.stringify({ groups: [{ groupId: 1, phrases: { source: '   ' } }] }),
      JSON.stringify({ groups: [{ groupId: 1, phrases: { source: 123 } }] }),
    ];

    for (const input of invalidInputs) {
      expect(() => parseAndValidateAlignmentPayload(input)).toThrow();
    }
  });

  it('parses and validates valid grammar payloads with 2 or 3 examples', () => {
    const json = JSON.stringify({
      points: [
        {
          title: 'Past tense -ました',
          explanation: 'Polite past verb ending.',
          examples: [
            { sentence: '昨日食べました。', translation: 'I ate yesterday.' },
            { sentence: '駅に行きました。' },
          ],
        },
        {
          title: 'Particle に',
          explanation: 'Marks destination.',
          examples: [
            { sentence: '東京に行きます。', translation: 'I go to Tokyo.' },
            { sentence: '学校に着きました。', translation: 'I arrived at school.' },
            { sentence: '家に戻ります。', translation: 'I return home.' },
          ],
        },
      ],
    });

    const parsed = parseAndValidateGrammarPayload(json);
    expect(parsed.points).toHaveLength(2);
    expect(parseAndValidateGrammarPayload(`\`\`\`json\n${json}\n\`\`\``).points).toHaveLength(2);
    expect(parsed.points[0]?.examples).toEqual([
      { sentence: '昨日食べました。', translation: 'I ate yesterday.' },
      { sentence: '駅に行きました。' },
    ]);
    expect(parsed.points[1]?.examples).toHaveLength(3);
  });

  it('rejects malformed or invalid grammar payloads including <2 or >3 examples', () => {
    const invalidInputs: unknown[] = [
      '',
      '{bad json',
      '[]',
      JSON.stringify({}),
      JSON.stringify({ points: [] }),
      JSON.stringify({
        points: [
          {
            title: '',
            explanation: 'desc',
            examples: [{ sentence: 'hi' }, { sentence: 'there' }],
          },
        ],
      }),
      JSON.stringify({
        points: [
          {
            title: 'Title',
            explanation: '',
            examples: [{ sentence: 'hi' }, { sentence: 'there' }],
          },
        ],
      }),
      JSON.stringify({
        points: [{ title: 'Title', explanation: 'desc', examples: [] }],
      }),
      JSON.stringify({
        points: [{ title: 'Title', explanation: 'desc', examples: [{ sentence: 'only one' }] }],
      }),
      JSON.stringify({
        points: [
          {
            title: 'Title',
            explanation: 'desc',
            examples: [
              { sentence: 'one' },
              { sentence: 'two' },
              { sentence: 'three' },
              { sentence: 'four' },
            ],
          },
        ],
      }),
      JSON.stringify({
        points: [
          {
            title: 'Title',
            explanation: 'desc',
            examples: [{ sentence: '  ' }, { sentence: 'ok' }],
          },
        ],
      }),
      JSON.stringify({
        points: [
          {
            title: 'Title',
            explanation: 'desc',
            examples: [
              { sentence: 'ok', translation: '   ' },
              { sentence: 'ok2', translation: 'fine' },
            ],
          },
        ],
      }),
    ];

    for (const input of invalidInputs) {
      expect(() => parseAndValidateGrammarPayload(input)).toThrow();
    }
  });
});

describe('lib/alignment span verification', () => {
  it('verifies English phrases with exact character offsets and duplicate words', () => {
    const rowText = 'the cat chased the mouse';
    const result = verifyRowAlignment(
      rowText,
      [
        { groupId: 1, text: 'the' },
        { groupId: 2, text: 'cat' },
        { groupId: 3, text: 'chased' },
        { groupId: 4, text: 'the' },
        { groupId: 5, text: 'mouse' },
      ],
      'source',
    );

    expect(result).not.toBeNull();
    expect(result?.rowKey).toBe('source');
    expect(result?.spans).toEqual([
      { groupId: 1, start: 0, end: 3, text: 'the' },
      { groupId: 2, start: 4, end: 7, text: 'cat' },
      { groupId: 3, start: 8, end: 14, text: 'chased' },
      { groupId: 4, start: 15, end: 18, text: 'the' },
      { groupId: 5, start: 19, end: 24, text: 'mouse' },
    ]);
    for (const span of result?.spans ?? []) {
      expect(rowText.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('verifies CJK space-less text by meaning without splitting by spaces', () => {
    const zhText = '我昨天去了东京。';
    const zhResult = verifyRowAlignment(
      zhText,
      [
        { groupId: 1, text: '我' },
        { groupId: 2, text: '昨天' },
        { groupId: 3, text: '去了' },
        { groupId: 4, text: '东京' },
      ],
      'zh',
    );

    expect(zhResult?.spans).toEqual([
      { groupId: 1, start: 0, end: 1, text: '我' },
      { groupId: 2, start: 1, end: 3, text: '昨天' },
      { groupId: 3, start: 3, end: 5, text: '去了' },
      { groupId: 4, start: 5, end: 7, text: '东京' },
    ]);

    // SOV Japanese reordering compared to English SVO group order
    const jaText = '私は昨日東京に行きました。';
    const jaResult = verifyRowAlignment(
      jaText,
      [
        { groupId: 1, text: '私は' },
        { groupId: 2, text: '行きました' },
        { groupId: 3, text: '東京に' },
        { groupId: 4, text: '昨日' },
      ],
      'ja',
    );

    expect(jaResult?.spans).toEqual([
      { groupId: 1, start: 0, end: 2, text: '私は' },
      { groupId: 4, start: 2, end: 4, text: '昨日' },
      { groupId: 3, start: 4, end: 7, text: '東京に' },
      { groupId: 2, start: 7, end: 12, text: '行きました' },
    ]);
  });

  it('supports tolerant whitespace matching and faithful slicing', () => {
    const rowText = 'Hello,\n  world   today!';
    const result = verifyRowAlignment(rowText, [
      { groupId: 1, text: ' Hello, world ' },
      { groupId: 2, text: 'today!' },
    ]);

    expect(result?.spans).toEqual([
      { groupId: 1, start: 0, end: 14, text: 'Hello,\n  world' },
      { groupId: 2, start: 17, end: 23, text: 'today!' },
    ]);
    for (const span of result?.spans ?? []) {
      expect(rowText.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('keeps valid non-overlapping phrases on partial matches, case differences, and CJK spacing', () => {
    // Overlapping phrases keep the longer/valid phrase instead of dropping the whole row
    const overlapResult = verifyRowAlignment('apple pie', [
      { groupId: 1, text: 'apple pie' },
      { groupId: 2, text: 'pie' },
    ]);
    expect(overlapResult?.spans).toEqual([{ groupId: 1, start: 0, end: 9, text: 'apple pie' }]);

    // Missing one phrase still keeps the matched phrase
    const partialResult = verifyRowAlignment('我喜欢编程', [
      { groupId: 1, text: '我喜欢' },
      { groupId: 2, text: '不存在' },
    ]);
    expect(partialResult?.spans).toEqual([{ groupId: 1, start: 0, end: 3, text: '我喜欢' }]);

    // Case-insensitive and CJK extra-space matching
    const ciResult = verifyRowAlignment('This domain is great.', [
      { groupId: 1, text: 'this domain' },
      { groupId: 2, text: 'is great' },
    ]);
    expect(ciResult?.spans).toEqual([
      { groupId: 1, start: 0, end: 11, text: 'This domain' },
      { groupId: 2, start: 12, end: 20, text: 'is great' },
    ]);

    const cjkSpaceResult = verifyRowAlignment('このドメインは文書例に使用します。', [
      { groupId: 1, text: 'この ドメイン' },
      { groupId: 2, text: '文書例に' },
    ]);
    expect(cjkSpaceResult?.spans).toEqual([
      { groupId: 1, start: 0, end: 6, text: 'このドメイン' },
      { groupId: 2, start: 7, end: 11, text: '文書例に' },
    ]);

    expect(verifyRowAlignment('hello', [{ groupId: 1, text: 'unmatched' }])).toBeNull();
    expect(verifyRowAlignment('', [{ groupId: 1, text: 'hello' }])).toBeNull();
    expect(verifyRowAlignment('hello', [])).toBeNull();
  });

  it('retains partial verified spans per row in buildVerifiedAlignment without dropping entire languages', () => {
    const groups = parseAndValidateAlignmentPayload({
      groups: [
        {
          groupId: 1,
          phrases: {
            source: 'Good morning',
            zh: '早上好',
            ja: 'おはようございます',
            ko: '존재하지않는구문',
          },
        },
        {
          groupId: 2,
          phrases: {
            source: 'everyone',
            zh: '大家',
            // missing 'ja' phrase on purpose
            ko: '여러분',
          },
        },
      ],
    });

    const result = buildVerifiedAlignment(groups, {
      source: 'Good morning, everyone!',
      zh: '早上好，大家！',
      ja: 'おはようございます、皆さん！',
      ko: '좋은 아침이에요, 여러분!',
    });

    expect(result.groups).toEqual(groups);
    expect(result.rows.source?.spans).toHaveLength(2);
    expect(result.rows.zh?.spans).toHaveLength(2);
    expect(result.rows.ja?.spans).toEqual([
      { groupId: 1, start: 0, end: 9, text: 'おはようございます' },
    ]);
    expect(result.rows.ko?.spans).toEqual([
      { groupId: 2, start: 10, end: 13, text: '여러분' },
    ]);
  });

  it('recovers from 1-char LLM copying typos via bounded fuzzy matching and prunes single-row orphan groups', () => {
    const koText = '제 옆에서 떨어질 줄을 모르는 원영의 덕이 컸다.';
    const zhText = '幸亏有源英的存在让我离不开她。';

    const groups = parseAndValidateAlignmentPayload({
      groups: [
        {
          groupId: 1,
          phrases: {
            // 1-char Hangul typo: 컷다 instead of 컸다
            source: '모르는 원영의 덕이 컷다',
            zh: '幸亏有源英的存在',
          },
        },
        {
          groupId: 2,
          phrases: {
            // Hallucinated source that cannot match, leaving zh as a single-row orphan
            source: '완전히다른문장입니다',
            zh: '让我离不开她',
          },
        },
      ],
    });

    const result = buildVerifiedAlignment(groups, {
      source: koText,
      zh: zhText,
    });

    // Group 1 matched in both rows (with exact verbatim slice from koText!)
    expect(result.rows.source?.spans).toEqual([
      { groupId: 1, start: 13, end: 26, text: '모르는 원영의 덕이 컸다' },
    ]);
    // Group 2 was pruned from zh because it only matched in 1 row
    expect(result.rows.zh?.spans).toEqual([
      { groupId: 1, start: 0, end: 8, text: '幸亏有源英的存在' },
    ]);
    expect(result.groups.map((g) => g.groupId)).toEqual([1]);
  });

  it('builds and verifies on-demand single-phrase match payloads across rows', () => {
    const schema = buildMatchPhraseJsonSchema(['zh', 'ja']);
    const matchesSchema = (schema.properties as Record<string, unknown>).matches as Record<
      string,
      unknown
    >;
    expect(matchesSchema.required).toEqual(['zh', 'ja']);

    const messages = buildMatchPhraseMessages({
      selectedRowKey: 'source',
      selectedLanguage: 'ko',
      selectedText: '관심이 없기도 했지만',
      selectedStart: 19,
      selectedEnd: 30,
      rows: [
        { rowKey: 'source', language: 'ko', text: '원래도 축제니 주점이니 하는 것에 관심이 없기도 했지만' },
        { rowKey: 'zh', language: 'zh', text: '原本对派对酒吧之类的东西就没什么兴趣' },
        { rowKey: 'ja', language: 'ja', text: 'イベントやバーに興味がなかったとしても' },
      ],
    });
    expect(messages[1]?.content).toContain('관심이 없기도 했지만');

    const rawMatches = parseAndValidateMatchPhrasePayload(
      JSON.stringify({
        matches: { zh: '没什么兴趣', ja: '興味がなかったとしても' },
      }),
    );
    const verified = buildVerifiedPhraseMatch(
      { rowKey: 'source', start: 19, end: 30, text: '관심이 없기도 했지만' },
      rawMatches,
      {
        source: '원래도 축제니 주점이니 하는 것에 관심이 없기도 했지만',
        zh: '原本对派对酒吧之类的东西就没什么兴趣',
        ja: 'イベントやバーに興味がなかったとしても',
      },
    );
    expect(verified?.rows.source?.spans[0]?.text).toBe('관심이 없기도 했지만');
    expect(verified?.rows.zh?.spans[0]?.text).toBe('没什么兴趣');
    expect(verified?.rows.ja?.spans[0]?.text).toBe('興味がなかったとしても');
  });

  it('marks selected span in context and disambiguates repeated occurrences by relative position', () => {
    const sourceText = 'The cat watched the other cat.';
    const secondCatStart = sourceText.lastIndexOf('cat');
    const messages = buildMatchPhraseMessages({
      selectedRowKey: 'source',
      selectedLanguage: 'en',
      selectedText: 'cat',
      selectedStart: secondCatStart,
      selectedEnd: secondCatStart + 3,
      rows: [
        { rowKey: 'source', language: 'en', text: sourceText },
        { rowKey: 'zh', language: 'zh', text: '那只猫看着另一只猫。' },
      ],
    });
    expect(messages[1]?.content).toContain('The cat watched the other «cat».');

    const verified = buildVerifiedPhraseMatch(
      { rowKey: 'source', start: secondCatStart, end: secondCatStart + 3, text: 'cat' },
      { zh: '猫' },
      {
        source: sourceText,
        zh: '那只猫看着另一只猫。',
      },
    );
    // Should pick the second "猫" (index 8) rather than the first "猫" (index 2).
    expect(verified?.rows.zh?.spans[0]).toEqual({
      groupId: 1,
      start: 8,
      end: 9,
      text: '猫',
    });
  });
});
