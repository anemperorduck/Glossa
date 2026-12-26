import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import type { LocationHint, ReaderAdapter, SearchMatch } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';

interface SearchPanelProps {
  adapterRef: React.RefObject<ReaderAdapter | null>;
  onNavigate: (loc: LocationHint) => void;
  focusTrigger: number;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({
  adapterRef,
  onNavigate,
  focusTrigger
}) => {
  const activeBookId = useAppStore((s) => s.activeBookId);
  const books = useAppStore((s) => s.books);
  const activeBook = books.find((b) => b.id === activeBookId);

  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (focusTrigger > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusTrigger]);

  useEffect(() => {
    // Reset search state on book switch
    abortRef.current?.abort();
    setMatches([]);
    setSearching(false);
    setSearchedOnce(false);
  }, [activeBookId]);

  const cancelSearch = (): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSearching(false);
  };

  const runSearch = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault();
    const adapter = adapterRef.current;
    const trimmed = query.trim();
    if (!adapter || !trimmed) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setMatches([]);
    setSearching(true);
    setSearchedOnce(true);

    try {
      const collected: SearchMatch[] = [];
      for await (const match of adapter.search(trimmed, controller.signal)) {
        if (controller.signal.aborted) break;
        collected.push(match);
        setMatches([...collected]);
      }
    } catch {
      // ignore canceled search
    } finally {
      if (abortRef.current === controller) {
        setSearching(false);
      }
    }
  };

  const unavailableReason =
    activeBook && !activeBook.hasTextLayer
      ? '当前为扫描版 PDF，无文本层，书内搜索不可用。'
      : activeBook && activeBook.format !== 'pdf' && activeBook.isFixedLayout
        ? '当前为固定版式 EPUB，暂不支持书内搜索。'
        : null;

  return (
    <div className="flex h-full flex-col">
      <form onSubmit={(e) => void runSearch(e)} className="border-b border-[#E4E6EB] p-3">
        <div className="flex items-center gap-1.5 border border-[#CDD1DA] bg-white px-2 py-1.5 focus-within:border-[#002FA7]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#767F8E]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            disabled={Boolean(unavailableReason)}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索书内关键词（回车）"
            className="w-full bg-transparent text-xs text-[#111318] outline-none placeholder:text-[#9CA3AF]"
          />
          {searching ? (
            <button
              type="button"
              onClick={cancelSearch}
              className="text-[#767F8E] hover:text-[#111318]"
              title="取消搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="mt-2 flex items-center justify-between text-[11px] text-[#767F8E]">
          <span className="tabular-nums">
            {searching ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" />
                正在搜索…（已找到 {matches.length} 条）
              </span>
            ) : searchedOnce ? (
              `共找到 ${matches.length} 处匹配`
            ) : (
              'Ctrl + F 快速聚焦搜索'
            )}
          </span>
          <button
            type="submit"
            disabled={!query.trim() || Boolean(unavailableReason)}
            className="text-xs font-medium text-[#002FA7] disabled:text-[#9CA3AF]"
          >
            搜索
          </button>
        </div>
      </form>

      <div className="flex-1 overflow-y-auto">
        {unavailableReason ? (
          <div className="px-4 py-10 text-center text-xs text-[#767F8E]">
            {unavailableReason}
          </div>
        ) : matches.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-[#767F8E]">
            {searchedOnce && !searching ? '未找到匹配内容' : '输入关键词以检索全书'}
          </div>
        ) : (
          <ul className="divide-y divide-[#E4E6EB]">
            {matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onNavigate(m.locationHint)}
                  className="block w-full px-3 py-2.5 text-left hover:bg-[#EEF2FF]/70"
                >
                  <div className="text-[11px] font-medium text-[#002FA7]">{m.chapterTitle}</div>
                  <div className="mt-0.5 line-clamp-3 text-xs leading-relaxed text-[#4B5563]">
                    {m.excerpt}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
