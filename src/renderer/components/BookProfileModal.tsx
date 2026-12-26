import React, { useEffect, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { OPENING_EXCERPT_MAX_CHARS, flattenTocOutline } from '../../shared/constants';
import type { ReaderAdapter } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';

interface BookProfileModalProps {
  adapterRef: React.RefObject<ReaderAdapter | null>;
}

export const BookProfileModal: React.FC<BookProfileModalProps> = ({ adapterRef }) => {
  const open = useAppStore((s) => s.profileModalOpen);
  const setOpen = useAppStore((s) => s.setProfileModalOpen);
  const activeBookId = useAppStore((s) => s.activeBookId);
  const books = useAppStore((s) => s.books);
  const toc = useAppStore((s) => s.activeBookToc);
  const profile = useAppStore((s) => s.activeBookProfile);
  const settings = useAppStore((s) => s.settings);
  const saveBookProfile = useAppStore((s) => s.saveBookProfile);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);

  const activeBook = books.find((b) => b.id === activeBookId);
  const chatModel = settings?.models.find((m) => m.id === settings.chatModelId);

  const [summary, setSummary] = useState('');
  const [domainContext, setDomainContext] = useState('');
  const [glossary, setGlossary] = useState('');
  const [readingGoal, setReadingGoal] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');

  const [confirmGenOpen, setConfirmGenOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genDraftNotice, setGenDraftNotice] = useState(false);

  useEffect(() => {
    if (open && profile) {
      setSummary(profile.summary);
      setDomainContext(profile.domainContext);
      setGlossary(profile.glossary);
      setReadingGoal(profile.readingGoal);
      setCustomInstructions(profile.customInstructions);
      setConfirmGenOpen(false);
      setGenError(null);
      setGenDraftNotice(false);
    }
  }, [open, profile]);

  if (!open || !activeBook) return null;

  const tocPreview = flattenTocOutline(toc);

  const handleGenerate = async (): Promise<void> => {
    if (!chatModel) {
      setGenError('尚未绑定对话模型，请先在设置中配置对话模型。');
      return;
    }

    setGenerating(true);
    setGenError(null);
    setConfirmGenOpen(false);

    try {
      const openingExcerpt =
        (await adapterRef.current?.getOpeningExcerpt(OPENING_EXCERPT_MAX_CHARS)) || '';
      const draft = await window.glossa.generateBookProfile({
        requestId: `prof_${Date.now()}`,
        bookId: activeBook.id,
        openingExcerpt
      });
      setSummary(draft.summary);
      setDomainContext(draft.domainContext);
      setGlossary(draft.glossary);
      setGenDraftNotice(true);
    } catch (err) {
      setGenError(err instanceof Error ? err.message : '生成档案失败');
    } finally {
      setGenerating(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    await saveBookProfile({
      bookId: activeBook.id,
      summary,
      domainContext,
      glossary,
      readingGoal,
      customInstructions
    });
    setOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      onMouseDown={() => setOpen(false)}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col border border-[#CDD1DA] bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[#E4E6EB] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#111318]">本书 AI 伴读档案（BookProfile）</h2>
            <p className="mt-0.5 text-xs text-[#767F8E]">
              该档案与静态书籍元数据组成稳定的 System Prompt 前缀，用于提升对话语境理解与缓存命中率
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 text-[#767F8E] hover:text-[#111318]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Static Metadata Layer (auto-injected) */}
          <div className="border border-[#E4E6EB] bg-[#F7F7F8] p-3 text-xs">
            <div className="font-medium text-[#111318]">静态元数据层（自动注入）</div>
            <div className="mt-1.5 grid grid-cols-3 gap-2 text-[#4B5563]">
              <div className="truncate">书名：{activeBook.title}</div>
              <div className="truncate">作者：{activeBook.author || '未知'}</div>
              <div className="uppercase">格式：{activeBook.format}</div>
            </div>
            <details className="mt-2">
              <summary className="cursor-pointer text-[11px] text-[#002FA7]">
                查看自动注入的目录大纲（≤ 1500 字）
              </summary>
              <pre className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap border border-[#E4E6EB] bg-white p-2 text-[11px] text-[#4B5563]">
                {tocPreview}
              </pre>
            </details>
          </div>

          {/* One-click AI Generation with explicit pre-confirmation */}
          <div className="border border-[#E4E6EB] p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs text-[#4B5563]">
                首次打开书籍不会自动发起任何付费调用；你可以手填或按需让 AI 生成初稿。
              </div>
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  if (!chatModel) {
                    setGenError('尚未绑定对话模型');
                    return;
                  }
                  setConfirmGenOpen((v) => !v);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 border border-[#002FA7] bg-white px-3 py-1.5 text-xs font-medium text-[#002FA7] hover:bg-[#EEF2FF] disabled:opacity-50"
              >
                {generating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {generating ? '正在生成…' : 'AI 一键生成本书档案'}
              </button>
            </div>

            {confirmGenOpen && chatModel ? (
              <div className="mt-3 border-t border-[#E4E6EB] pt-3 text-xs">
                <p className="text-[#111318]">
                  即将向对话模型 <span className="font-semibold">{chatModel.name}</span>（
                  <code>{chatModel.modelId}</code>）发送：
                </p>
                <p className="mt-1 text-[#4B5563]">
                  书名 + 作者 + 目录大纲 + 开头约 3,000 字符节选。生成结果将填入下方表单，由你审阅后决定是否保存。
                </p>
                <div className="mt-2.5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleGenerate()}
                    className="bg-[#002FA7] px-3 py-1 text-xs font-medium text-white hover:bg-[#00227A]"
                  >
                    确认发送并生成
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmGenOpen(false)}
                    className="border border-[#CDD1DA] px-3 py-1 text-xs text-[#4B5563] hover:bg-[#F7F7F8]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}

            {genError ? (
              <div className="mt-2 flex items-center justify-between text-xs text-[#DC2626]">
                <span>{genError}</span>
                {!chatModel ? (
                  <button
                    type="button"
                    onClick={() => setSettingsModalOpen(true)}
                    className="font-medium text-[#002FA7] underline"
                  >
                    去配置对话模型
                  </button>
                ) : null}
              </div>
            ) : null}

            {genDraftNotice ? (
              <div className="mt-2 bg-[#EEF2FF] px-2.5 py-1.5 text-xs text-[#002FA7]">
                初稿已填入下方，请审阅修改后点击“保存档案”。
              </div>
            ) : null}
          </div>

          {/* Editable Semantic Profile Fields */}
          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-medium text-[#111318]">
                背景与核心主题（summary）
              </label>
              <textarea
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="100–250 字概括本书主旨与核心问题"
                className="w-full border border-[#CDD1DA] px-2.5 py-2 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#111318]">
                学科领域与核心前提（domainContext）
              </label>
              <textarea
                rows={2}
                value={domainContext}
                onChange={(e) => setDomainContext(e.target.value)}
                placeholder="学科流派、时代背景、作者立场或论证前提"
                className="w-full border border-[#CDD1DA] px-2.5 py-2 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#111318]">
                关键术语 / 专有名词 / 人物表（glossary）
              </label>
              <textarea
                rows={4}
                value={glossary}
                onChange={(e) => setGlossary(e.target.value)}
                placeholder="每行一条，支持在 AI 回答区一键追加沉淀"
                className="w-full border border-[#CDD1DA] px-2.5 py-2 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#111318]">
                个人阅读视角与回复偏好（readingGoal）
              </label>
              <input
                type="text"
                value={readingGoal}
                onChange={(e) => setReadingGoal(e.target.value)}
                placeholder={settings?.globalReadingGoal || '留空则沿用全局阅读偏好'}
                className="w-full border border-[#CDD1DA] px-2.5 py-2 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#111318]">
                额外自定义指令（customInstructions）
              </label>
              <textarea
                rows={2}
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                placeholder="仅针对本书生效的附加约束"
                className="w-full border border-[#CDD1DA] px-2.5 py-2 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#E4E6EB] bg-[#F7F7F8] px-5 py-3">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="border border-[#CDD1DA] bg-white px-4 py-1.5 text-xs text-[#4B5563] hover:bg-[#EFEFEF]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="border border-[#002FA7] bg-[#002FA7] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#00227A]"
          >
            保存档案
          </button>
        </div>
      </div>
    </div>
  );
};
