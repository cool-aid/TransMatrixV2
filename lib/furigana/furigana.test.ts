import { describe, expect, it } from 'vitest';
import {
  annotateJapaneseFurigana,
  buildFuriganaFromTokens,
  katakanaToHiragana,
} from './furigana';
import { containsKanji } from './types';

describe('lib/furigana', () => {
  it('converts katakana readings to hiragana', () => {
    expect(katakanaToHiragana('ニホンゴ')).toBe('にほんご');
    expect(katakanaToHiragana('コンシュウ')).toBe('こんしゅう');
    expect(katakanaToHiragana('ニッポン')).toBe('にっぽん');
    expect(katakanaToHiragana('コーヒー')).toBe('こーひー');
  });

  it('detects kanji characters including iteration mark 々', () => {
    expect(containsKanji('日本語')).toBe(true);
    expect(containsKanji('人々')).toBe(true);
    expect(containsKanji('やさしい')).toBe(false);
    expect(containsKanji('カタカナ')).toBe(false);
    expect(containsKanji('Hello 123')).toBe(false);
  });

  it('attaches hiragana only to kanji runs and strips okurigana', () => {
    const segments = buildFuriganaFromTokens(
      [
        { surface_form: 'やさしい', reading: 'ヤサシイ' },
        { surface_form: '日本語', reading: 'ニホンゴ' },
        { surface_form: 'で', reading: 'デ' },
      ],
      'やさしい日本語で',
    );

    expect(segments).toEqual([
      { text: 'やさしい' },
      { text: '日本語', reading: 'にほんご' },
      { text: 'で' },
    ]);

    const okurigana = buildFuriganaFromTokens(
      [
        { surface_form: '食べる', reading: 'タベル' },
        { surface_form: '、', reading: '、' },
        { surface_form: 'お気に入り', reading: 'オキニイリ' },
        { surface_form: 'の', reading: 'ノ' },
        { surface_form: '申し込み', reading: 'モウシコミ' },
      ],
      '食べる、お気に入りの申し込み',
    );

    expect(okurigana).toEqual([
      { text: '食', reading: 'た' },
      { text: 'べる、お' },
      { text: '気', reading: 'き' },
      { text: 'に' },
      { text: '入', reading: 'い' },
      { text: 'りの' },
      { text: '申', reading: 'もう' },
      { text: 'し' },
      { text: '込', reading: 'こ' },
      { text: 'み' },
    ]);
  });

  it('handles unknown readings (*) without emitting broken furigana', () => {
    const segments = buildFuriganaFromTokens(
      [{ surface_form: '龍', reading: '*' }],
      '龍',
    );
    expect(segments).toEqual([{ text: '龍' }]);
  });

  it('annotates real Japanese sentences via Kuromoji', async () => {
    const text = 'やさしい日本語で今週の日本を食べる';
    const segments = await annotateJapaneseFurigana(text);

    expect(segments.map((s) => s.text).join('')).toBe(text);

    const rubySegments = segments.filter((s) => Boolean(s.reading));
    expect(rubySegments.length).toBeGreaterThanOrEqual(3);
    expect(rubySegments.some((s) => s.text === '日本語' && s.reading === 'にほんご')).toBe(true);
    expect(rubySegments.some((s) => s.text === '今週' && s.reading === 'こんしゅう')).toBe(true);
    expect(rubySegments.some((s) => s.text === '食' && s.reading === 'た')).toBe(true);
    // Pure hiragana should never get a reading
    expect(rubySegments.some((s) => s.text.includes('やさしい'))).toBe(false);
    expect(rubySegments.some((s) => s.text.includes('べる'))).toBe(false);
  });

  it('returns plain segment immediately when there is no kanji', async () => {
    const segments = await annotateJapaneseFurigana('こんにちは');
    expect(segments).toEqual([{ text: 'こんにちは' }]);
  });
});
