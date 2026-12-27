import React, { useEffect, useState } from 'react';
import { Languages, MessageSquareQuote, X } from 'lucide-react';
import type { AnchorRect, LocationHint, SelectionSnapshot } from '../../shared/types';
import { cropPdfRegionToDataUrl } from '../adapters/pdfSnipCropper';

interface PdfSnipOverlayProps {
  active: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
  currentLocation: LocationHint | null;
  onQuote: (snapshot: SelectionSnapshot) => void;
  onTranslate: (snapshot: SelectionSnapshot) => void;
  onCancel: () => void;
}

export const PdfSnipOverlay: React.FC<PdfSnipOverlayProps> = ({
  active,
  containerRef,
  currentLocation,
  onQuote,
  onTranslate,
  onCancel
}) => {
  const [dragging, setDragging] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<AnchorRect | null>(null);
  const [captured, setCaptured] = useState<SelectionSnapshot | null>(null);
  const [emptyHint, setEmptyHint] = useState(false);

  useEffect(() => {
    if (!active) {
      setDragging(false);
      setStartPt(null);
      setRect(null);
      setCaptured(null);
      setEmptyHint(false);
    }
  }, [active]);

  // Immediate keyboard shortcuts after snipping: Q to quote, T to translate, Esc to cancel
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (captured && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.code === 'KeyQ') {
          e.preventDefault();
          e.stopPropagation();
          onQuote(captured);
          onCancel();
        } else if (e.code === 'KeyT') {
          e.preventDefault();
          e.stopPropagation();
          onTranslate(captured);
          onCancel();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, captured, onQuote, onTranslate, onCancel]);

  if (!active) return null;

  const getRelativePoint = (e: React.MouseEvent): { x: number; y: number } => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(bounds.width, e.clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, e.clientY - bounds.top))
    };
  };

  const handleMouseDown = (e: React.MouseEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = getRelativePoint(e);
    setStartPt(pt);
    setRect({ x: pt.x, y: pt.y, width: 0, height: 0 });
    setDragging(true);
    setCaptured(null);
    setEmptyHint(false);
  };

  const handleMouseMove = (e: React.MouseEvent): void => {
    if (!dragging || !startPt) return;
    e.preventDefault();
    const pt = getRelativePoint(e);
    const x = Math.min(startPt.x, pt.x);
    const y = Math.min(startPt.y, pt.y);
    const width = Math.abs(pt.x - startPt.x);
    const height = Math.abs(pt.y - startPt.y);
    setRect({ x, y, width, height });
  };

  const handleMouseUp = (e: React.MouseEvent): void => {
    if (!dragging || !startPt) return;
    e.preventDefault();
    setDragging(false);

    const pt = getRelativePoint(e);
    const finalRect: AnchorRect = {
      x: Math.min(startPt.x, pt.x),
      y: Math.min(startPt.y, pt.y),
      width: Math.abs(pt.x - startPt.x),
      height: Math.abs(pt.y - startPt.y)
    };

    if (finalRect.width < 12 || finalRect.height < 12) {
      setRect(null);
      return;
    }

    const container = containerRef.current;
    if (!container) return;

    const cropped = cropPdfRegionToDataUrl(container, finalRect);
    if (!cropped) {
      setEmptyHint(true);
      return;
    }

    setRect(finalRect);
    setCaptured({
      selectedText: `[PDF 框选截图 · 第 ${cropped.pageNumber} 页]`,
      imageDataUrl: cropped.dataUrl,
      surroundingBefore: '',
      surroundingAfter: '',
      chapterTitle: `第 ${cropped.pageNumber} 页（截图）`,
      locationHint: {
        format: 'pdf',
        pageNumber: cropped.pageNumber,
        progress: currentLocation?.progress ?? 0
      },
      anchorRect: finalRect
    });
  };

  const containerH = containerRef.current?.clientHeight ?? 600;
  const containerW = containerRef.current?.clientWidth ?? 800;

  return (
    <div
      data-testid="pdf-snip-overlay"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      className="absolute inset-0 z-30 cursor-crosshair select-none bg-black/15"
    >
      {/* Top compact guidance bar */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-3 border border-[#111318] bg-[#111318] px-3 py-1.5 text-xs text-white shadow-md"
      >
        <span>拖拽框选 PDF 区域进行识图翻译或向 AI 提问</span>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1 border-l border-white/25 pl-2.5 text-[11px] text-white/80 hover:text-white"
        >
          <X className="h-3 w-3" />
          退出 (Esc)
        </button>
      </div>

      {emptyHint ? (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute left-1/2 top-14 z-40 -translate-x-1/2 border border-[#F59E0B] bg-[#FFFBEB] px-3 py-1 text-xs text-[#92400E]"
        >
          所选区域未覆盖已渲染的 PDF 页面，请重新框选正文区域
        </div>
      ) : null}

      {/* Drawn selection rectangle */}
      {rect && rect.width > 2 && rect.height > 2 ? (
        <div
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height
          }}
          className="pointer-events-none absolute border-2 border-[#002FA7] bg-[#002FA7]/10"
        >
          <div className="absolute -top-5 left-0 bg-[#002FA7] px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
            {Math.round(rect.width)} × {Math.round(rect.height)}
          </div>
        </div>
      ) : null}

      {/* Action bar shown immediately after mouseup on a valid snip */}
      {captured && rect ? (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(12, Math.min(containerW - 290, rect.x)),
            top:
              rect.y + rect.height + 52 < containerH
                ? rect.y + rect.height + 8
                : Math.max(48, rect.y - 44)
          }}
          className="absolute z-40 flex items-center gap-1 border border-[#CDD1DA] bg-white p-1 shadow-lg"
        >
          <button
            type="button"
            onClick={() => {
              onTranslate(captured);
              onCancel();
            }}
            className="inline-flex items-center gap-1.5 bg-[#002FA7] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#00227A]"
          >
            <Languages className="h-3.5 w-3.5" />
            翻译截图 (T)
          </button>

          <button
            type="button"
            onClick={() => {
              onQuote(captured);
              onCancel();
            }}
            className="inline-flex items-center gap-1.5 border border-[#002FA7] bg-white px-2.5 py-1 text-xs font-medium text-[#002FA7] hover:bg-[#EEF2FF]"
          >
            <MessageSquareQuote className="h-3.5 w-3.5" />
            引用到 AI (Q)
          </button>

          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-[#767F8E] hover:text-[#111318]"
            title="取消 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
};
