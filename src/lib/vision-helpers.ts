import { AIProvider } from './types';

export const MAX_VISION_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB raw input ceiling
export const DOWNSCALE_THRESHOLD_BYTES = 1.5 * 1024 * 1024; // Downscale > 1.5 MB photos via Canvas
export const MAX_VISION_DIMENSION_PX = 1536;
export const VISION_ANALYZING_STATUS = '📸 Analyzing image... (画像を解析中...)';
export const VISION_ERROR_STATUS = '⚠️ Vision error — see details';

const DEFAULT_SUPPORTED_VISION_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
]);

const GEMINI_SUPPORTED_VISION_INPUT_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif', // Transcoded to image/jpeg before calling Gemini APIs
    'image/heic',
    'image/heif',
]);

export interface VisionFileValidationResult {
    ok: boolean;
    normalizedMimeType?: string;
    errorMessage?: string;
}

export interface PreparedVisionImagePayload {
    base64Data: string;
    mimeType: string;
}

export interface VisionCanvasContextLike {
    drawImage: (image: unknown, dx: number, dy: number, dw: number, dh: number) => void;
}

export interface VisionCanvasElementLike {
    width: number;
    height: number;
    getContext: (contextId: '2d') => VisionCanvasContextLike | null;
    toDataURL: (type?: string, quality?: number) => string;
}

export interface VisionCanvasDependencies {
    readAsBase64?: (file: Blob) => Promise<string>;
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
    loadImage?: (url: string) => Promise<{ naturalWidth: number; naturalHeight: number }>;
    createCanvas?: () => VisionCanvasElementLike;
}

/**
 * Validates image MIME type and byte size before encoding for OpenAI / Gemini Vision APIs.
 * Default (`options?.provider` omitted or `'openai'`) accepts JPEG, PNG, WebP, and GIF.
 * When `options?.provider === 'gemini'`, HEIC/HEIF camera images are also accepted.
 */
export function validateVisionImageFile(
    file: {
        type: string;
        size: number;
        name?: string;
    },
    options?: { provider?: AIProvider }
): VisionFileValidationResult {
    const provider = options?.provider;
    const isGemini = provider === 'gemini';
    const rawMime = (file.type || '').trim().toLowerCase();
    const extMatch = (file.name || '').trim().toLowerCase().match(/\.([a-z0-9]+)$/);
    const ext = extMatch ? extMatch[1] : '';

    if (file.size <= 0) {
        return {
            ok: false,
            errorMessage: 'Selected image file is empty. (選択された画像ファイルが空です)',
        };
    }

    if (file.size > MAX_VISION_IMAGE_BYTES) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        return {
            ok: false,
            errorMessage: `Image file is too large (${sizeMb}MB). Please choose an image under 20MB. (画像サイズが大きすぎます[${sizeMb}MB]。20MB以下の画像を選択してください)`,
        };
    }

    let normalizedMime =
        rawMime === 'image/jpg'
            ? 'image/jpeg'
            : rawMime === 'application/octet-stream' || rawMime === 'binary/octet-stream'
              ? ''
              : rawMime;
    if (!normalizedMime && ext) {
        if (ext === 'jpg' || ext === 'jpeg') normalizedMime = 'image/jpeg';
        else if (ext === 'png') normalizedMime = 'image/png';
        else if (ext === 'webp') normalizedMime = 'image/webp';
        else if (ext === 'gif') normalizedMime = 'image/gif';
        else if (isGemini && ext === 'heic') normalizedMime = 'image/heic';
        else if (isGemini && ext === 'heif') normalizedMime = 'image/heif';
    }

    if (
        !normalizedMime.startsWith('image/') &&
        !['heic', 'heif', 'svg', 'bmp', 'tiff', 'tif', 'avif'].includes(ext)
    ) {
        return {
            ok: false,
            errorMessage: 'Please select an image file. (画像ファイルを選択してください)',
        };
    }

    const supportedSet = isGemini
        ? GEMINI_SUPPORTED_VISION_INPUT_MIME_TYPES
        : DEFAULT_SUPPORTED_VISION_MIME_TYPES;

    if (!supportedSet.has(normalizedMime)) {
        const formatLabel = normalizedMime || (ext ? `.${ext}` : 'unknown');
        if (isGemini) {
            return {
                ok: false,
                errorMessage: `Unsupported image format (${formatLabel}). Please use JPEG, PNG, WebP, GIF, or HEIC. (未対応の画像形式です[${formatLabel}]。JPEG・PNG・WebP・GIF・HEIC画像を選択してください)`,
            };
        }
        return {
            ok: false,
            errorMessage: `Unsupported image format (${formatLabel}). Please use JPEG, PNG, WebP, or GIF. (未対応の画像形式です[${formatLabel}]。JPEG・PNG・WebP・GIF画像を選択してください)`,
        };
    }

    return {
        ok: true,
        normalizedMimeType: normalizedMime,
    };
}

