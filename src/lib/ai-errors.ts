import { GEMINI_DEFAULT_MODEL } from './ai-models';
import { AIProvider } from './types';

interface UnknownErrorShape {
    name?: unknown;
    message?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    body?: unknown;
    error?: unknown;
    cause?: unknown;
    interactionId?: unknown;
    continuationToken?: unknown;
}

function normalizeWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function extractMessageFromParsedError(value: unknown, depth = 0): string | undefined {
    if (depth > 4 || value === null || value === undefined) {
        return undefined;
    }
    if (typeof value === 'string') {
        const cleaned = normalizeWhitespace(value);
        return cleaned || undefined;
    }
    if (typeof value !== 'object') {
        return undefined;
    }

    const record = value as Record<string, unknown>;
    if (record.error !== undefined) {
        const nested = extractMessageFromParsedError(record.error, depth + 1);
        if (nested) return nested;
    }
    if (typeof record.message === 'string') {
        const cleaned = normalizeWhitespace(record.message);
        if (cleaned) return cleaned;
    }
    if (typeof record.detail === 'string') {
        const cleaned = normalizeWhitespace(record.detail);
        if (cleaned) return cleaned;
    }
    return undefined;
}

export function extractCleanErrorDetail(rawText: string): string {
    if (!rawText) return '';
    try {
        const parsed: unknown = JSON.parse(rawText);
        const extracted = extractMessageFromParsedError(parsed);
        if (extracted) {
            return extracted;
        }
        if (parsed && typeof parsed === 'object') {
            const record = parsed as Record<string, unknown>;
            const fallbackParts = [record.code, record.status]
                .filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')
                .map((part) => normalizeWhitespace(String(part)))
                .filter(Boolean);
            if (fallbackParts.length > 0) {
                return fallbackParts.join(': ');
            }
            if ('httpMeta' in record) {
                return '';
            }
        }
    } catch {
        // Not JSON; sanitize whitespace directly
    }
    return normalizeWhitespace(rawText);
}

function isNetworkErrorText(text: string): boolean {
    return /failed to fetch|fetch failed|econnrefused|enotfound|econnreset|err_network|networkerror|network request failed|connection error/i.test(
        text
    );
}

function isTimeoutErrorText(text: string, errorName?: string): boolean {
    if (errorName && /^(AbortError|TimeoutError|APIUserAbortError)$/i.test(errorName)) {
        return true;
    }
    return /timed?\s*out|timeout|aborted|abort/i.test(text);
}

function isIncompleteOrBudgetError(text: string): boolean {
    return /\b(incomplete|budget_exceeded|max_output_tokens|max_tokens|truncated)\b/i.test(text);
}

function isSafetyOrEmptyError(text: string): boolean {
    return /\b(safety|blocked|empty response|empty output|no content|no description)\b/i.test(text);
}

function isQuotaOrRateLimitError(text: string): boolean {
    return /resource_exhausted|quota exceeded|rate limit|too many requests/i.test(text);
}

function isInvalidArgumentOrKeyError(text: string): boolean {
    return /invalid_argument|api_key_invalid|api key not valid|invalid api key/i.test(text);
}

function isUnauthorizedError(text: string): boolean {
    return /\b(unauthorized|permission_denied|forbidden|unauthenticated)\b/i.test(text);
}

function isModelNotFoundError(text: string): boolean {
    return /\bnot_found\b|model .* not found|does not exist/i.test(text);
}

export function isImageNotSupportedError(text: string): boolean {
    return /(?:image|media|mime)(?:_url|[_\s]*(?:format|type|input|content|data))?\s+(?:(?:['"][^'"]+['"]|[a-z0-9.+-]+\/[a-z0-9.+-]+)\s+)?(?:is\s+)?not\s+supported|does\s+not\s+support\s+(?:image|vision|multimodal)|multimodal.*not\s+(?:supported|enabled|available)|unsupported\s+(?:image|mime|content|media|modality)|invalid\s+mime[_\s]?type|(?:unable\s+to\s+process|cannot\s+process|cannot\s+read|invalid)\s+(?:input\s+)?image|cannot\s+read.*image/i.test(
        text
    );
}

