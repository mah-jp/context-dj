import { AIProvider } from './types';

export interface GeminiModelPreset {
    id: string;
    label: string;
    descriptionEn: string;
    descriptionJa: string;
    recommended?: boolean;
}

export const GEMINI_DEFAULT_MODEL = 'gemini-4-hydrogen';

export const GEMINI_MODEL_PRESETS: readonly GeminiModelPreset[] = [
    {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen (推奨 / Default)',
        descriptionEn: 'Fast, balanced Gemini 4 default for curation & vision (Free & Paid tiers)',
        descriptionJa: '標準推奨モデル。高速かつ高精度な選曲・画像解析に対応 (無料枠あり)',
        recommended: true,
    },
    {
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon',
        descriptionEn: 'Efficient Gemini 4 reasoning with lower token spend',
        descriptionJa: '効率重視のGemini 4推論モデル',
    },
    {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        descriptionEn: 'Frontier Gemini 4 intelligence with fast completion',
        descriptionJa: '高度な文脈理解と高速処理を両立したフロンティアモデル',
    },
    {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        descriptionEn: 'Most capable Gemini 4 flagship reasoning model',
        descriptionJa: '最高峰の推論性能を持つフラッグシップモデル',
    },
    {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        descriptionEn: 'Lowest-cost, ultra-fast model for high-volume filtering',
        descriptionJa: '最速・低コストな軽量モデル',
    },
] as const;

export interface ModelMigrationResult {
    model: string;
    migratedFrom?: string;
}

const GEMINI_LITE_REPLACEMENT_MODEL = 'gemini-3.5-flash-lite';

const LEGACY_LITE_EXACT_IDS = new Set<string>([
    'gemini-2.0-flash-lite',
    'gemini-2.0-flash-lite-001',
    'gemini-2.5-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemini-flash-lite-latest',
]);

const LEGACY_STANDARD_EXACT_IDS = new Set<string>([
    'gemini-flash-latest',
    'gemini-pro-latest',
    'gemini-3-pro-preview',
    'gemini-3-flash-preview',
]);

function isLegacyLiteModelLower(lower: string): boolean {
    if (LEGACY_LITE_EXACT_IDS.has(lower)) {
        return true;
    }
    return /^gemini-(?:1\.5|2\.0|2\.5)-flash-lite(?:-[\w.-]+)?$/.test(lower);
}

function isLegacyStandardModelLower(lower: string): boolean {
    if (LEGACY_STANDARD_EXACT_IDS.has(lower)) {
        return true;
    }
    // Deprecated or shut down Gemini 1.5 / 2.0 / 2.5 non-lite variants
    return /^gemini-(?:1\.5|2\.0|2\.5)-(?:flash|pro)(?:-[\w.-]+)?$/.test(lower);
}

/**
 * Migrates retired or deprecated Gemini model identifiers to their recommended
 * Gemini 4 / 3.5 equivalents while preserving valid current and custom IDs.
 */
export function migrateGeminiModelName(rawModel?: string | null): ModelMigrationResult {
    const trimmed = typeof rawModel === 'string' ? rawModel.trim() : '';
    if (!trimmed) {
        return { model: GEMINI_DEFAULT_MODEL };
    }

    const lower = trimmed.toLowerCase();

    if (isLegacyLiteModelLower(lower)) {
        return {
            model: GEMINI_LITE_REPLACEMENT_MODEL,
            migratedFrom: trimmed,
        };
    }

    if (isLegacyStandardModelLower(lower)) {
        return {
            model: GEMINI_DEFAULT_MODEL,
            migratedFrom: trimmed,
        };
    }

    return { model: trimmed };
}

/**
 * Returns true if the supplied model string is a known legacy/deprecated Gemini model ID
 * that `migrateGeminiModelName` automatically upgrades.
 */
export function isLegacyGeminiModel(rawModel?: string | null): boolean {
    const trimmed = typeof rawModel === 'string' ? rawModel.trim() : '';
    if (!trimmed) return false;
    const result = migrateGeminiModelName(trimmed);
    return Boolean(result.migratedFrom);
}

/**
 * Resolves the appropriate Gemini Interactions API `thinking_level` for the given model and task.
 * Returns `undefined` for unknown/custom model IDs so unsupported parameters are omitted safely.
 */
export function resolveGeminiThinkingLevel(
    modelName: string,
    task: 'schedule' | 'filter' | 'vision'
): 'minimal' | 'low' | 'medium' | undefined {
    const lower = modelName.trim().toLowerCase();
    if (!lower) return undefined;

    if (lower === 'gemini-3.5-flash-lite') {
        return task === 'schedule' ? 'low' : 'minimal';
    }

    if (
        lower.startsWith('gemini-4-') ||
        lower === 'gemini-3.8-flash' ||
        lower === 'gemini-3.6-flash'
    ) {
        return task === 'schedule' ? 'medium' : 'low';
    }

    return undefined;
}

