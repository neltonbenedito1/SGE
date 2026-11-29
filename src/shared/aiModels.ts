/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Catálogo centralizado de fornecedores e modelos de IA suportados pelo SGE.
 * Partilhado entre frontend (dropdowns, campos de API key) e backend (roteamento real).
 */

export type AiProviderId =
  | 'google'
  | 'openai'
  | 'xai'
  | 'qwen'
  | 'nvidia'
  | 'kimi'
  | 'anthropic'
  | 'deepseek'
  | 'mistral';

export type AiApiStyle = 'gemini' | 'openai_compatible' | 'anthropic';

export interface AiModelSpec {
  id: string;
  label: string;
  provider: AiProviderId;
  providerLabel: string;
  apiStyle: AiApiStyle;
  baseUrl?: string;
  apiKeyEnvVar: string;
  keyPlaceholder: string;
  badge?: string;
}

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  google: 'Google Gemini',
  openai: 'OpenAI (ChatGPT)',
  xai: 'xAI (Grok)',
  qwen: 'Alibaba Cloud (Qwen 3)',
  nvidia: 'NVIDIA NIM',
  kimi: 'Moonshot AI (Kimi)',
  anthropic: 'Anthropic (Claude)',
  deepseek: 'DeepSeek',
  mistral: 'Mistral AI',
};

export const AI_PROVIDER_ENV_VARS: Record<AiProviderId, string> = {
  google: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  xai: 'XAI_API_KEY',
  qwen: 'DASHSCOPE_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  kimi: 'MOONSHOT_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  mistral: 'MISTRAL_API_KEY',
};