function getAIErrorJapaneseHint(
    provider: AIProvider,
    status: number | undefined,
    modelName: string,
    detail: string,
    errorName?: string
): string {
    // Check image/modality incompatibility before generic 400 status so image errors never falsely blame the API key
    if (isImageNotSupportedError(detail)) {
        const recommended = provider === 'gemini' ? GEMINI_DEFAULT_MODEL : 'gpt-5.4-mini';
        const isAlreadyRecommended = modelName.trim().toLowerCase() === recommended.toLowerCase();
        const isMimeOrFormatError = /mime|format|media[\s_-]*type/i.test(detail);

        if (isAlreadyRecommended) {
            if (isMimeOrFormatError) {
                return `アップロードされた画像形式（MIMEタイプ）は "${modelName}" の画像入力APIで拒否されました。JPEG・PNG・WebP形式の画像でお試しいただくか、設定画面でAPI設定を確認してください`;
            }
            return `選択中のモデル "${modelName}" で画像入力リクエストがAPI側で拒否されました。JPEG・PNG・WebP形式の画像をお試しいただくか、設定画面でモデル・API設定を確認してください`;
        }

        if (isMimeOrFormatError) {
            return `指定された画像形式（MIMEタイプ）またはモデル "${modelName}" は画像入力に対応していません。JPEG・PNG・WebP形式の画像をお試しいただくか、画像対応モデル（${recommended}）を選択してください`;
        }
        return `選択中のモデル "${modelName}" が画像入力に非対応、または画像形式がサポートされていません。画像対応モデル（${recommended}）とJPEG・PNG・WebP画像をお試しください`;
    }

    // Evaluate explicit HTTP numeric status codes before text-pattern inference
    if (status === 400) {
        return 'APIキーまたはリクエスト形式が無効です。設定画面でAPIキーとモデル名を確認してください';
    }
    if (status === 401 || status === 403) {
        return 'APIキーが無効か権限がありません。設定画面でAPIキーを確認してください';
    }
    if (status === 404) {
        const defaultHint = provider === 'gemini' ? ` (推奨: ${GEMINI_DEFAULT_MODEL})` : '';
        return `指定されたモデル "${modelName}" が見つかりません。設定画面のモデル名を確認してください${defaultHint}`;
    }
    if (status === 429) {
        return 'AI APIのレート制限または利用枠の上限に達しました。しばらく待つかプランを確認してください';
    }
    if (status !== undefined && status >= 500) {
        return 'AIプロバイダー側で一時的なサーバーエラーが発生しました。しばらく待ってから再試行してください';
    }

    if (isInvalidArgumentOrKeyError(detail)) {
        return 'APIキーまたはリクエスト形式が無効です。設定画面でAPIキーとモデル名を確認してください';
    }
    if (isUnauthorizedError(detail)) {
        return 'APIキーが無効か権限がありません。設定画面でAPIキーを確認してください';
    }
    if (isModelNotFoundError(detail)) {
        const defaultHint = provider === 'gemini' ? ` (推奨: ${GEMINI_DEFAULT_MODEL})` : '';
        return `指定されたモデル "${modelName}" が見つかりません。設定画面のモデル名を確認してください${defaultHint}`;
    }
    if (isQuotaOrRateLimitError(detail)) {
        return 'AI APIのレート制限または利用枠の上限に達しました。しばらく待つかプランを確認してください';
    }
    if (isTimeoutErrorText(detail, errorName)) {
        const fastHint =
            provider === 'gemini'
                ? 'gemini-4-hydrogen や gemini-3.5-flash-lite などの高速なモデル'
                : 'より高速なモデル';
        return `AIリクエストがタイムアウトしました。再試行するか、${fastHint}を選択してください`;
    }
    if (isNetworkErrorText(detail)) {
        return 'ネットワークエラーが発生しました。インターネット接続、ファイアウォール、VPNを確認してください';
    }
    if (isIncompleteOrBudgetError(detail)) {
        return 'AIの応答が途中で打ち切られました。再試行するか、リクエスト内容・モデルを見直してください';
    }
    if (isSafetyOrEmptyError(detail)) {
        return 'AIから有効な応答が返されませんでした（空応答またはセーフティフィルタ）。表現を変えて再試行してください';
    }
    return 'AI通信エラーが発生しました。ネットワーク接続と設定を確認してください';
}

export function formatAIProviderError(
    provider: AIProvider,
    modelName: string,
    status: number | undefined,
    statusText: string,
    rawDetail: string,
    errorName?: string
): Error {
    const cleanDetail = extractCleanErrorDetail(rawDetail);
    const jpHint = getAIErrorJapaneseHint(provider, status, modelName, cleanDetail, errorName);
    const providerLabel = provider === 'gemini' ? 'Gemini API Error' : 'OpenAI API Error';
    const statusPart = status !== undefined ? `: ${status}${statusText ? ` ${statusText}` : ''}` : '';
    const detailPart = cleanDetail ? ` - ${cleanDetail}` : '';
    return new Error(`${providerLabel}${statusPart}${detailPart} (${jpHint})`);
}

