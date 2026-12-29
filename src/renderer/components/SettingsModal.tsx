import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderOpen,
  Loader2,
  Plus,
  Shield,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS } from '../../shared/constants';
import type {
  ModelEndpointConfig,
  ReasoningEffort,
  ThinkingMode
} from '../../shared/ipc';
import { useAppStore } from '../stores/useAppStore';

interface ModelFormState {
  id?: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  hasApiKey: boolean;
  allowInsecureHttp: boolean;
  supportsVision: boolean;
  thinkingMode: ThinkingMode;
  reasoningEffort: ReasoningEffort;
  contextWindow: number;
  maxOutputTokens: number;
}

const EMPTY_FORM: ModelFormState = {
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  modelId: '',
  apiKey: '',
  hasApiKey: false,
  allowInsecureHttp: false,
  supportsVision: false,
  thinkingMode: 'default',
  reasoningEffort: 'medium',
  contextWindow: DEFAULT_CONTEXT_WINDOW,
  maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS
};

function isNonLoopbackHttp(urlStr: string): boolean {
  try {
    const u = new URL(urlStr.trim());
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    return h !== 'localhost' && h !== '127.0.0.1' && h !== '::1' && h !== '[::1]';
  } catch {
    return false;
  }
}

export const SettingsModal: React.FC = () => {
  const open = useAppStore((s) => s.settingsModalOpen);
  const setOpen = useAppStore((s) => s.setSettingsModalOpen);
  const settings = useAppStore((s) => s.settings);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<'models' | 'general' | 'privacy'>('models');
  const [editing, setEditing] = useState<ModelFormState | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);

  const [targetLang, setTargetLang] = useState('简体中文');
  const [globalReadingGoal, setGlobalReadingGoal] = useState('');
  const [migrating, setMigrating] = useState(false);
  const [migrateMsg, setMigrateMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open && settings) {
      setTargetLang(settings.targetLang);
      setGlobalReadingGoal(settings.globalReadingGoal);
      setEditing(null);
      setTestResult(null);
      setMigrateMsg(null);
    }
  }, [open, settings]);

  if (!open || !settings) return null;

  const startEdit = (m?: ModelEndpointConfig): void => {
    setTestResult(null);
    if (!m) {
      setEditing({ ...EMPTY_FORM });
      return;
    }
    setEditing({
      id: m.id,
      name: m.name,
      baseUrl: m.baseUrl,
      modelId: m.modelId,
      apiKey: '',
      hasApiKey: m.hasApiKey,
      allowInsecureHttp: Boolean(m.allowInsecureHttp),
      supportsVision: Boolean(m.supportsVision),
      thinkingMode: m.thinkingMode || 'default',
      reasoningEffort: m.reasoningEffort || 'medium',
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens
    });
  };

  const handleSaveModel = async (): Promise<void> => {
    if (!editing || !editing.baseUrl.trim() || !editing.modelId.trim()) return;
    await window.glossa.upsertModel({
      id: editing.id,
      name: editing.name.trim() || editing.modelId.trim(),
      baseUrl: editing.baseUrl.trim(),
      modelId: editing.modelId.trim(),
      // undefined keeps existing stored key when editing without retyping
      apiKey: editing.apiKey.trim() !== '' ? editing.apiKey.trim() : editing.id ? undefined : '',
      allowInsecureHttp: editing.allowInsecureHttp,
      supportsVision: editing.supportsVision,
      thinkingMode: editing.thinkingMode,
      reasoningEffort: editing.reasoningEffort,
      contextWindow: editing.contextWindow,
      maxOutputTokens: editing.maxOutputTokens
    });
    await refreshSettings();
    setEditing(null);
    showToast('模型配置已保存');
  };

  const handleTestConnection = async (): Promise<void> => {
    if (!editing || !editing.baseUrl.trim() || !editing.modelId.trim()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.glossa.testModelConnection({
        id: editing.id,
        name: editing.name,
        baseUrl: editing.baseUrl.trim(),
        modelId: editing.modelId.trim(),
        apiKey: editing.apiKey.trim() !== '' ? editing.apiKey.trim() : editing.id ? undefined : '',
        allowInsecureHttp: editing.allowInsecureHttp,
        supportsVision: editing.supportsVision,
        thinkingMode: editing.thinkingMode,
        reasoningEffort: editing.reasoningEffort,
        contextWindow: editing.contextWindow,
        maxOutputTokens: editing.maxOutputTokens
      });
      setTestResult({
        ok: res.ok,
        message: res.message,
        latencyMs: res.latencyMs
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '测试失败'
      });
    } finally {
      setTesting(false);
    }
  };

  const handleRoleChange = async (
    role: 'chat' | 'translate',
    modelId: string
  ): Promise<void> => {
    await window.glossa.updateSettings(
      role === 'chat'
        ? { chatModelId: modelId || null }
        : { translateModelId: modelId || null }
    );
    await refreshSettings();
  };

  const handleSaveGeneral = async (): Promise<void> => {
    await window.glossa.updateSettings({ targetLang, globalReadingGoal });
    await refreshSettings();
    showToast('通用设置已保存');
  };

  const handleChangeLibraryDir = async (): Promise<void> => {
    const picked = await window.glossa.selectLibraryDirDialog();
    if (!picked) return;
    setMigrating(true);
    setMigrateMsg(null);
    try {
      const res = await window.glossa.changeLibraryDir(picked);
      await refreshSettings();
      setMigrateMsg(`书库目录已迁移至 ${res.libraryDir}（共迁移 ${res.migratedCount} 本书）`);
    } catch (err) {
      setMigrateMsg(err instanceof Error ? err.message : '切换目录失败');
    } finally {
      setMigrating(false);
    }
  };

  const needsHttpRiskAck = editing ? isNonLoopbackHttp(editing.baseUrl) : false;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      onMouseDown={() => setOpen(false)}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-3xl flex-col border border-[#CDD1DA] bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[#E4E6EB] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[#111318]">设置与模型配置</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 text-[#767F8E] hover:text-[#111318]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-[#E4E6EB] bg-[#F7F7F8] px-5">
          {[
            { id: 'models', label: '模型与角色绑定' },
            { id: 'general', label: '阅读与书库目录' },
            { id: 'privacy', label: '密钥与数据去向' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as 'models' | 'general' | 'privacy')}
              className={`border-b-2 px-4 py-2.5 text-xs font-medium transition-colors ${
                tab === t.id
                  ? 'border-[#002FA7] text-[#002FA7]'
                  : 'border-transparent text-[#4B5563] hover:text-[#111318]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-xs">
          {tab === 'models' ? (
            <div className="space-y-5">
              {/* Role Bindings */}
              <div className="grid grid-cols-2 gap-4 border border-[#E4E6EB] bg-[#F7F7F8] p-3.5">
                <div>
                  <label className="mb-1 block font-medium text-[#111318]">
                    对话角色（Chat）
                  </label>
                  <p className="mb-2 text-[11px] text-[#767F8E]">
                    用于 AI 问答、一键生成书籍档案、翻译浮层“精析此句”
                  </p>
                  <select
                    value={settings.chatModelId ?? ''}
                    onChange={(e) => void handleRoleChange('chat', e.target.value)}
                    className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#002FA7]"
                  >
                    <option value="">（未绑定）</option>
                    {settings.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.modelId})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-[#111318]">
                    翻译角色（Translate）
                  </label>
                  <p className="mb-2 text-[11px] text-[#767F8E]">
                    专供 T 浮层的快速查词与整句翻译（允许显式选用同一模型）
                  </p>
                  <select
                    value={settings.translateModelId ?? ''}
                    onChange={(e) => void handleRoleChange('translate', e.target.value)}
                    className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#002FA7]"
                  >
                    <option value="">（未绑定）</option>
                    {settings.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.modelId})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Endpoint List */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-medium text-[#111318]">
                    OpenAI 兼容模型端点（{settings.models.length}）
                  </span>
                  <button
                    type="button"
                    onClick={() => startEdit()}
                    className="inline-flex items-center gap-1 border border-[#002FA7] bg-[#002FA7] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#00227A]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加模型
                  </button>
                </div>

                {settings.models.length === 0 ? (
                  <div className="border border-dashed border-[#CDD1DA] py-6 text-center text-[#767F8E]">
                    尚未添加模型端点，点击右上角添加 OpenAI 兼容端点（支持本地 Ollama / vLLM / 云端接口）
                  </div>
                ) : (
                  <div className="divide-y divide-[#E4E6EB] border border-[#E4E6EB]">
                    {settings.models.map((m) => (
                      <div key={m.id} className="flex items-center justify-between px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-[#111318]">{m.name}</span>
                            <code className="bg-[#F7F7F8] px-1.5 py-0.5 text-[11px] text-[#4B5563]">
                              {m.modelId}
                            </code>
                            {m.supportsVision ? (
                              <span className="border border-[#002FA7]/30 bg-[#EEF2FF] px-1 py-0.5 text-[10px] font-medium text-[#002FA7]">
                                视觉
                              </span>
                            ) : null}
                            {m.thinkingMode === 'disabled' ? (
                              <span className="border border-[#E4E6EB] bg-[#F7F7F8] px-1 py-0.5 text-[10px] text-[#4B5563]">
                                关闭思考
                              </span>
                            ) : m.thinkingMode === 'enabled' ? (
                              <span className="border border-[#FDE68A] bg-[#FFFBEB] px-1 py-0.5 text-[10px] text-[#92400E]">
                                思考:{m.reasoningEffort === 'low' ? '低' : m.reasoningEffort === 'high' ? '高' : '中'}
                              </span>
                            ) : null}
                            {m.hasApiKey ? (
                              <span className="text-[10px] text-[#059669]">已加密存储 Key</span>
                            ) : (
                              <span className="text-[10px] text-[#767F8E]">无 Key</span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[#767F8E] tabular-nums">
                            {m.baseUrl} · 上下文 {m.contextWindow} · 最大输出 {m.maxOutputTokens}
                          </div>
                        </div>

                        <div className="ml-3 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => startEdit(m)}
                            className="border border-[#CDD1DA] px-2 py-1 text-[11px] text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await window.glossa.deleteModel(m.id);
                              await refreshSettings();
                            }}
                            className="p-1 text-[#9CA3AF] hover:text-[#DC2626]"
                            title="删除端点"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Editor Form */}
              {editing ? (
                <div className="space-y-3 border border-[#002FA7]/40 bg-[#F7F7F8] p-4">
                  <div className="font-semibold text-[#111318]">
                    {editing.id ? '编辑模型端点' : '新增模型端点'}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[#4B5563]">显示名称</label>
                      <input
                        type="text"
                        value={editing.name}
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                        placeholder="如 DeepSeek Chat / 本地 Qwen"
                        className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 outline-none focus:border-[#002FA7]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#4B5563]">Model ID *</label>
                      <input
                        type="text"
                        value={editing.modelId}
                        onChange={(e) => setEditing({ ...editing, modelId: e.target.value })}
                        placeholder="如 gpt-4o-mini / deepseek-chat"
                        className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 outline-none focus:border-[#002FA7]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[#4B5563]">Base URL *</label>
                    <input
                      type="text"
                      value={editing.baseUrl}
                      onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                      placeholder="https://api.openai.com/v1"
                      className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 outline-none focus:border-[#002FA7]"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[#4B5563]">
                      API Key（本地模型可留空；仅主进程加密存储，渲染层不可读取）
                    </label>
                    <input
                      type="password"
                      value={editing.apiKey}
                      onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })}
                      placeholder={
                        editing.hasApiKey ? '已保存加密密钥，留空表示保持不变' : 'sk-...'
                      }
                      className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 outline-none focus:border-[#002FA7]"
                    />
                  </div>

                  {needsHttpRiskAck ? (
                    <label className="flex items-start gap-2 border border-[#F59E0B] bg-[#FFFBEB] p-2.5 text-[11px] text-[#92400E]">
                      <input
                        type="checkbox"
                        checked={editing.allowInsecureHttp}
                        onChange={(e) =>
                          setEditing({ ...editing, allowInsecureHttp: e.target.checked })
                        }
                        className="mt-0.5"
                      />
                      <span>
                        我了解该地址为非本机明文 HTTP，通过网络发送 API Key 存在泄露风险，仍确认允许请求。
                      </span>
                    </label>
                  ) : null}

                  <label className="flex items-center gap-2 text-xs text-[#111318]">
                    <input
                      type="checkbox"
                      checked={editing.supportsVision}
                      onChange={(e) =>
                        setEditing({ ...editing, supportsVision: e.target.checked })
                      }
                    />
                    <span>支持视觉输入（Vision，用于 PDF 按需框选截图翻译与识图问答）</span>
                  </label>

                  {/* Thinking Switch & Reasoning Effort Controls */}
                  <div className="space-y-2 border border-[#E4E6EB] bg-white p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#111318]">思考开关（Thinking）</span>
                      <div className="flex items-center border border-[#CDD1DA]">
                        {(
                          [
                            { id: 'default', label: '跟随默认' },
                            { id: 'disabled', label: '关闭思考' },
                            { id: 'enabled', label: '开启思考' }
                          ] as Array<{ id: ThinkingMode; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setEditing({ ...editing, thinkingMode: opt.id })}
                            className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              editing.thinkingMode === opt.id
                                ? 'bg-[#002FA7] text-white'
                                : 'bg-white text-[#4B5563] hover:bg-[#F7F7F8]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {editing.thinkingMode === 'enabled' ? (
                      <div className="flex items-center justify-between gap-2 border-t border-[#E4E6EB] pt-2">
                        <span className="text-[#4B5563]">思考强度（Reasoning Effort）</span>
                        <div className="flex items-center border border-[#CDD1DA]">
                          {(
                            [
                              { id: 'low', label: '低 (low)' },
                              { id: 'medium', label: '中 (medium)' },
                              { id: 'high', label: '高 (high)' }
                            ] as Array<{ id: ReasoningEffort; label: string }>
                          ).map((lvl) => (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setEditing({ ...editing, reasoningEffort: lvl.id })}
                              className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                editing.reasoningEffort === lvl.id
                                  ? 'bg-[#002FA7] text-white'
                                  : 'bg-white text-[#4B5563] hover:bg-[#F7F7F8]'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <p className="text-[11px] text-[#767F8E]">
                      翻译角色建议选「关闭思考」（发送 <code>reasoning_effort: &quot;none&quot;</code>，兼容本地 Ollama Qwen3.5 与 DeepSeek V4.1 Flash），避免隐形思考消耗与高延迟。
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[#4B5563]">上下文窗口（Tokens）</label>
                      <input
                        type="number"
                        min={1024}
                        value={editing.contextWindow}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            contextWindow: Number(e.target.value) || DEFAULT_CONTEXT_WINDOW
                          })
                        }
                        className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 tabular-nums outline-none focus:border-[#002FA7]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#4B5563]">最大输出（Tokens）</label>
                      <input
                        type="number"
                        min={256}
                        value={editing.maxOutputTokens}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            maxOutputTokens: Number(e.target.value) || DEFAULT_MAX_OUTPUT_TOKENS
                          })
                        }
                        className="w-full border border-[#CDD1DA] bg-white px-2.5 py-1.5 tabular-nums outline-none focus:border-[#002FA7]"
                      />
                    </div>
                  </div>

                  {testResult ? (
                    <div
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs ${
                        testResult.ok
                          ? 'bg-[#ECFDF5] text-[#065F46]'
                          : 'bg-[#FEF2F2] text-[#991B1B]'
                      }`}
                    >
                      {testResult.ok ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0" />
                      )}
                      <span>
                        {testResult.message}
                        {testResult.ok && testResult.latencyMs !== undefined
                          ? `（${testResult.latencyMs} ms）`
                          : ''}
                      </span>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      disabled={testing || !editing.baseUrl.trim() || !editing.modelId.trim()}
                      onClick={() => void handleTestConnection()}
                      className="inline-flex items-center gap-1 border border-[#CDD1DA] bg-white px-3 py-1.5 text-xs text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7] disabled:opacity-40"
                    >
                      {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      测试连接
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        className="border border-[#CDD1DA] bg-white px-3 py-1.5 text-[#4B5563]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={!editing.baseUrl.trim() || !editing.modelId.trim()}
                        onClick={() => void handleSaveModel()}
                        className="bg-[#002FA7] px-3.5 py-1.5 font-medium text-white hover:bg-[#00227A] disabled:opacity-40"
                      >
                        保存端点
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : tab === 'general' ? (
            <div className="space-y-4">
              <div>
                <label className="mb-1 block font-medium text-[#111318]">默认翻译目标语言</label>
                <input
                  type="text"
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="w-60 border border-[#CDD1DA] px-2.5 py-1.5 outline-none focus:border-[#002FA7]"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#111318]">
                  全局默认阅读视角与回复偏好
                </label>
                <textarea
                  rows={3}
                  value={globalReadingGoal}
                  onChange={(e) => setGlobalReadingGoal(e.target.value)}
                  className="w-full border border-[#CDD1DA] px-2.5 py-2 outline-none focus:border-[#002FA7]"
                />
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => void handleSaveGeneral()}
                  className="bg-[#002FA7] px-4 py-1.5 font-medium text-white hover:bg-[#00227A]"
                >
                  保存通用设置
                </button>
              </div>

              <div className="border-t border-[#E4E6EB] pt-4">
                <div className="font-medium text-[#111318]">本地书库目录（只读副本存储）</div>
                <p className="mt-1 text-[#767F8E]">
                  切换目录将自动校验可写性并将现有已导入书籍原子迁移至新目录，失败时完整回滚。
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate border border-[#E4E6EB] bg-[#F7F7F8] px-2.5 py-1.5 text-[11px]">
                    {settings.libraryDir}
                  </code>
                  <button
                    type="button"
                    disabled={migrating}
                    onClick={() => void handleChangeLibraryDir()}
                    className="inline-flex shrink-0 items-center gap-1 border border-[#CDD1DA] bg-white px-3 py-1.5 text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {migrating ? '迁移中…' : '切换目录'}
                  </button>
                </div>
                {migrateMsg ? (
                  <p className="mt-2 text-xs text-[#002FA7]">{migrateMsg}</p>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 border border-[#E4E6EB] bg-[#F7F7F8] p-3">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-[#002FA7]" />
                <div>
                  <div className="font-medium text-[#111318]">
                    API Key 存储状态：
                    {settings.safeStorageAvailable
                      ? '系统级安全加密已启用（Electron safeStorage）'
                      : '系统加密不可用，密钥仅驻留本次会话内存，绝不落盘明文'}
                  </div>
                  <p className="mt-1 text-[#4B5563]">
                    本地 SQLite 数据库明文存于应用数据目录；渲染进程全断外网、无 Node 权限；应用零遥测、零崩溃上报。
                  </p>
                </div>
              </div>

              <table className="w-full border-collapse border border-[#E4E6EB] text-left text-[11px]">
                <thead>
                  <tr className="bg-[#F7F7F8] text-[#111318]">
                    <th className="border border-[#E4E6EB] px-2.5 py-2">用户动作</th>
                    <th className="border border-[#E4E6EB] px-2.5 py-2">离开本机的内容</th>
                    <th className="border border-[#E4E6EB] px-2.5 py-2">接收方</th>
                    <th className="border border-[#E4E6EB] px-2.5 py-2">触发方式</th>
                  </tr>
                </thead>
                <tbody className="text-[#4B5563]">
                  <tr>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">导入 / 阅读 / 搜索</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">无</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">仅本机</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">本地操作</td>
                  </tr>
                  <tr>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">AI 问答</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">
                      BookProfile + 当前章槽位（如选）+ 最近 6 轮 + 选区与周边 + 问题
                    </td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">对话模型端点</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">点击发送</td>
                  </tr>
                  <tr>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">划词查词 / 翻译</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">
                      选区文本 + 前后各 1 段 + 目标语言
                    </td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">翻译模型端点</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">按 T 或右键翻译</td>
                  </tr>
                  <tr>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">浮层“精析此句”</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">选区句子 + 前后各 1 段</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">对话模型端点</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">主动点击按钮</td>
                  </tr>
                  <tr>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">生成书籍档案</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">
                      书名 + 作者 + 目录 + 开头约 3000 字符节选
                    </td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">对话模型端点</td>
                    <td className="border border-[#E4E6EB] px-2.5 py-2">点击并确认</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
