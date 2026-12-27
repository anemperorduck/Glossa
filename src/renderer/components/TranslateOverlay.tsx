import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  MessageSquarePlus,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  Sparkles,
  X
} from 'lucide-react';
import { useAppStore } from '../stores/useAppStore';

interface TranslateOverlayProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onFollowUpInAi: () => void;
}

const TARGET_LANG_OPTIONS = ['简体中文', '繁體中文', 'English', '日本語'];

export const TranslateOverlay: React.FC<TranslateOverlayProps> = ({
  containerRef,
  onFollowUpInAi
}) => {
  const overlay = useAppStore((s) => s.translateOverlay);
  const switchTranslateMode = useAppStore((s) => s.switchTranslateMode);
  const switchTranslateTargetLang = useAppStore((s) => s.switchTranslateTargetLang);
  const retranslateCurrent = useAppStore((s) => s.retranslateCurrent);
  const triggerAnalyzeSentence = useAppStore((s) => s.triggerAnalyzeSentence);
  const togglePinOverlay = useAppStore((s) => s.togglePinOverlay);
  const setOverlayDragOffset = useAppStore((s) => s.setOverlayDragOffset);
  const closeTranslateOverlay = useAppStore((s) => s.closeTranslateOverlay);
  const addQuoteFromSnapshot = useAppStore((s) => s.addQuoteFromSnapshot);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const showToast = useAppStore((s) => s.showToast);

  const [showSource, setShowSource] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    setShowSource(false);
  }, [overlay?.snapshot.selectedText]);

  // Dragging when pinned
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const ds = dragStateRef.current;
      if (!ds?.dragging) return;
      setOverlayDragOffset({
        x: ds.origX + (e.clientX - ds.startX),
        y: ds.origY + (e.clientY - ds.startY)
      });
    };
    const onUp = (): void => {
      if (dragStateRef.current) {
        dragStateRef.current.dragging = false;
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [setOverlayDragOffset]);

  if (!overlay || !overlay.open) return null;

  const containerRect = containerRef.current?.getBoundingClientRect();
  const containerW = containerRect?.width ?? 760;
  const containerH = containerRect?.height ?? 600;
  const cardW = Math.min(420, Math.max(300, containerW - 24));
  const estCardH = overlay.analyzeOpen ? 360 : 220;

  const { anchorRect } = overlay.snapshot;
  const preferredLeft = anchorRect.x + anchorRect.width / 2 - cardW / 2;
  const clampedLeft = Math.max(12, Math.min(containerW - cardW - 12, preferredLeft));

  const belowTop = anchorRect.y + anchorRect.height + 10;
  const aboveTop = Math.max(12, anchorRect.y - estCardH - 10);
  const baseTop = belowTop + estCardH > containerH - 12 ? aboveTop : belowTop;

  const finalLeft = Math.max(8, Math.min(containerW - cardW - 8, clampedLeft + overlay.dragOffset.x));
  const finalTop = Math.max(8, Math.min(containerH - 120, baseTop + overlay.dragOffset.y));

  const startDrag = (e: React.MouseEvent): void => {
    if (!overlay.pinned) return;
    e.preventDefault();
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: overlay.dragOffset.x,
      origY: overlay.dragOffset.y
    };
  };

  return (
    <div
      ref={cardRef}
      style={{ left: finalLeft, top: finalTop, width: cardW }}
      onMouseDown={(e) => e.stopPropagation()}
      className="absolute z-40 flex max-h-[75%] flex-col border border-[#CDD1DA] bg-white shadow-lg"
    >
      {/* Header bar */}
      <div
        onMouseDown={startDrag}
        className={`flex items-center justify-between border-b border-[#E4E6EB] bg-[#F7F7F8] px-3 py-2 ${
          overlay.pinned ? 'cursor-move select-none' : ''
        }`}
      >
        <div className="flex items-center gap-1">
          {overlay.snapshot.imageDataUrl ? (
            <span className="bg-[#002FA7] px-2 py-0.5 text-[11px] font-medium text-white">
              视觉识图翻译
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void switchTranslateMode('word')}
                className={`px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  overlay.mode === 'word'
                    ? 'bg-[#002FA7] text-white'
                    : 'text-[#4B5563] hover:bg-[#E4E6EB]'
                }`}
              >
                查词 / 短语
              </button>
              <button
                type="button"
                onClick={() => void switchTranslateMode('sentence')}
                className={`px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  overlay.mode === 'sentence'
                    ? 'bg-[#002FA7] text-white'
                    : 'text-[#4B5563] hover:bg-[#E4E6EB]'
                }`}
              >
                整句翻译
              </button>
            </>
          )}
          {overlay.cached ? (
            <span className="ml-1 text-[10px] text-[#767F8E]">缓存</span>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          <select
            aria-label="目标语言"
            value={overlay.targetLang}
            onChange={(e) => void switchTranslateTargetLang(e.target.value)}
            className="border border-[#CDD1DA] bg-white px-1.5 py-0.5 text-[11px] text-[#111318] outline-none"
          >
            {TARGET_LANG_OPTIONS.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>

          <button
            type="button"
            title={overlay.pinned ? '取消固定' : '固定浮层（可拖拽）'}
            onClick={togglePinOverlay}
            className={`p-1 ${
              overlay.pinned ? 'text-[#002FA7]' : 'text-[#767F8E] hover:text-[#111318]'
            }`}
          >
            {overlay.pinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            title="关闭"
            onClick={() => closeTranslateOverlay(true)}
            className="p-1 text-[#767F8E] hover:text-[#111318]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsible original source or cropped PDF image preview */}
      {overlay.snapshot.imageDataUrl ? (
        <div className="border-b border-[#E4E6EB] bg-[#F7F7F8] px-3 py-2">
          <img
            src={overlay.snapshot.imageDataUrl}
            alt="PDF 框选截图"
            className="max-h-28 w-auto max-w-full border border-[#E4E6EB] bg-white object-contain"
          />
        </div>
      ) : (
        <div className="border-b border-[#E4E6EB] px-3 py-1.5">
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="flex w-full items-center justify-between text-left text-[11px] text-[#767F8E] hover:text-[#111318]"
          >
            <span className="truncate pr-2">
              原文：{overlay.snapshot.selectedText}
            </span>
            {showSource ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            )}
          </button>
          {showSource ? (
            <div className="mt-1.5 max-h-24 overflow-y-auto border-l-2 border-[#CDD1DA] pl-2 text-xs leading-relaxed text-[#4B5563]">
              {overlay.snapshot.selectedText}
            </div>
          ) : null}
        </div>
      )}

      {/* Main translation body (rendered strictly as safe text, never raw HTML) */}
      <div className="flex-1 overflow-y-auto px-3 py-3 text-[13px] leading-relaxed text-[#111318]">
        {overlay.error === 'MODEL_UNBOUND:translate' ? (
          <div className="py-2 text-xs text-[#4B5563]">
            <p>尚未绑定翻译模型（翻译角色与对话角色独立配置，不会静默回退）。</p>
            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="mt-2 inline-flex items-center gap-1 border border-[#002FA7] bg-[#002FA7] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#00227A]"
            >
              <Settings className="h-3.5 w-3.5" />
              去配置翻译模型
            </button>
          </div>
        ) : overlay.error === 'MODEL_NO_VISION:translate' ? (
          <div className="py-2 text-xs text-[#4B5563]">
            <p>当前翻译模型未开启「支持视觉输入（Vision）」，无法直接识别截图。请在设置中勾选该模型的视觉能力，或绑定视觉模型（如本地 qwen3.5:2b / qwen3-vl:2b 或云端多模态模型）。</p>
            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="mt-2 inline-flex items-center gap-1 border border-[#002FA7] bg-[#002FA7] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#00227A]"
            >
              <Settings className="h-3.5 w-3.5" />
              去配置视觉模型
            </button>
          </div>
        ) : overlay.error ? (
          <div className="text-xs text-[#DC2626]">{overlay.error}</div>
        ) : (
          <div className="whitespace-pre-wrap">
            {overlay.translatedText}
            {overlay.loading ? (
              <span className="ml-1 inline-flex items-center text-[#767F8E]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              </span>
            ) : null}
          </div>
        )}

        {/* On-demand sentence syntax analysis section ("精析此句", routed to Chat role) */}
        {overlay.analyzeOpen ? (
          <div className="mt-3 border-t border-[#E4E6EB] pt-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#002FA7]">
                <Sparkles className="h-3 w-3" />
                语法精析（对话模型）
                {overlay.analyzeCached ? (
                  <span className="font-normal text-[#767F8E]">· 缓存</span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => void triggerAnalyzeSentence(true)}
                className="text-[11px] text-[#767F8E] hover:text-[#002FA7]"
              >
                重新精析
              </button>
            </div>

            {overlay.analyzeError === 'MODEL_UNBOUND:chat' ? (
              <div className="text-xs text-[#4B5563]">
                <p>尚未绑定对话模型，无法进行句子语法精析。</p>
                <button
                  type="button"
                  onClick={() => setSettingsModalOpen(true)}
                  className="mt-1.5 inline-flex items-center gap-1 border border-[#002FA7] px-2 py-0.5 text-[11px] font-medium text-[#002FA7] hover:bg-[#EEF2FF]"
                >
                  去配置对话模型
                </button>
              </div>
            ) : overlay.analyzeError ? (
              <div className="text-xs text-[#DC2626]">{overlay.analyzeError}</div>
            ) : (
              <div className="whitespace-pre-wrap text-xs leading-relaxed text-[#1F2937]">
                {overlay.analyzeText}
                {overlay.analyzeLoading ? (
                  <Loader2 className="ml-1 inline h-3 w-3 animate-spin text-[#002FA7]" />
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Footer actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E6EB] bg-[#F7F7F8] px-3 py-2">
        <div className="flex items-center gap-1.5">
          {overlay.mode === 'sentence' && !overlay.snapshot.imageDataUrl ? (
            <button
              type="button"
              onClick={() => void triggerAnalyzeSentence(false)}
              className="inline-flex items-center gap-1 border border-[#002FA7] bg-white px-2 py-1 text-[11px] font-medium text-[#002FA7] hover:bg-[#EEF2FF]"
            >
              <Sparkles className="h-3 w-3" />
              精析此句
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              addQuoteFromSnapshot(overlay.snapshot);
              closeTranslateOverlay(false);
              onFollowUpInAi();
            }}
            className="inline-flex items-center gap-1 border border-[#CDD1DA] bg-white px-2 py-1 text-[11px] text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
          >
            <MessageSquarePlus className="h-3 w-3" />
            转入 AI 追问
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            title="复制译文"
            disabled={!overlay.translatedText}
            onClick={() => {
              void navigator.clipboard?.writeText(overlay.translatedText).then(() => {
                showToast('已复制译文');
              });
            }}
            className="p-1 text-[#4B5563] hover:text-[#002FA7] disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="重新翻译（绕过缓存）"
            onClick={() => void retranslateCurrent()}
            className="p-1 text-[#4B5563] hover:text-[#002FA7]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
