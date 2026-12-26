import React from 'react';
import type { LocationHint, TocItem } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';

interface TocPanelProps {
  onNavigate: (loc: LocationHint) => void;
}

const TocTree: React.FC<{
  items: TocItem[];
  depth: number;
  currentChapterTitle: string;
  onNavigate: (loc: LocationHint) => void;
}> = ({ items, depth, currentChapterTitle, onNavigate }) => {
  return (
    <ul>
      {items.map((item) => {
        const isCurrent =
          currentChapterTitle &&
          (currentChapterTitle === item.title || currentChapterTitle.startsWith(item.title));
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onNavigate(item.location)}
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              className={`block w-full truncate border-b border-[#E4E6EB]/60 py-2 pr-3 text-left text-xs transition-colors ${
                isCurrent
                  ? 'bg-[#EEF2FF] font-medium text-[#002FA7]'
                  : 'text-[#111318] hover:bg-[#EFEFEF]/70'
              }`}
              title={item.title}
            >
              {item.title}
            </button>
            {item.children && item.children.length > 0 ? (
              <TocTree
                items={item.children}
                depth={depth + 1}
                currentChapterTitle={currentChapterTitle}
                onNavigate={onNavigate}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
};

export const TocPanel: React.FC<TocPanelProps> = ({ onNavigate }) => {
  const toc = useAppStore((s) => s.activeBookToc);
  const currentChapterTitle = useAppStore((s) => s.currentChapterTitle);

  if (toc.length === 0) {
    return (
      <div className="px-4 py-12 text-center text-xs text-[#767F8E]">
        当前书籍暂无目录信息
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <TocTree
        items={toc}
        depth={0}
        currentChapterTitle={currentChapterTitle}
        onNavigate={onNavigate}
      />
    </div>
  );
};
