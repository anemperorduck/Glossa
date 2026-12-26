import React, { useEffect } from 'react';
import { Copy, Languages, MessageSquareQuote } from 'lucide-react';
import { useAppStore } from '../stores/useAppStore';

/**
 * Right-click context menu for reader selection (spec §4.2).
 * Consumes the frozen SelectionSnapshot captured at contextmenu time before menu open.
 */
export const ContextMenu: React.FC = () => {
  const menu = useAppStore((s) => s.contextMenu);
  const closeContextMenu = useAppStore((s) => s.closeContextMenu);
  const addQuoteFromSnapshot = useAppStore((s) => s.addQuoteFromSnapshot);
  const openTranslateOverlay = useAppStore((s) => s.openTranslateOverlay);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    if (!menu) return;
    const onGlobalDown = (): void => closeContextMenu();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeContextMenu();
    };
    window.addEventListener('mousedown', onGlobalDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onGlobalDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, closeContextMenu]);

  if (!menu) return null;

  // Clamp position inside window
  const left = Math.min(menu.x, window.innerWidth - 188);
  const top = Math.min(menu.y, window.innerHeight - 132);

  return (
    <div
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed z-50 w-44 border border-[#CDD1DA] bg-white py-1 shadow-md"
      role="menu"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          addQuoteFromSnapshot(menu.snapshot);
          closeContextMenu();
        }}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-[#111318] hover:bg-[#EEF2FF] hover:text-[#002FA7]"
      >
        <span className="inline-flex items-center gap-2">
          <MessageSquareQuote className="h-3.5 w-3.5" />
          引用到 AI
        </span>
        <kbd className="text-[10px] text-[#767F8E]">Q</kbd>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void openTranslateOverlay(menu.snapshot);
          closeContextMenu();
        }}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-[#111318] hover:bg-[#EEF2FF] hover:text-[#002FA7]"
      >
        <span className="inline-flex items-center gap-2">
          <Languages className="h-3.5 w-3.5" />
          翻译
        </span>
        <kbd className="text-[10px] text-[#767F8E]">T</kbd>
      </button>

      <div className="my-1 border-t border-[#E4E6EB]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void navigator.clipboard?.writeText(menu.snapshot.selectedText).then(() => {
            showToast('已复制选区');
          });
          closeContextMenu();
        }}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-[#111318] hover:bg-[#F7F7F8]"
      >
        <span className="inline-flex items-center gap-2">
          <Copy className="h-3.5 w-3.5" />
          复制
        </span>
        <kbd className="text-[10px] text-[#767F8E]">Ctrl+C</kbd>
      </button>
    </div>
  );
};