export const AI_MODEL_CATALOG: AiModelSpec[] = [
  // Google Gemini
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Padrão)',
    provider: 'google',
    providerLabel: AI_PROVIDER_LABELS.google,
    apiStyle: 'gemini',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.google,
    keyPlaceholder: 'AIzaSy...',
    badge: 'Padrão SGE',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    provider: 'google',
    providerLabel: AI_PROVIDER_LABELS.google,
    apiStyle: 'gemini',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.google,
    keyPlaceholder: 'AIzaSy...',
    badge: 'Rápido',
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    provider: 'google',
    providerLabel: AI_PROVIDER_LABELS.google,
    apiStyle: 'gemini',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.google,
    keyPlaceholder: 'AIzaSy...',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    provider: 'google',
    providerLabel: AI_PROVIDER_LABELS.google,
    apiStyle: 'gemini',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.google,
    keyPlaceholder: 'AIzaSy...',
  },

  // OpenAI (ChatGPT)
  {
    id: 'gpt-5',
    label: 'ChatGPT · GPT-5',
    provider: 'openai',
    providerLabel: AI_PROVIDER_LABELS.openai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.openai,
    keyPlaceholder: 'sk-proj-...',
    badge: 'Recente',
  },
  {
    id: 'gpt-4.1',
    label: 'ChatGPT · GPT-4.1',
    provider: 'openai',
    providerLabel: AI_PROVIDER_LABELS.openai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.openai,
    keyPlaceholder: 'sk-proj-...',
  },
  {
    id: 'gpt-4o',
    label: 'ChatGPT · GPT-4o',
    provider: 'openai',
    providerLabel: AI_PROVIDER_LABELS.openai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.openai,
    keyPlaceholder: 'sk-proj-...',
  },
  {
    id: 'o4-mini',
    label: 'OpenAI · o4-mini',
    provider: 'openai',
    providerLabel: AI_PROVIDER_LABELS.openai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.openai,
    keyPlaceholder: 'sk-proj-...',
  },

  // xAI (Grok)
  {
    id: 'grok-4',
    label: 'Grok 4',
    provider: 'xai',
    providerLabel: AI_PROVIDER_LABELS.xai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.x.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.xai,
    keyPlaceholder: 'xai-...',
    badge: 'Recente',
  },
  {
    id: 'grok-3',
    label: 'Grok 3',
    provider: 'xai',
    providerLabel: AI_PROVIDER_LABELS.xai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.x.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.xai,
    keyPlaceholder: 'xai-...',
  },
  {
    id: 'grok-3-mini',
    label: 'Grok 3 Mini',
    provider: 'xai',
    providerLabel: AI_PROVIDER_LABELS.xai,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.x.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.xai,
    keyPlaceholder: 'xai-...',
  },

  // Alibaba Qwen 3
  {
    id: 'qwen3-235b-a22b',
    label: 'Qwen 3 · 235B-A22B',
    provider: 'qwen',
    providerLabel: AI_PROVIDER_LABELS.qwen,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.qwen,
    keyPlaceholder: 'sk-...',
    badge: 'Qwen 3',
  },
  {
    id: 'qwen3-32b',
    label: 'Qwen 3 · 32B',
    provider: 'qwen',
    providerLabel: AI_PROVIDER_LABELS.qwen,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.qwen,
    keyPlaceholder: 'sk-...',
  },
  {
    id: 'qwen-plus',
    label: 'Qwen Plus',
    provider: 'qwen',
    providerLabel: AI_PROVIDER_LABELS.qwen,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.qwen,
    keyPlaceholder: 'sk-...',
  },

  // NVIDIA NIM
  {
    id: 'nvidia/llama-3.3-nemotron-super-49b-v1',
    label: 'NVIDIA · Llama 3.3 Nemotron Super 49B',
    provider: 'nvidia',
    providerLabel: AI_PROVIDER_LABELS.nvidia,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.nvidia,
    keyPlaceholder: 'nvapi-...',
    badge: 'NIM',
  },
  {
    id: 'nvidia/llama-3.1-nemotron-ultra-253b-v1',
    label: 'NVIDIA · Nemotron Ultra 253B',
    provider: 'nvidia',
    providerLabel: AI_PROVIDER_LABELS.nvidia,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.nvidia,
    keyPlaceholder: 'nvapi-...',
  },

  // Moonshot AI (Kimi K3)
  {
    id: 'kimi-k3',
    label: 'Kimi K3',
    provider: 'kimi',
    providerLabel: AI_PROVIDER_LABELS.kimi,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.moonshot.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.kimi,
    keyPlaceholder: 'sk-...',
    badge: 'K3',
  },
  {
    id: 'kimi-k2-0905-preview',
    label: 'Kimi K2 Preview',
    provider: 'kimi',
    providerLabel: AI_PROVIDER_LABELS.kimi,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.moonshot.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.kimi,
    keyPlaceholder: 'sk-...',
  },

  // Anthropic Claude
  {
    id: 'claude-sonnet-4-20250514',
    label: 'Claude Sonnet 4',
    provider: 'anthropic',
    providerLabel: AI_PROVIDER_LABELS.anthropic,
    apiStyle: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.anthropic,
    keyPlaceholder: 'sk-ant-...',
  },
  {
    id: 'claude-3-7-sonnet-latest',
    label: 'Claude 3.7 Sonnet',
    provider: 'anthropic',
    providerLabel: AI_PROVIDER_LABELS.anthropic,
    apiStyle: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.anthropic,
    keyPlaceholder: 'sk-ant-...',
  },

  // DeepSeek
  {
    id: 'deepseek-chat',
    label: 'DeepSeek V3 (Chat)',
    provider: 'deepseek',
    providerLabel: AI_PROVIDER_LABELS.deepseek,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.deepseek,
    keyPlaceholder: 'sk-...',
  },
  {
    id: 'deepseek-reasoner',
    label: 'DeepSeek R1 (Reasoner)',
    provider: 'deepseek',
    providerLabel: AI_PROVIDER_LABELS.deepseek,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.deepseek,
    keyPlaceholder: 'sk-...',
  },

  // Mistral
  {
    id: 'mistral-large-latest',
    label: 'Mistral Large',
    provider: 'mistral',
    providerLabel: AI_PROVIDER_LABELS.mistral,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.mistral,
    keyPlaceholder: '...',
  },
  {
    id: 'mistral-medium-latest',
    label: 'Mistral Medium',
    provider: 'mistral',
    providerLabel: AI_PROVIDER_LABELS.mistral,
    apiStyle: 'openai_compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.mistral,
    keyPlaceholder: '...',
  },
];