function extractStatusNumber(errObj: UnknownErrorShape): number | undefined {
    if (typeof errObj.status === 'number' && Number.isFinite(errObj.status)) {
        return errObj.status;
    }
    if (typeof errObj.statusCode === 'number' && Number.isFinite(errObj.statusCode)) {
        return errObj.statusCode;
    }
    if (errObj.cause && typeof errObj.cause === 'object') {
        const nested = extractStatusNumber(errObj.cause as UnknownErrorShape);
        if (nested !== undefined) return nested;
    }
    return undefined;
}

function extractBodyOrMessage(err: unknown): { detail: string; errorName?: string } {
    if (typeof err === 'string') {
        return { detail: err };
    }
    if (!err || typeof err !== 'object') {
        return { detail: String(err ?? '') };
    }

    const shape = err as UnknownErrorShape;
    const errorName = typeof shape.name === 'string' ? shape.name : undefined;
    const parts: string[] = [];

    if (typeof shape.body === 'string' && shape.body.trim()) {
        parts.push(extractCleanErrorDetail(shape.body));
    } else if (shape.body && typeof shape.body === 'object') {
        try {
            parts.push(extractCleanErrorDetail(JSON.stringify(shape.body)));
        } catch {
            // Ignore non-serializable body
        }
    }

    if (shape.error && typeof shape.error === 'object') {
        try {
            const extracted = extractCleanErrorDetail(JSON.stringify({ error: shape.error }));
            if (extracted) parts.push(extracted);
        } catch {
            // Ignore
        }
    }

    if (typeof shape.message === 'string' && shape.message.trim()) {
        parts.push(extractCleanErrorDetail(shape.message));
    }

    if (typeof shape.code === 'string' && shape.code.trim() && !parts.some((p) => p.includes(String(shape.code)))) {
        parts.push(shape.code.trim());
    }

    if (shape.cause !== undefined && shape.cause !== err) {
        const causeExtracted = extractBodyOrMessage(shape.cause);
        if (causeExtracted.detail && !parts.some((p) => p.includes(causeExtracted.detail))) {
            parts.push(causeExtracted.detail);
        }
    }

    const deduplicated = Array.from(new Set(parts.map(normalizeWhitespace).filter(Boolean)));
    return {
        detail: deduplicated.join(' | '),
        errorName,
    };
}

export interface AIErrorMetadata {
    status?: number;
    detail: string;
    errorName?: string;
}

export function extractAIErrorMetadata(err: unknown): AIErrorMetadata {
    const shape = err && typeof err === 'object' ? (err as UnknownErrorShape) : {};
    const status = extractStatusNumber(shape);
    const { detail, errorName } = extractBodyOrMessage(err);
    return { status, detail, errorName };
}

export function formatAIException(
    provider: AIProvider,
    modelName: string,
    err: unknown,
    context?: string
): Error {
    const providerLabel = provider === 'gemini' ? 'Gemini API Error' : 'OpenAI API Error';
    if (err instanceof Error && err.message.startsWith(providerLabel)) {
        if (context && !err.message.includes(context)) {
            return new Error(`${context}: ${err.message}`);
        }
        return err;
    }

    if (err instanceof SyntaxError) {
        const cleanMsg = normalizeWhitespace(err.message);
        const prefix = context ? `${context}: ` : '';
        return new Error(
            `${prefix}Failed to parse AI JSON response - ${cleanMsg} (AIの応答JSONの解析に失敗しました。再試行してください)`
        );
    }

    const { status, detail, errorName } = extractAIErrorMetadata(err);
    const combinedDetail = context && detail ? `${context}: ${detail}` : context || detail;

    return formatAIProviderError(provider, modelName, status, '', combinedDetail, errorName);
}

const JAPANESE_CHAR_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

export function formatBilingualErrorMessage(
    err: unknown,
    fallbackEnglishPrefix: string,
    fallbackJapaneseSuffix: string
): string {
    let rawDetail = '';
    if (err instanceof Error) {
        rawDetail = err.message;
    } else if (typeof err === 'string') {
        rawDetail = err;
    } else if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
        rawDetail = (err as { message: string }).message;
    }

    const cleanDetail = normalizeWhitespace(rawDetail);
    if (!cleanDetail) {
        return `${fallbackEnglishPrefix} (${fallbackJapaneseSuffix})`;
    }
    if (JAPANESE_CHAR_REGEX.test(cleanDetail)) {
        return cleanDetail;
    }
    const prefix = cleanDetail.toLowerCase().startsWith(fallbackEnglishPrefix.toLowerCase())
        ? cleanDetail
        : `${fallbackEnglishPrefix}: ${cleanDetail}`;
    return `${prefix} (${fallbackJapaneseSuffix})`;
}
