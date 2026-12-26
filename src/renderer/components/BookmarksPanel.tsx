import React from 'react';
import { BookmarkPlus, Trash2 } from 'lucide-react';
import type { LocationHint } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';

interface BookmarksPanelProps {
  onNavigate: (loc: LocationHint) => void;
  onAddCurrentBookmark: () => void;
}

export const BookmarksPanel: React.FC<BookmarksPanelProps> = ({
  onNavigate,
  onAddCurrentBookmark
}) => {
  const bookmarks = useAppStore((s) => s.bookmarks);
  const deleteBookmark = useAppStore((s) => s.deleteBookmark);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[#E4E6EB] px-3 py-2.5">
        <span className="text-xs font-medium text-[#4B5563] tabular-nums">
          书签（{bookmarks.length}）
        </span>
        <button
          type="button"
          onClick={onAddCurrentBookmark}
          className="inline-flex items-center gap-1 border border-[#CDD1DA] bg-white px-2 py-1 text-xs text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          添加书签
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {bookmarks.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-[#767F8E]">
            暂无书签，点击上方按钮记录当前阅读位置
          </div>
        ) : (
          <ul className="divide-y divide-[#E4E6EB]">
            {bookmarks.map((bm) => (
              <li key={bm.id} className="group flex items-start gap-2 px-3 py-2.5 hover:bg-[#EFEFEF]/60">
                <button
                  type="button"
                  onClick={() => onNavigate(bm.location)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-xs font-medium text-[#111318]">{bm.title}</div>
                  {bm.excerpt ? (
                    <div className="mt-0.5 line-clamp-2 text-[11px] text-[#767F8E]">
                      {bm.excerpt}
                    </div>
                  ) : null}
                  <div className="mt-1 text-[10px] text-[#9CA3AF] tabular-nums">
                    {Math.round((bm.location.progress || 0) * 100)}%
                  </div>
                </button>
                <button
                  type="button"
                  aria-label="删除书签"
                  onClick={() => void deleteBookmark(bm.id)}
                  className="p-1 text-[#9CA3AF] opacity-0 hover:text-[#DC2626] group-hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
