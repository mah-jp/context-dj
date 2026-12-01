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
