import { CloudOcrConfig } from '../types/ledger';
import promptCatalog from './ocrPrompts.json';

export type OcrPromptProfileId = 'zhipu' | 'qwen' | 'gemini' | 'openai';

export interface OcrPromptPlaceholder {
  key: string;
  desc: string;
}

export interface OcrPromptProfile {
  id: OcrPromptProfileId;
  name: string;
  matchKeywords: string[];
  description: string;
  template: string;
}

export interface OcrPromptVars {
  nowLocal: string;
  todayYmd: string;
  nowYear: string;
  accounts: string;
  categories: string;
}

export const OCR_PROMPT_PLACEHOLDERS: OcrPromptPlaceholder[] = promptCatalog.placeholders;

export const OCR_PROMPT_PROFILES: Record<OcrPromptProfileId, OcrPromptProfile> =
  promptCatalog.profiles as Record<OcrPromptProfileId, OcrPromptProfile>;

export const OCR_PROMPT_PROFILE_LIST: OcrPromptProfile[] = [
  OCR_PROMPT_PROFILES.zhipu,
  OCR_PROMPT_PROFILES.qwen,
  OCR_PROMPT_PROFILES.gemini,
  OCR_PROMPT_PROFILES.openai,
];

/**
 * 根据模型名称和 Base URL 自动匹配最合适的内置提示词配置档
 */
export function resolveOcrPromptProfile(
  model?: string,
  baseUrl?: string
): OcrPromptProfile {
  const haystack = `${model ?? ''} ${baseUrl ?? ''}`.toLowerCase();
  for (const profile of OCR_PROMPT_PROFILE_LIST) {
    if (profile.matchKeywords.some((kw) => haystack.includes(kw.toLowerCase()))) {
      return profile;
    }
  }
  const fallbackId = (promptCatalog.defaultProfileId as OcrPromptProfileId) || 'openai';
  return OCR_PROMPT_PROFILES[fallbackId] ?? OCR_PROMPT_PROFILES.openai;
}

/**
 * 获取指定模型对应的内置默认提示词模板
 */
export function getDefaultOcrPrompt(model?: string, baseUrl?: string): string {
  return resolveOcrPromptProfile(model, baseUrl).template;
}

/**
 * 获取当前配置下生效的提示词模板（优先用户针对该模型自定义的版本，其次全局 customPrompt，最后内置默认模板）
 */
export function getEffectiveOcrPromptTemplate(config?: Partial<CloudOcrConfig>): {
  profile: OcrPromptProfile;
  template: string;
  isCustomized: boolean;
} {
  const profile = resolveOcrPromptProfile(config?.model, config?.baseUrl);
  const byModel = config?.customPromptsByModel?.[profile.id]?.trim();
  if (byModel) {
    return {
      profile,
      template: byModel,
      isCustomized: byModel !== profile.template.trim(),
    };
  }
  const globalCustom = config?.customPrompt?.trim();
  if (globalCustom) {
    return {
      profile,
      template: globalCustom,
      isCustomized: globalCustom !== profile.template.trim(),
    };
  }
  return {
    profile,
    template: profile.template,
    isCustomized: false,
  };
}

/**
 * 将提示词模板中的动态占位符替换为实时时间、当前账本账户与分类列表；
 * 若用户自定义模板时误删了账户/分类占位符，自动在末尾补附，保证模型能拿到合法 ID。
 */
export function renderOcrPrompt(template: string, vars: OcrPromptVars): string {
  const hasAccountsVar = template.includes('{{accounts}}');
  const hasCategoriesVar = template.includes('{{categories}}');

  let rendered = template
    .replace(/\{\{nowLocal\}\}/g, vars.nowLocal)
    .replace(/\{\{todayYmd\}\}/g, vars.todayYmd)
    .replace(/\{\{nowYear\}\}/g, vars.nowYear)
    .replace(/\{\{accounts\}\}/g, vars.accounts)
    .replace(/\{\{categories\}\}/g, vars.categories);

  if (!hasAccountsVar && vars.accounts.trim()) {
    rendered += `\n\n可选账户列表：\n${vars.accounts}`;
  }
  if (!hasCategoriesVar && vars.categories.trim()) {
    rendered += `\n\n可选分类列表：\n${vars.categories}`;
  }
  return rendered;
}
