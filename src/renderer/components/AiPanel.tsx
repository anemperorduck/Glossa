import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  Copy,
  FileText,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { formatQuotesAsMarkdown } from '../../shared/constants';
import type { ContextScope, LocationHint, ReaderAdapter } from '../../shared/types';
import { useAppStore } from '../stores/useAppStore';
import { renderSafeMarkdownHtml } from '../utils/markdown';

interface AiPanelProps {
  width: number;
  adapterRef: React.RefObject<ReaderAdapter | null>;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
  onNavigate: (loc: LocationHint) => void;
}

const SCOPE_LABELS: Record<ContextScope, string> = {
  quotes_only: '仅引用',
  selection_with_context: '选区 + 周边',
  current_chapter: '附带当前章'
};

export const AiPanel: React.FC<AiPanelProps> = ({ width, adapterRef, composerRef, onNavigate }) => {
  const activeBookId = useAppStore((s) => s.activeBookId);
  const books = useAppStore((s) => s.books);
  const threads = useAppStore((s) => s.threads);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const messages = useAppStore((s) => s.messages);
  const pendingQuotes = useAppStore((s) => s.pendingQuotes);
  const contextScope = useAppStore((s) => s.contextScope);
  const currentLocation = useAppStore((s) => s.currentLocation);
  const currentChapterTitle = useAppStore((s) => s.currentChapterTitle);
  const activeChatRequestId = useAppStore((s) => s.activeChatRequestId);
  const chatError = useAppStore((s) => s.chatError);
  const chapterNotice = useAppStore((s) => s.chapterNotice);

  const selectThread = useAppStore((s) => s.selectThread);
  const createNewThread = useAppStore((s) => s.createNewThread);
  const deleteThread = useAppStore((s) => s.deleteThread);
  const removeQuote = useAppStore((s) => s.removeQuote);
  const clearQuotes = useAppStore((s) => s.clearQuotes);
  const setContextScope = useAppStore((s) => s.setContextScope);
  const setChatError = useAppStore((s) => s.setChatError);
  const setChapterNotice = useAppStore((s) => s.setChapterNotice);
  const setActiveChatStream = useAppStore((s) => s.setActiveChatStream);
  const refreshActiveMessages = useAppStore((s) => s.refreshActiveMessages);
  const appendGlossary = useAppStore((s) => s.appendGlossary);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const showToast = useAppStore((s) => s.showToast);

  const activeBook = books.find((b) => b.id === activeBookId);

  const [question, setQuestion] = useState('');
  const [glossaryDraftMsgId, setGlossaryDraftMsgId] = useState<string | null>(null);
  const [glossaryEntry, setGlossaryEntry] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeChatRequestId]);

  const isStreaming = Boolean(activeChatRequestId);

  const handleSend = async (): Promise<void> => {
    if (!activeBookId || !activeThreadId || isStreaming) return;
    const trimmed = question.trim();
    if (!trimmed) return;

    setChatError(null);
    setChapterNotice(null);

    let chapterContextText: string | undefined;
    let chapterContextStrategy: 'full_chapter' | 'window' | undefined;
    let chapterContextTruncated = false;
    let viewportContextText: string | undefined;
    let resolvedChapterTitle = currentChapterTitle;

    const adapter = adapterRef.current;
    if (adapter) {
      if (contextScope === 'current_chapter') {
        const ch = await adapter.getCurrentChapterContext();
        chapterContextText = ch.text;
        chapterContextStrategy = ch.strategy;
        chapterContextTruncated = ch.truncated;
        if (ch.chapterTitle) resolvedChapterTitle = ch.chapterTitle;
        if (ch.truncated) {
          setChapterNotice('本章过长，已自动截取当前位置周边窗口');
        }
      } else if (contextScope === 'selection_with_context' && pendingQuotes.length === 0) {
        const vp = await adapter.getViewportContext();
        viewportContextText = vp.text;
        if (vp.chapterTitle) resolvedChapterTitle = vp.chapterTitle;
      }
    }

    const requestId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const quotesSnapshot = [...pendingQuotes];

    try {
      const res = await window.glossa.sendChat({
        requestId,
        bookId: activeBookId,
        threadId: activeThreadId,
        question: trimmed,
        scope: contextScope,
        quotes: quotesSnapshot,
        currentChapterTitle: resolvedChapterTitle,
        readingProgress: currentLocation?.progress ?? 0,
        chapterContextText,
        chapterContextStrategy,
        chapterContextTruncated,
        viewportContextText
      });

      // Clear input & pending quotes only after main process accepted the request (never lose quotes on CONTEXT_TOO_LONG)
      setQuestion('');
      clearQuotes();
      setActiveChatStream(requestId, res.assistantMessageId);
      await refreshActiveMessages();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('MODEL_UNBOUND:chat')) {
        setChatError('MODEL_UNBOUND:chat');
      } else if (msg.includes('MODEL_NO_VISION:chat')) {
        setChatError('MODEL_NO_VISION:chat');
      } else if (msg.includes('CONTEXT_BLOCKED:')) {
        const parts = msg.split(':');
        setChatError(parts.slice(2).join(':'));
      } else {
        setChatError(msg);
      }
    }
  };

  const handleRetry = async (assistantMessageId: string): Promise<void> => {
    if (isStreaming) return;
    setChatError(null);

    let chapterContextText: string | undefined;
    let chapterContextStrategy: 'full_chapter' | 'window' | undefined;
    let chapterContextTruncated = false;
    let viewportContextText: string | undefined;
    let resolvedChapterTitle = currentChapterTitle;

    const targetIdx = messages.findIndex((m) => m.id === assistantMessageId);
    const prevUser = targetIdx > 0 ? messages[targetIdx - 1] : null;
    const scope = prevUser?.scope || 'selection_with_context';

    const adapter = adapterRef.current;
    if (adapter) {
      if (scope === 'current_chapter') {
        const ch = await adapter.getCurrentChapterContext();
        chapterContextText = ch.text;
        chapterContextStrategy = ch.strategy;
        chapterContextTruncated = ch.truncated;
        if (ch.chapterTitle) resolvedChapterTitle = ch.chapterTitle;
        if (ch.truncated) {
          setChapterNotice('本章过长，已自动截取当前位置周边窗口');
        }
      } else if (scope === 'selection_with_context' && (!prevUser?.quotes || prevUser.quotes.length === 0)) {
        const vp = await adapter.getViewportContext();
        viewportContextText = vp.text;
        if (vp.chapterTitle) resolvedChapterTitle = vp.chapterTitle;
      }
    }

    const requestId = `retry_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await window.glossa.retryChat({
        requestId,
        assistantMessageId,
        currentChapterTitle: resolvedChapterTitle,
        readingProgress: currentLocation?.progress ?? 0,
        chapterContextText,
        chapterContextStrategy,
        chapterContextTruncated,
        viewportContextText
      });
      setActiveChatStream(requestId, assistantMessageId);
      await refreshActiveMessages();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChatError(msg.includes('MODEL_UNBOUND:chat') ? 'MODEL_UNBOUND:chat' : msg);
    }
  };

  const handleStop = (): void => {
    if (activeChatRequestId) {
      void window.glossa.cancelStream(activeChatRequestId);
    }
  };

  const handleMarkdownClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement;
    const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
    if (anchor) {
      e.preventDefault();
      const href = anchor.getAttribute('href');
      if (href && /^https?:\/\//i.test(href)) {
        void window.glossa.openExternalUrl(href);
      }
    }
  };

  const openQuickGlossary = (msgId: string): void => {
    const selected = window.getSelection()?.toString().trim() || '';
    setGlossaryEntry(selected);
    setGlossaryDraftMsgId(glossaryDraftMsgId === msgId ? null : msgId);
  };

  return (
    <aside
      data-testid="right-sidebar"
      style={{ width }}
      className="flex h-full shrink-0 flex-col bg-white"
    >
      {/* Top thread bar */}
      <div className="flex items-center gap-1.5 border-b border-[#E4E6EB] bg-[#F7F7F8] px-3 py-2">
        <select
          aria-label="选择对话话题"
          value={activeThreadId ?? ''}
          disabled={!activeBookId}
          onChange={(e) => void selectThread(e.target.value)}
          className="min-w-0 flex-1 truncate border border-[#CDD1DA] bg-white px-2 py-1 text-xs text-[#111318] outline-none focus:border-[#002FA7]"
        >
          {threads.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={!activeBookId}
          onClick={() => void createNewThread()}
          className="inline-flex shrink-0 items-center gap-1 border border-[#002FA7] bg-white px-2 py-1 text-xs font-medium text-[#002FA7] hover:bg-[#EEF2FF] disabled:opacity-40"
          title="开启新话题"
        >
          <Plus className="h-3.5 w-3.5" />
          新话题
        </button>

        {activeThreadId && threads.length > 1 ? (
          <button
            type="button"
            onClick={() => void deleteThread(activeThreadId)}
            className="p-1 text-[#767F8E] hover:text-[#DC2626]"
            title="删除当前话题"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {/* Honest context window reminder */}
      <div className="flex items-center justify-between border-b border-[#E4E6EB] px-3 py-1 text-[11px] text-[#767F8E]">
        <span>当前话题仅携带最近 6 轮对话</span>
        {chapterNotice ? (
          <span className="truncate pl-2 font-medium text-[#B45309]" title={chapterNotice}>
            {chapterNotice}
          </span>
        ) : null}
      </div>

      {/* Message stream */}
      <div className="flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {!activeBook ? (
          <div className="py-16 text-center text-xs text-[#767F8E]">打开一本书后开始伴读对话</div>
        ) : messages.length === 0 ? (
          <div className="py-12 text-center text-xs leading-relaxed text-[#767F8E]">
            <p className="font-medium text-[#111318]">在正文中划选文字后按 Q 引用</p>
            <p className="mt-1">可连续引用多段，再围绕本书语境提问</p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="space-y-1.5">
                  {msg.quotes.length > 0 ? (
                    <div className="space-y-1">
                      {msg.quotes.map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => onNavigate(q.locationHint)}
                          className="block w-full border-l-2 border-[#002FA7] bg-[#F7F7F8] px-2.5 py-1.5 text-left text-[11px] text-[#4B5563] hover:bg-[#EEF2FF]"
                          title="点击尝试跳回原文位置"
                        >
                          <div className="flex items-center justify-between text-[10px] text-[#767F8E]">
                            <span className="truncate">{q.chapterTitle || '引用原文'}</span>
                            <span className="tabular-nums">
                              {q.imageDataUrl ? '截图' : `${q.selectedText.length} 字`}
                            </span>
                          </div>
                          {q.imageDataUrl ? (
                            <img
                              src={q.imageDataUrl}
                              alt="PDF 截图引用"
                              className="mt-1 max-h-24 w-auto max-w-full border border-[#E4E6EB] bg-white object-contain"
                            />
                          ) : (
                            <div className="mt-0.5 line-clamp-2 text-[#111318]">{q.selectedText}</div>
                          )}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <div className="border border-[#002FA7]/25 bg-[#EEF2FF]/70 px-3 py-2 text-[13px] leading-relaxed text-[#111318]">
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                    {msg.scope ? (
                      <div className="mt-1.5 text-[10px] text-[#767F8E]">
                        范围：{SCOPE_LABELS[msg.scope]}
                        {msg.contextMeta?.chapterTruncated ? ' · 已触发 15k 窗口熔断' : ''}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            }

            const html = renderSafeMarkdownHtml(msg.content);
            return (
              <div key={msg.id} className="border border-[#E4E6EB] bg-white px-3 py-2.5">
                {msg.content ? (
                  <div
                    className="glossa-markdown"
                    onClick={handleMarkdownClick}
                    dangerouslySetInnerHTML={{ __html: html }}
                  />
                ) : msg.status === 'streaming' ? (
                  <div className="text-xs text-[#767F8E]">正在思考…</div>
                ) : null}

                {/* Status indicators */}
                {msg.status === 'stopped' ? (
                  <div className="mt-2 inline-block border border-[#E4E6EB] bg-[#F7F7F8] px-1.5 py-0.5 text-[10px] text-[#767F8E]">
                    已停止
                  </div>
                ) : null}

                {msg.status === 'error' ? (
                  <div className="mt-2 flex items-center gap-1 text-xs text-[#DC2626]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>生成失败（{msg.errorCode || 'ERROR'}）</span>
                  </div>
                ) : null}

                {/* Assistant actions + real token usage */}
                {msg.status !== 'streaming' ? (
                  <div className="mt-2.5 space-y-1.5 border-t border-[#E4E6EB] pt-2">
                    {msg.contextMeta?.usage ? (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#767F8E] tabular-nums">
                        <span>输入 {msg.contextMeta.usage.promptTokens}</span>
                        {msg.contextMeta.usage.cachedTokens ? (
                          <span className="text-[#059669]">
                            缓存命中 {msg.contextMeta.usage.cachedTokens}
                          </span>
                        ) : null}
                        {msg.contextMeta.usage.reasoningTokens ? (
                          <span className="text-[#B45309]">
                            思考 {msg.contextMeta.usage.reasoningTokens}
                          </span>
                        ) : null}
                        <span>输出 {msg.contextMeta.usage.completionTokens}</span>
                      </div>
                    ) : null}
                    <div className="flex items-center gap-2 text-[11px] text-[#767F8E]">
                    {msg.content ? (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(msg.content).then(() => {
                            showToast('已复制回答');
                          });
                        }}
                        className="inline-flex items-center gap-1 hover:text-[#111318]"
                      >
                        <Copy className="h-3 w-3" />
                        复制
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => openQuickGlossary(msg.id)}
                      className="inline-flex items-center gap-1 hover:text-[#002FA7]"
                      title="先在回答中划选术语或直接输入，追加到本书伴读档案"
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      追加术语
                    </button>

                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={() => void handleRetry(msg.id)}
                      className="inline-flex items-center gap-1 hover:text-[#002FA7] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      重试
                    </button>
                    </div>
                  </div>
                ) : null}

                {glossaryDraftMsgId === msg.id ? (
                  <div className="mt-2 flex items-center gap-1.5 border-t border-[#E4E6EB] pt-2">
                    <input
                      type="text"
                      value={glossaryEntry}
                      onChange={(e) => setGlossaryEntry(e.target.value)}
                      placeholder="术语：简明释义"
                      className="min-w-0 flex-1 border border-[#CDD1DA] px-2 py-1 text-xs outline-none focus:border-[#002FA7]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!glossaryEntry.trim()) return;
                        void appendGlossary(glossaryEntry);
                        setGlossaryDraftMsgId(null);
                        setGlossaryEntry('');
                      }}
                      className="bg-[#002FA7] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#00227A]"
                    >
                      保存
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
        <div ref={listEndRef} />
      </div>

      {/* Inline error bar */}
      {chatError ? (
        <div className="border-t border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
          {chatError === 'MODEL_UNBOUND:chat' ? (
            <div className="flex items-center justify-between gap-2">
              <span>尚未绑定对话模型</span>
              <button
                type="button"
                onClick={() => setSettingsModalOpen(true)}
                className="inline-flex items-center gap-1 font-medium text-[#002FA7] underline"
              >
                <Settings className="h-3 w-3" />
                去配置
              </button>
            </div>
          ) : chatError === 'MODEL_NO_VISION:chat' ? (
            <div className="flex items-center justify-between gap-2">
              <span>当前对话模型未开启视觉支持（Vision），请在设置中勾选或切换多模态模型</span>
              <button
                type="button"
                onClick={() => setSettingsModalOpen(true)}
                className="inline-flex shrink-0 items-center gap-1 font-medium text-[#002FA7] underline"
              >
                <Settings className="h-3 w-3" />
                去配置
              </button>
            </div>
          ) : (
            <div className="flex items-start justify-between gap-2">
              <span>{chatError}</span>
              <button
                type="button"
                onClick={() => setChatError(null)}
                className="text-[#991B1B] hover:text-[#7F1D1D]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* Pending Quotes Strip */}
      {pendingQuotes.length > 0 ? (
        <div className="max-h-40 overflow-y-auto border-t border-[#E4E6EB] bg-[#F7F7F8] px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#111318] tabular-nums">
              已附加引用（{pendingQuotes.length}）
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!activeBook) return;
                  const md = formatQuotesAsMarkdown(pendingQuotes, activeBook.title, activeBook.author);
                  void navigator.clipboard?.writeText(md).then(() => {
                    showToast('已复制 Markdown 引用出处');
                  });
                }}
                className="inline-flex items-center gap-1 text-[#002FA7] hover:underline"
              >
                <FileText className="h-3 w-3" />
                复制 Markdown 出处
              </button>
              <button
                type="button"
                onClick={clearQuotes}
                className="text-[#767F8E] hover:text-[#DC2626]"
              >
                清空
              </button>
            </div>
          </div>

          <div className="space-y-1">
            {pendingQuotes.map((q) => (
              <div
                key={q.id}
                className="flex items-start justify-between gap-2 border border-[#E4E6EB] bg-white px-2 py-1.5 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => onNavigate(q.locationHint)}
                  className="min-w-0 flex-1 text-left"
                >
                  {q.imageDataUrl ? (
                    <div className="flex items-center gap-2">
                      <img
                        src={q.imageDataUrl}
                        alt="PDF 截图"
                        className="h-10 w-14 shrink-0 border border-[#E4E6EB] bg-white object-contain"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[#111318]">
                          {q.chapterTitle || 'PDF 框选截图'}
                        </div>
                        <div className="text-[10px] text-[#767F8E]">视觉图片引用</div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="truncate text-[#111318]">{q.selectedText}</div>
                      <div className="mt-0.5 text-[10px] text-[#767F8E] tabular-nums">
                        {q.chapterTitle || '正文'} · {q.selectedText.length} 字
                      </div>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  aria-label="移除引用"
                  onClick={() => removeQuote(q.id)}
                  className="p-0.5 text-[#9CA3AF] hover:text-[#DC2626]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Context Scope Switcher + Composer */}
      <div className="border-t border-[#E4E6EB] p-3">
        <div className="mb-2 flex items-center gap-1">
          {(['quotes_only', 'selection_with_context', 'current_chapter'] as ContextScope[]).map(
            (scope) => {
              const disabled = scope === 'quotes_only' && pendingQuotes.length === 0;
              const active = contextScope === scope;
              return (
                <button
                  key={scope}
                  type="button"
                  disabled={disabled}
                  onClick={() => setContextScope(scope)}
                  className={`flex-1 border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-[#002FA7] bg-[#EEF2FF] text-[#002FA7]'
                      : 'border-[#E4E6EB] bg-white text-[#4B5563] hover:border-[#CDD1DA]'
                  } disabled:cursor-not-allowed disabled:opacity-40`}
                >
                  {SCOPE_LABELS[scope]}
                </button>
              );
            }
          )}
        </div>

        <div className="flex flex-col border border-[#CDD1DA] bg-white focus-within:border-[#002FA7]">
          <textarea
            ref={composerRef}
            rows={3}
            disabled={!activeBookId}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={activeBookId ? '输入问题（Enter 发送，Shift+Enter 换行）' : '请先打开书籍'}
            className="w-full resize-none bg-transparent px-2.5 py-2 text-xs leading-relaxed text-[#111318] outline-none placeholder:text-[#9CA3AF]"
          />
          <div className="flex items-center justify-between border-t border-[#E4E6EB] bg-[#F7F7F8] px-2.5 py-1.5">
            <span className="text-[10px] text-[#767F8E]">Q 引用 · T 翻译</span>
            {isStreaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1 bg-[#DC2626] px-3 py-1 text-xs font-medium text-white hover:bg-[#B91C1C]"
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            ) : (
              <button
                type="button"
                disabled={!activeBookId || !question.trim()}
                onClick={() => void handleSend()}
                className="inline-flex items-center gap-1 bg-[#002FA7] px-3 py-1 text-xs font-medium text-white hover:bg-[#00227A] disabled:opacity-40"
              >
                <Send className="h-3 w-3" />
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
