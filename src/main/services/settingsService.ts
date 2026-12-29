import crypto from 'node:crypto';
import path from 'node:path';
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_GLOBAL_READING_GOAL,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_READER_THEME,
  DEFAULT_TARGET_LANG
} from '../../shared/constants';
import type {
  AppSettings,
  ModelEndpointConfig,
  ModelEndpointUpsertInput
} from '../../shared/ipc';
import type { ReaderThemeOptions } from '../../shared/types';
import type { SettingsRepository } from '../db/repositories/settingsRepo';
import type { SecretService } from './secretService';

interface StoredModelRecord {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  allowInsecureHttp?: boolean;
  supportsVision?: boolean;
  thinkingMode?: 'default' | 'enabled' | 'disabled';
  reasoningEffort?: 'low' | 'medium' | 'high';
  contextWindow: number;
  maxOutputTokens: number;
}

const KEYS = {
  LIBRARY_DIR: 'libraryDir',
  TARGET_LANG: 'targetLang',
  GLOBAL_READING_GOAL: 'globalReadingGoal',
  READER_THEME: 'readerTheme',
  CHAT_MODEL_ID: 'chatModelId',
  TRANSLATE_MODEL_ID: 'translateModelId',
  MODELS: 'models'
} as const;

export class SettingsService {
  constructor(
    private readonly repo: SettingsRepository,
    private readonly secrets: SecretService,
    private readonly defaultLibraryDir: string
  ) {}

  getLibraryDir(): string {
    return this.repo.get<string>(KEYS.LIBRARY_DIR) || this.defaultLibraryDir;
  }

  setLibraryDir(dir: string): void {
    this.repo.set(KEYS.LIBRARY_DIR, path.resolve(dir));
  }

  getSettings(): AppSettings {
    const storedModels = this.repo.get<StoredModelRecord[]>(KEYS.MODELS) ?? [];
    const models: ModelEndpointConfig[] = storedModels.map((m) => ({
      ...m,
      hasApiKey: this.secrets.hasSecret(this.secretKeyForModel(m.id))
    }));

    return {
      libraryDir: this.getLibraryDir(),
      targetLang: this.repo.get<string>(KEYS.TARGET_LANG) || DEFAULT_TARGET_LANG,
      globalReadingGoal:
        this.repo.get<string>(KEYS.GLOBAL_READING_GOAL) || DEFAULT_GLOBAL_READING_GOAL,
      readerTheme: this.repo.get<ReaderThemeOptions>(KEYS.READER_THEME) || DEFAULT_READER_THEME,
      chatModelId: this.repo.get<string | undefined>(KEYS.CHAT_MODEL_ID),
      translateModelId: this.repo.get<string | undefined>(KEYS.TRANSLATE_MODEL_ID),
      models,
      safeStorageAvailable: this.secrets.isEncryptionAvailable()
    };
  }

  updateSettings(patch: {
    targetLang?: string;
    globalReadingGoal?: string;
    readerTheme?: ReaderThemeOptions;
    chatModelId?: string | null;
    translateModelId?: string | null;
  }): AppSettings {
    if (patch.targetLang !== undefined) {
      this.repo.set(KEYS.TARGET_LANG, patch.targetLang.trim() || DEFAULT_TARGET_LANG);
    }
    if (patch.globalReadingGoal !== undefined) {
      this.repo.set(KEYS.GLOBAL_READING_GOAL, patch.globalReadingGoal.trim());
    }
    if (patch.readerTheme !== undefined) {
      this.repo.set(KEYS.READER_THEME, patch.readerTheme);
    }
    if (patch.chatModelId !== undefined) {
      if (patch.chatModelId === null || patch.chatModelId === '') {
        this.repo.delete(KEYS.CHAT_MODEL_ID);
      } else {
        this.repo.set(KEYS.CHAT_MODEL_ID, patch.chatModelId);
      }
    }
    if (patch.translateModelId !== undefined) {
      if (patch.translateModelId === null || patch.translateModelId === '') {
        this.repo.delete(KEYS.TRANSLATE_MODEL_ID);
      } else {
        this.repo.set(KEYS.TRANSLATE_MODEL_ID, patch.translateModelId);
      }
    }
    return this.getSettings();
  }

  upsertModel(input: ModelEndpointUpsertInput): ModelEndpointConfig {
    const models = this.repo.get<StoredModelRecord[]>(KEYS.MODELS) ?? [];
    const id = input.id?.trim() || crypto.randomUUID();

    const record: StoredModelRecord = {
      id,
      name: input.name.trim() || input.modelId.trim(),
      baseUrl: input.baseUrl.trim(),
      modelId: input.modelId.trim(),
      allowInsecureHttp: Boolean(input.allowInsecureHttp),
      supportsVision: Boolean(input.supportsVision),
      thinkingMode: input.thinkingMode || 'default',
      reasoningEffort: input.reasoningEffort || 'medium',
      contextWindow: Math.max(1024, Number(input.contextWindow) || DEFAULT_CONTEXT_WINDOW),
      maxOutputTokens: Math.max(256, Number(input.maxOutputTokens) || DEFAULT_MAX_OUTPUT_TOKENS)
    };

    const existingIdx = models.findIndex((m) => m.id === id);
    if (existingIdx >= 0) {
      models[existingIdx] = record;
    } else {
      models.push(record);
    }

    this.repo.set(KEYS.MODELS, models);

    // Only update secret when apiKey is explicitly provided (undefined preserves existing key)
    if (input.apiKey !== undefined) {
      this.secrets.setSecret(this.secretKeyForModel(id), input.apiKey);
    }

    return {
      ...record,
      hasApiKey: this.secrets.hasSecret(this.secretKeyForModel(id))
    };
  }

  deleteModel(modelId: string): void {
    const models = (this.repo.get<StoredModelRecord[]>(KEYS.MODELS) ?? []).filter(
      (m) => m.id !== modelId
    );
    this.repo.set(KEYS.MODELS, models);
    this.secrets.deleteSecret(this.secretKeyForModel(modelId));

    if (this.repo.get<string>(KEYS.CHAT_MODEL_ID) === modelId) {
      this.repo.delete(KEYS.CHAT_MODEL_ID);
    }
    if (this.repo.get<string>(KEYS.TRANSLATE_MODEL_ID) === modelId) {
      this.repo.delete(KEYS.TRANSLATE_MODEL_ID);
    }
  }

  resolveModelForRole(role: 'chat' | 'translate'): {
    config: ModelEndpointConfig;
    apiKey?: string;
  } | null {
    const settings = this.getSettings();
    const targetId = role === 'chat' ? settings.chatModelId : settings.translateModelId;
    if (!targetId) return null;
    const found = settings.models.find((m) => m.id === targetId);
    if (!found) return null;
    return {
      config: found,
      apiKey: this.secrets.getSecret(this.secretKeyForModel(found.id))
    };
  }

  resolveApiKeyForInput(input: ModelEndpointUpsertInput): string | undefined {
    if (input.apiKey !== undefined) {
      return input.apiKey.trim() || undefined;
    }
    if (input.id) {
      return this.secrets.getSecret(this.secretKeyForModel(input.id));
    }
    return undefined;
  }

  private secretKeyForModel(modelId: string): string {
    return `model_api_key:${modelId}`;
  }
}