export const AI_PROVIDER_ORDER: AiProviderId[] = [
  'google',
  'openai',
  'xai',
  'qwen',
  'nvidia',
  'kimi',
  'anthropic',
  'deepseek',
  'mistral',
];

export function getAiModelSpec(modelId?: string): AiModelSpec {
  const clean = String(modelId || '').trim();
  const exact = AI_MODEL_CATALOG.find((m) => m.id === clean);
  if (exact) return exact;

  const lower = clean.toLowerCase();
  if (lower.startsWith('gpt-') || /^o[1-9]/.test(lower)) {
    return {
      id: clean || 'gpt-5',
      label: clean || 'OpenAI Model',
      provider: 'openai',
      providerLabel: AI_PROVIDER_LABELS.openai,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.openai,
      keyPlaceholder: 'sk-proj-...',
    };
  }
  if (lower.startsWith('grok-')) {
    return {
      id: clean,
      label: clean,
      provider: 'xai',
      providerLabel: AI_PROVIDER_LABELS.xai,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://api.x.ai/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.xai,
      keyPlaceholder: 'xai-...',
    };
  }
  if (lower.startsWith('qwen')) {
    return {
      id: clean,
      label: clean,
      provider: 'qwen',
      providerLabel: AI_PROVIDER_LABELS.qwen,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.qwen,
      keyPlaceholder: 'sk-...',
    };
  }
  if (lower.startsWith('nvidia/')) {
    return {
      id: clean,
      label: clean,
      provider: 'nvidia',
      providerLabel: AI_PROVIDER_LABELS.nvidia,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.nvidia,
      keyPlaceholder: 'nvapi-...',
    };
  }
  if (lower.startsWith('kimi-') || lower.startsWith('moonshot-')) {
    return {
      id: clean,
      label: clean,
      provider: 'kimi',
      providerLabel: AI_PROVIDER_LABELS.kimi,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://api.moonshot.ai/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.kimi,
      keyPlaceholder: 'sk-...',
    };
  }
  if (lower.startsWith('claude-')) {
    return {
      id: clean,
      label: clean,
      provider: 'anthropic',
      providerLabel: AI_PROVIDER_LABELS.anthropic,
      apiStyle: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.anthropic,
      keyPlaceholder: 'sk-ant-...',
    };
  }
  if (lower.startsWith('deepseek-')) {
    return {
      id: clean,
      label: clean,
      provider: 'deepseek',
      providerLabel: AI_PROVIDER_LABELS.deepseek,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.deepseek,
      keyPlaceholder: 'sk-...',
    };
  }
  if (lower.startsWith('mistral-') || lower.startsWith('codestral')) {
    return {
      id: clean,
      label: clean,
      provider: 'mistral',
      providerLabel: AI_PROVIDER_LABELS.mistral,
      apiStyle: 'openai_compatible',
      baseUrl: 'https://api.mistral.ai/v1',
      apiKeyEnvVar: AI_PROVIDER_ENV_VARS.mistral,
      keyPlaceholder: '...',
    };
  }

  return {
    id: clean || 'gemini-4-hydrogen',
    label: clean || 'Gemini 4 Hydrogen',
    provider: 'google',
    providerLabel: AI_PROVIDER_LABELS.google,
    apiStyle: 'gemini',
    apiKeyEnvVar: AI_PROVIDER_ENV_VARS.google,
    keyPlaceholder: 'AIzaSy...',
  };
}