export interface ModelImageSupportResult {
    supported: boolean;
    reasonEn?: string;
    reasonJa?: string;
}

/**
 * Official Gemini image understanding MIME types supported across generateContent
 * and Interactions API vision requests.
 */
export const GEMINI_SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/heic',
    'image/heif',
]);

/**
 * Checks whether the configured AI provider and model support multimodal image input.
 * Unknown or custom model IDs default to `{ supported: true }` so user-supplied custom
 * vision-capable models are never blocked client-side.
 */
export function getModelImageSupport(
    provider: AIProvider,
    rawModelName?: string | null
): ModelImageSupportResult {
    const trimmed = typeof rawModelName === 'string' ? rawModelName.trim() : '';

    if (provider === 'gemini') {
        const resolvedModel = trimmed
            ? migrateGeminiModelName(trimmed).model
            : GEMINI_DEFAULT_MODEL;
        const lower = resolvedModel.toLowerCase();

        if (lower.startsWith('lyria-')) {
            return {
                supported: false,
                reasonEn: `Music-generation model "${resolvedModel}" does not support image input. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `音楽生成専用モデル「${resolvedModel}」は画像入力に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }
        if (/-(?:tts)(?:-|$)/.test(lower)) {
            return {
                supported: false,
                reasonEn: `Text-to-speech model "${resolvedModel}" does not support image input. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `音声合成(TTS)専用モデル「${resolvedModel}」は画像入力に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }
        if (lower.includes('-transcribe')) {
            return {
                supported: false,
                reasonEn: `Audio transcription model "${resolvedModel}" does not support image input. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `文字起こし専用モデル「${resolvedModel}」は画像入力に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }
        if (lower.startsWith('gemini-embedding-') || lower.startsWith('text-embedding-')) {
            return {
                supported: false,
                reasonEn: `Embedding model "${resolvedModel}" does not support image understanding input. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `埋め込み(Embedding)専用モデル「${resolvedModel}」は画像解析に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }
        if (lower.startsWith('imagen-')) {
            return {
                supported: false,
                reasonEn: `Image-generation model "${resolvedModel}" does not support image understanding analysis. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `画像生成専用モデル「${resolvedModel}」は画像解析に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }
        if (lower.startsWith('veo-')) {
            return {
                supported: false,
                reasonEn: `Video-generation model "${resolvedModel}" does not support image understanding analysis. Please select a multimodal model such as ${GEMINI_DEFAULT_MODEL}.`,
                reasonJa: `動画生成専用モデル「${resolvedModel}」は画像解析に対応していません。${GEMINI_DEFAULT_MODEL} などのマルチモーダルモデルを選択してください。`,
            };
        }

        return { supported: true };
    }

    const resolvedModel = trimmed || 'gpt-5.4-mini';
    const lower = resolvedModel.toLowerCase();

    if (
        lower.startsWith('o1-mini') ||
        lower.startsWith('o1-preview') ||
        lower.startsWith('o3-mini')
    ) {
        return {
            supported: false,
            reasonEn: `OpenAI model "${resolvedModel}" does not support image input. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `選択中のOpenAIモデル「${resolvedModel}」は画像入力に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    if (lower.startsWith('gpt-3.5-')) {
        return {
            supported: false,
            reasonEn: `Text-only model "${resolvedModel}" does not support image input. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `テキスト専用モデル「${resolvedModel}」は画像入力に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    if (lower === 'gpt-4' || /^gpt-4-(?:0\d{3}|32k(?:-0\d{3})?)$/.test(lower)) {
        return {
            supported: false,
            reasonEn: `Legacy text-only model "${resolvedModel}" does not support image input. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `旧世代のテキスト専用モデル「${resolvedModel}」は画像入力に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    if (lower.startsWith('text-embedding-')) {
        return {
            supported: false,
            reasonEn: `Embedding model "${resolvedModel}" does not support image input. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `埋め込み(Embedding)専用モデル「${resolvedModel}」は画像入力に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    if (
        lower.startsWith('whisper-') ||
        lower.startsWith('tts-') ||
        lower.startsWith('gpt-audio-') ||
        lower.startsWith('gpt-realtime-') ||
        /-(?:tts|transcribe|audio)(?:-|$)/.test(lower)
    ) {
        return {
            supported: false,
            reasonEn: `Audio/speech model "${resolvedModel}" does not support image input. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `音声・TTS・文字起こし専用モデル「${resolvedModel}」は画像入力に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    if (lower.startsWith('dall-e-') || lower.startsWith('gpt-image-')) {
        return {
            supported: false,
            reasonEn: `Image-generation model "${resolvedModel}" does not support image understanding analysis. Please select a vision-capable model such as gpt-5.4-mini or gpt-4o.`,
            reasonJa: `画像生成専用モデル「${resolvedModel}」は画像解析に対応していません。gpt-5.4-mini や gpt-4o などの画像対応モデルを選択してください。`,
        };
    }

    return { supported: true };
}
