import { cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlignedText } from '@/entrypoints/content/components/AlignedText';
import { clearFuriganaClientCache } from '@/lib/furigana';

describe('AlignedText Japanese furigana rendering', () => {
  afterEach(() => {
    cleanup();
    clearFuriganaClientCache();
    vi.unstubAllGlobals();
  });

  it('requests and renders <ruby><rt> furigana for Japanese text with kanji', async () => {
    const sendMessage = vi.fn(async () => ({
      ok: true,
      segments: [
        { text: 'やさしい' },
        { text: '日本語', reading: 'にほんご' },
        { text: 'で' },
      ],
    }));

    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
    });

    const { container } = render(
      <AlignedText
        rowKey="ja"
        language="ja"
        text="やさしい日本語で"
        alignment={null}
        activeGroupId={null}
        onHoverGroup={() => undefined}
      />,
    );

    await waitFor(() => {
      const ruby = container.querySelector('ruby.tm-ruby');
      expect(ruby).not.toBeNull();
      expect(ruby?.querySelector('rt.tm-rt')?.textContent).toBe('にほんご');
    });

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'JA_FURIGANA',
      text: 'やさしい日本語で',
    });
    expect(container.querySelector('.tm-has-furigana')).not.toBeNull();
  });

  it('does not request Japanese furigana for Chinese or English rows', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, segments: [] }));
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
    });

    render(
      <AlignedText
        rowKey="zh"
        language="zh"
        text="今天的天气很好"
        alignment={null}
        activeGroupId={null}
        onHoverGroup={() => undefined}
      />,
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('renders furigana cleanly inside highlighted phrase alignment spans', () => {
    const { container } = render(
      <AlignedText
        rowKey="ja"
        language="ja"
        text="今週の日本"
        furigana={[
          { text: '今週', reading: 'こんしゅう' },
          { text: 'の' },
          { text: '日本', reading: 'にっぽん' },
        ]}
        alignment={{
          rowKey: 'ja',
          spans: [{ groupId: 1, start: 0, end: 2, text: '今週' }],
        }}
        activeGroupId={1}
        onHoverGroup={() => undefined}
      />,
    );

    const highlighted = container.querySelector('.tm-aligned-phrase.is-highlighted');
    expect(highlighted).not.toBeNull();
    const highlightedRuby = highlighted?.querySelector('ruby.tm-ruby');
    expect(highlightedRuby).not.toBeNull();
    expect(highlightedRuby?.querySelector('rt.tm-rt')?.textContent).toBe('こんしゅう');

    const allRt = Array.from(container.querySelectorAll('rt.tm-rt')).map((el) => el.textContent);
    expect(allRt).toEqual(['こんしゅう', 'にっぽん']);
  });
});
