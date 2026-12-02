import { useRef, useCallback, useState, useEffect } from 'react';
import { DJCore } from '../lib/dj-core';
import { AIProvider } from '../lib/types';
import { getModelImageSupport } from '../lib/ai-models';
import { formatBilingualErrorMessage } from '../lib/ai-errors';
import {
    MAX_VISION_IMAGE_BYTES,
    VISION_ANALYZING_STATUS,
    VISION_ERROR_STATUS,
    VisionFileValidationResult,
    VisionAnalysisController,
    validateVisionImageFile,
    prepareVisionImagePayload,
    validateVisionAnalysisOutput,
    createVisionAnalysisController,
    syncVisionControllerWithExternalStatus,
} from '../lib/vision-helpers';

export type { VisionFileValidationResult };
export {
    MAX_VISION_IMAGE_BYTES,
    VISION_ANALYZING_STATUS,
    VISION_ERROR_STATUS,
    validateVisionImageFile,
    prepareVisionImagePayload,
    validateVisionAnalysisOutput,
    createVisionAnalysisController,
    syncVisionControllerWithExternalStatus,
};

export interface UseVisionInputProps {
    djCore: DJCore | null;
    aiProvider?: AIProvider;
    aiModel?: string;
    status?: string;
    onPromptGenerated: (prompt: string) => void;
    setStatus: (status: string) => void;
    setToast: (toast: { msg: string; type: 'info' | 'error' | 'success' } | null) => void;
    onError?: (msg: string) => void;
}

export function useVisionInput({
    djCore,
    aiProvider,
    aiModel,
    status,
    onPromptGenerated,
    setStatus,
    setToast,
    onError,
}: UseVisionInputProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const controllerRef = useRef<VisionAnalysisController | null>(null);
    const isMountedRef = useRef(true);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [visionError, setVisionError] = useState<string | null>(null);

    const getController = useCallback((): VisionAnalysisController => {
        if (!controllerRef.current) {
            controllerRef.current = createVisionAnalysisController();
        }
        return controllerRef.current;
    }, []);

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (controllerRef.current) {
            syncVisionControllerWithExternalStatus(controllerRef.current, status);
        }
    }, [status]);

    useEffect(() => {
        if (!djCore || typeof djCore.subscribe !== 'function') {
            return;
        }
        return djCore.subscribe((snapshot) => {
            if (controllerRef.current && !controllerRef.current.getState().inFlight) {
                syncVisionControllerWithExternalStatus(controllerRef.current, snapshot.status);
            }
        });
    }, [djCore]);

    useEffect(() => {
        return () => {
            const cancelled = controllerRef.current?.cancel();
            if (cancelled && isMountedRef.current) {
                setIsAnalyzing(false);
            }
        };
    }, [djCore]);

    const djSummary =
        djCore && typeof djCore.getAIConfigSummary === 'function'
            ? djCore.getAIConfigSummary()
            : null;
    const activeProvider: AIProvider | undefined = djSummary?.provider ?? aiProvider;

    const clearVisionError = useCallback(() => {
        setVisionError(null);
        getController().clearError(setStatus);
    }, [getController, setStatus]);

    const cancelVisionAnalysis = useCallback(() => {
        const cancelled = getController().cancel({
            resetStatus: (nextStatus) => setStatus(nextStatus),
        });
        if (cancelled) {
            setIsAnalyzing(false);
            if (fileInputRef.current) {
                fileInputRef.current.value = '';
            }
        }
    }, [getController, setStatus]);

    const handleCameraClick = useCallback(() => {
        if (getController().getState().inFlight) return;
        fileInputRef.current?.click();
    }, [getController]);

    const handleImageUpload = useCallback(
        async (e: React.ChangeEvent<HTMLInputElement>) => {
            const file = e.target.files?.[0];
            if (!file) return;

            const controller = getController();
            if (controller.getState().inFlight) {
                e.target.value = '';
                return;
            }

            if (!djCore) {
                e.target.value = '';
                controller.clearError(setStatus);
                const msg =
                    'Please log in to Spotify and configure AI settings first. (先にSpotifyログインとAI設定を完了してください)';
                setVisionError(msg);
                setToast({ msg, type: 'error' });
                onError?.(msg);
                return;
            }

            const liveSummary =
                typeof djCore.getAIConfigSummary === 'function'
                    ? djCore.getAIConfigSummary()
                    : null;
            const resolvedProvider = liveSummary?.provider ?? aiProvider;
            const resolvedModel = liveSummary?.model ?? aiModel;

            if (resolvedProvider) {
                const support = getModelImageSupport(resolvedProvider, resolvedModel);
                if (!support.supported) {
                    e.target.value = '';
                    controller.clearError(setStatus);
                    const msg = `${support.reasonEn} (${support.reasonJa})`;
                    setVisionError(msg);
                    setToast({ msg, type: 'error' });
                    onError?.(msg);
                    return;
                }
            }

            const validation = validateVisionImageFile(file, { provider: resolvedProvider });
            if (!validation.ok || !validation.normalizedMimeType) {
                e.target.value = '';
                controller.clearError(setStatus);
                const msg =
                    validation.errorMessage ||
                    'Please select a valid image file. (有効な画像ファイルを選択してください)';
                setVisionError(msg);
                setToast({ msg, type: 'error' });
                onError?.(msg);
                return;
            }

            const { seq, signal } = controller.begin();
            setVisionError(null);
            setIsAnalyzing(true);
            setStatus(VISION_ANALYZING_STATUS);

            try {
                const { base64Data, mimeType } = await prepareVisionImagePayload(
                    file,
                    validation.normalizedMimeType,
                    { provider: resolvedProvider }
                );
                if (!controller.isCurrent(seq) || signal.aborted) {
                    return;
                }

                const rawPrompt = await djCore.analyzeImage(base64Data, mimeType, { signal });
                if (!controller.isCurrent(seq) || signal.aborted) {
                    return;
                }

                const generatedPrompt = validateVisionAnalysisOutput(rawPrompt);
                if (!controller.complete(seq)) {
                    return;
                }

                onPromptGenerated(generatedPrompt);
                setVisionError(null);
                setToast({
                    msg: 'Visual scene description generated! (画像を解釈しました)',
                    type: 'success',
                });
                setStatus('Ready');
            } catch (err: unknown) {
                const isAbortErr =
                    signal.aborted ||
                    (err instanceof Error && err.name === 'AbortError');
                if (isAbortErr || !controller.isCurrent(seq)) {
                    return;
                }

                if (!controller.fail(seq)) {
                    return;
                }

                console.error('Vision Analysis Error:', err);
                const formatted = formatBilingualErrorMessage(
                    err,
                    'Failed to analyze image',
                    '画像の解析に失敗しました'
                );
                setVisionError(formatted);
                setToast({
                    msg: formatted,
                    type: 'error',
                });
                onError?.(formatted);
                setStatus(VISION_ERROR_STATUS);
            } finally {
                if (isMountedRef.current && !controller.getState().inFlight) {
                    setIsAnalyzing(false);
                }
                if (fileInputRef.current) {
                    fileInputRef.current.value = '';
                }
            }
        },
        [aiModel, aiProvider, djCore, getController, onError, onPromptGenerated, setStatus, setToast]
    );

    return {
        fileInputRef,
        isAnalyzing,
        visionError,
        activeProvider,
        clearVisionError,
        cancelVisionAnalysis,
        handleCameraClick,
        handleImageUpload,
    };
}
