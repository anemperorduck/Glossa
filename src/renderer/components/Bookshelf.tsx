import React, { useState } from 'react';
import { BookOpen, Plus, Trash2 } from 'lucide-react';
import type { BookRecord, LocationHint } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';

function getProgressPercent(book: BookRecord): number {
  if (!book.lastLocationJson) return 0;
  try {
    const loc = JSON.parse(book.lastLocationJson) as LocationHint;
    return Math.round(Math.max(0, Math.min(1, loc.progress || 0)) * 100);
  } catch {
    return 0;
  }
}

export const Bookshelf: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const activeBookId = useAppStore((s) => s.activeBookId);
  const openBook = useAppStore((s) => s.openBook);
  const importBooksFromDialog = useAppStore((s) => s.importBooksFromDialog);
  const deleteBook = useAppStore((s) => s.deleteBook);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[#E4E6EB] px-3 py-2.5">
        <span className="text-xs font-medium text-[#4B5563] tabular-nums">
          书架（{books.length}）
        </span>
        <button
          type="button"
          onClick={() => void importBooksFromDialog()}
          className="inline-flex items-center gap-1 border border-[#002FA7] bg-[#002FA7] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#00227A]"
        >
          <Plus className="h-3.5 w-3.5" />
          导入书籍
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {books.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <BookOpen className="mb-3 h-7 w-7 text-[#9CA3AF]" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[#111318]">书架为空</p>
            <p className="mt-1 text-xs text-[#767F8E]">
              支持 EPUB、MOBI、AZW3、PDF、TXT
            </p>
            <button
              type="button"
              onClick={() => void importBooksFromDialog()}
              className="mt-4 border border-[#CDD1DA] bg-white px-3 py-1.5 text-xs font-medium text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
            >
              选择本地文件导入
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-[#E4E6EB]">
            {books.map((book) => {
              const active = book.id === activeBookId;
              const pct = getProgressPercent(book);
              const isConfirming = confirmDeleteId === book.id;

              return (
                <li
                  key={book.id}
                  className={`group relative transition-colors ${
                    active ? 'bg-[#EEF2FF]' : 'bg-transparent hover:bg-[#EFEFEF]/60'
                  }`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => void openBook(book.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void openBook(book.id);
                      }
                    }}
                    className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5"
                  >
                    <div className="flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden border border-[#E4E6EB] bg-white text-[10px] font-semibold uppercase text-[#767F8E]">
                      {book.coverPath ? (
                        <img
                          src={`app-book://cover/${book.id}`}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        book.format
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate text-[13px] font-medium ${
                          active ? 'text-[#002FA7]' : 'text-[#111318]'
                        }`}
                        title={book.title}
                      >
                        {book.title}
                      </div>
                      {book.author ? (
                        <div className="mt-0.5 truncate text-[11px] text-[#767F8E]">
                          {book.author}
                        </div>
                      ) : null}
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-[#767F8E] tabular-nums">
                        <span className="border border-[#E4E6EB] bg-white px-1 py-0.5 text-[10px] uppercase leading-none">
                          {book.format}
                        </span>
                        <span>{pct}%</span>
                      </div>
                    </div>

                    {!isConfirming ? (
                      <button
                        type="button"
                        aria-label="删除书籍"
                        title="删除书籍"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(book.id);
                        }}
                        className="p-1 text-[#9CA3AF] opacity-0 transition-opacity hover:text-[#DC2626] group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>

                  {isConfirming ? (
                    <div className="border-t border-[#E4E6EB] bg-[#FEF2F2] px-3 py-2 text-xs">
                      <p className="text-[#991B1B]">
                        确认删除《{book.title}》？将同时清除档案、书签、全部话题与本地副本。
                      </p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(null);
                            void deleteBook(book.id);
                          }}
                          className="bg-[#DC2626] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#B91C1C]"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(null);
                          }}
                          className="border border-[#CDD1DA] bg-white px-2 py-1 text-[11px] text-[#4B5563] hover:bg-[#F7F7F8]"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