export function readFileAsBase64(file: Blob): Promise<string> {
    if (typeof FileReader !== 'undefined') {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const resultStr = typeof reader.result === 'string' ? reader.result : '';
                const base64Data = resultStr.includes(',') ? resultStr.split(',')[1] : '';
                if (!base64Data) {
                    reject(new Error('Invalid image data (画像データが無効です)'));
                    return;
                }
                resolve(base64Data);
            };
            reader.onerror = () => {
                reject(new Error('Failed to read image file. (画像の読み込みに失敗しました)'));
            };
            reader.readAsDataURL(file);
        });
    }

    if (typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer().then((buffer) => {
            if (!buffer || buffer.byteLength === 0) {
                throw new Error('Invalid image data (画像データが無効です)');
            }
            if (typeof Buffer !== 'undefined') {
                return Buffer.from(buffer).toString('base64');
            }
            const bytes = new Uint8Array(buffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
                binary += String.fromCharCode(bytes[i]);
            }
            return btoa(binary);
        });
    }

    return Promise.reject(new Error('Failed to read image file. (画像の読み込みに失敗しました)'));
}

interface ResolvedCanvasPipeline {
    createObjectURL: (blob: Blob) => string;
    revokeObjectURL: (url: string) => void;
    loadImage: (url: string) => Promise<{ naturalWidth: number; naturalHeight: number }>;
    createCanvas: () => VisionCanvasElementLike;
}

function resolveCanvasPipeline(
    canvasDeps?: VisionCanvasDependencies
): ResolvedCanvasPipeline | null {
    const hasCustomLoaderAndCanvas = Boolean(canvasDeps?.loadImage && canvasDeps?.createCanvas);
    const hasBrowserGlobals =
        typeof document !== 'undefined' &&
        typeof Image !== 'undefined' &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function';

    if (!hasCustomLoaderAndCanvas && !hasBrowserGlobals) {
        return null;
    }

    const createObjectURL =
        canvasDeps?.createObjectURL ??
        (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? (blob: Blob) => URL.createObjectURL(blob)
            : () => 'blob:vision-mock');

    const revokeObjectURL =
        canvasDeps?.revokeObjectURL ??
        (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
            ? (url: string) => URL.revokeObjectURL(url)
            : () => {});

    const loadImage =
        canvasDeps?.loadImage ??
        ((url: string) =>
            new Promise<{ naturalWidth: number; naturalHeight: number }>((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('Image decode failed'));
                el.src = url;
            }));

    const createCanvas =
        canvasDeps?.createCanvas ??
        (() => document.createElement('canvas') as unknown as VisionCanvasElementLike);

    return {
        createObjectURL,
        revokeObjectURL,
        loadImage,
        createCanvas,
    };
}

/**
 * Prepares an uploaded image for Vision API consumption:
 * - Transcodes `image/gif` via Canvas to static `image/jpeg` (never forwards raw `image/gif` to Gemini).
 * - Downscales payloads larger than 1.5 MB to max 1536px JPEG.
 * - Attempts Canvas transcoding for `image/heic`/`image/heif`, falling back to raw inline base64 for Gemini.
 */
export async function prepareVisionImagePayload(
    file: Blob,
    normalizedMimeType: string,
    options?: {
        provider?: AIProvider;
        canvasDeps?: VisionCanvasDependencies;
    }
): Promise<PreparedVisionImagePayload> {
    const provider = options?.provider;
    const readBase64 = options?.canvasDeps?.readAsBase64 ?? readFileAsBase64;
    const isGif = normalizedMimeType === 'image/gif';
    const isHeicOrHeif = normalizedMimeType === 'image/heic' || normalizedMimeType === 'image/heif';
    const needsDownscale = file.size > DOWNSCALE_THRESHOLD_BYTES;
    const shouldAttemptCanvas = isGif || isHeicOrHeif || needsDownscale;

    if (!shouldAttemptCanvas) {
        const base64Data = await readBase64(file);
        return { base64Data, mimeType: normalizedMimeType };
    }

    const pipeline = resolveCanvasPipeline(options?.canvasDeps);
    if (!pipeline) {
        if (isGif && provider === 'gemini') {
            throw new Error(
                'GIF images cannot be converted to JPEG in this environment for Gemini Vision. Please upload a JPEG, PNG, or WebP image. (この環境ではGIF画像をGemini用のJPEGに変換できないため、JPEG・PNG・WebP画像を選択してください)'
            );
        }
        if (isHeicOrHeif && provider !== 'gemini') {
            throw new Error(
                'HEIC/HEIF images cannot be decoded in this environment. Please convert to JPEG or PNG. (この環境ではHEIC/HEIF画像を変換できないため、JPEGまたはPNG画像を選択してください)'
            );
        }
        const base64Data = await readBase64(file);
        return { base64Data, mimeType: normalizedMimeType };
    }

    const objectUrl = pipeline.createObjectURL(file);
    let imageDecoded = false;
    try {
        const img = await pipeline.loadImage(objectUrl);
        const { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h) {
            throw new Error('Image dimensions unavailable');
        }
        imageDecoded = true;

        const scale = Math.min(1, MAX_VISION_DIMENSION_PX / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = pipeline.createCanvas();
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            throw new Error('2D canvas context unavailable');
        }

        ctx.drawImage(img, 0, 0, targetW, targetH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
        if (!base64Data) {
            throw new Error('Canvas produced empty JPEG output');
        }
        return { base64Data, mimeType: 'image/jpeg' };
    } catch {
        if (isGif && provider === 'gemini') {
            throw new Error(
                'Failed to convert GIF image to JPEG for Gemini Vision. Please upload a JPEG, PNG, or WebP image. (GIF画像をGemini用のJPEGに変換できませんでした。JPEG・PNG・WebP画像を選択してください)'
            );
        }
        if (isHeicOrHeif && provider !== 'gemini') {
            throw new Error(
                'HEIC/HEIF image could not be decoded in this browser. Please convert to JPEG or PNG. (このブラウザではHEIC/HEIF画像を変換できませんでした。JPEGまたはPNG形式をお試しください)'
            );
        }
        if (
            !imageDecoded &&
            (normalizedMimeType === 'image/jpeg' ||
                normalizedMimeType === 'image/png' ||
                normalizedMimeType === 'image/webp')
        ) {
            throw new Error(
                'Image file could not be decoded or is corrupted. Please choose a valid JPEG, PNG, or WebP image. (画像ファイルを読み込めませんでした。破損しているか非対応の形式の可能性があります。別のJPEG・PNG・WebP画像をお試しください)'
            );
        }
        const base64Data = await readBase64(file);
        return { base64Data, mimeType: normalizedMimeType };
    } finally {
        pipeline.revokeObjectURL(objectUrl);
    }
}

const PLACEHOLDER_VISION_RESPONSES = new Set([
    'no description.',
    'no description',
    'ai backend not configured for vision.',
    'ai backend not configured for vision',
]);

/**
 * Validates that an AI Vision response contains a concrete scene description
 * rather than an empty string or legacy placeholder fallback.
 */
export function validateVisionAnalysisOutput(rawText: string | null | undefined): string {
    const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
    if (!trimmed || PLACEHOLDER_VISION_RESPONSES.has(trimmed.toLowerCase())) {
        throw new Error(
            'AI could not describe this image. Please try another image or check your AI settings. (画像から情景を解析できませんでした。別の画像またはAI設定を確認してください)'
        );
    }
    return trimmed;
}

export interface VisionAnalysisRun {
    seq: number;
    signal: AbortSignal;
}

export interface VisionAnalysisControllerState {
    seq: number;
    inFlight: boolean;
    visionStatusOwned: boolean;
}

export interface VisionAnalysisController {
    begin: () => VisionAnalysisRun;
    isCurrent: (seq: number) => boolean;
    complete: (seq: number) => boolean;
    fail: (seq: number) => boolean;
    cancel: (options?: { resetStatus?: (status: string) => void }) => boolean;
    clearError: (setStatus?: (status: string) => void) => boolean;
    markStatusExternal: () => void;
    getState: () => VisionAnalysisControllerState;
}

/**
 * Pure state machine managing in-flight Vision analysis cancellation (`AbortController`),
 * monotonic sequence guards against stale completions/errors, and status ownership so
 * clearing a Vision error never clobbers external `⏰` standby or `📱` mobile-wake statuses.
 */
export function createVisionAnalysisController(): VisionAnalysisController {
    let seq = 0;
    let activeController: AbortController | null = null;
    let inFlight = false;
    let visionStatusOwned = false;

    const isCurrent = (runSeq: number): boolean => {
        return inFlight && runSeq === seq && !(activeController?.signal.aborted ?? true);
    };

    const begin = (): VisionAnalysisRun => {
        if (activeController) {
            activeController.abort();
        }
        seq += 1;
        activeController = new AbortController();
        inFlight = true;
        visionStatusOwned = true;
        return {
            seq,
            signal: activeController.signal,
        };
    };

    const complete = (runSeq: number): boolean => {
        if (!isCurrent(runSeq)) {
            return false;
        }
        inFlight = false;
        activeController = null;
        visionStatusOwned = false;
        return true;
    };

    const fail = (runSeq: number): boolean => {
        if (!isCurrent(runSeq)) {
            return false;
        }
        inFlight = false;
        activeController = null;
        visionStatusOwned = true;
        return true;
    };

    const cancel = (options?: { resetStatus?: (status: string) => void }): boolean => {
        const wasInFlight = inFlight;
        seq += 1;
        inFlight = false;
        if (activeController) {
            const ctrl = activeController;
            activeController = null;
            ctrl.abort();
        }
        if (wasInFlight && visionStatusOwned) {
            visionStatusOwned = false;
            options?.resetStatus?.('Ready');
        }
        return wasInFlight;
    };

    const clearError = (setStatus?: (status: string) => void): boolean => {
        if (!visionStatusOwned || inFlight) {
            return false;
        }
        visionStatusOwned = false;
        setStatus?.('Ready');
        return true;
    };

    const markStatusExternal = (): void => {
        if (!inFlight) {
            visionStatusOwned = false;
        }
    };

    const getState = (): VisionAnalysisControllerState => ({
        seq,
        inFlight,
        visionStatusOwned,
    });

    return {
        begin,
        isCurrent,
        complete,
        fail,
        cancel,
        clearError,
        markStatusExternal,
        getState,
    };
}

/**
 * Releases Vision status ownership when an external subsystem (e.g. DJCore standby
 * or mobile wake) transitions `status` away from Vision-owned strings.
 */
export function syncVisionControllerWithExternalStatus(
    controller: Pick<VisionAnalysisController, 'markStatusExternal'>,
    status?: string
): boolean {
    if (status === undefined) {
        return false;
    }
    if (status !== VISION_ANALYZING_STATUS && status !== VISION_ERROR_STATUS) {
        controller.markStatusExternal();
        return true;
    }
    return false;
}
