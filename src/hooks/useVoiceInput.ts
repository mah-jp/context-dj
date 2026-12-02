import { useState, useRef, useCallback, useEffect } from 'react';
import { STORAGE_KEYS, DEFAULTS } from '../lib/constants';
import {
    ISpeechRecognition,
    ISpeechRecognitionConstructor,
    SpeechRecognitionEvent,
} from '../lib/types';
import { getStorageItem } from '../lib/storage';
import { normalizeVoiceLang } from '../lib/settings-sync';

interface UseVoiceInputProps {
    onResult: (text: string) => void;
    onError?: (msg: string) => void;
}

export interface VoiceInputControllerOptions {
    onListeningChange: (listening: boolean) => void;
    onResult: (text: string) => void;
    onError?: (msg: string) => void;
    getSpeechRecognitionCtor?: () => ISpeechRecognitionConstructor | undefined;
}

export function classifySpeechRecognitionError(errorCode?: string): string | null {
    if (!errorCode || errorCode === 'no-speech' || errorCode === 'aborted') {
        return null;
    }
    if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') {
        return 'Microphone access was denied. Please allow microphone permission in your browser settings. (マイクへのアクセスが拒否されました。ブラウザの権限設定を確認してください)';
    }
    if (errorCode === 'audio-capture') {
        return 'No microphone was found. Please check your audio input device. (マイクが見つかりません。音声入力デバイスを確認してください)';
    }
    if (errorCode === 'network') {
        return 'Network error occurred during voice recognition. (音声認識中にネットワークエラーが発生しました)';
    }
    if (errorCode === 'language-not-supported') {
        return 'Selected voice input language is not supported by this browser. (選択された音声認識言語はこのブラウザでサポートされていません)';
    }
    return `Voice recognition error (${errorCode}). (音声認識エラーが発生しました: ${errorCode})`;
}

/**
 * Formats a concrete bilingual error message when `SpeechRecognition.start()` throws synchronously.
 */
export function formatVoiceStartError(err: unknown): string {
    const detail = err instanceof Error ? err.message.trim() : String(err ?? '').trim();
    if (!detail) {
        return 'Failed to start voice input. Please try again. (音声入力の開始に失敗しました)';
    }
    return `Failed to start voice input: ${detail}. Please try again. (音声入力の開始に失敗しました: ${detail})`;
}

/**
 * Pure controller managing `SpeechRecognition` lifecycle, including guarding rapid
 * double-taps before `onstart` fires so overlapping sessions never leak or race.
 */
export function createVoiceInputController({
    onListeningChange,
    onResult,
    onError,
    getSpeechRecognitionCtor,
}: VoiceInputControllerOptions) {
    let activeRecognition: ISpeechRecognition | null = null;
    let isListening = false;

    const abortInstance = (target: ISpeechRecognition) => {
        target.onstart = null;
        target.onresult = null;
        target.onerror = null;
        target.onend = null;
        try {
            target.abort();
        } catch {
            try {
                target.stop();
            } catch {
                // Ignore cleanup errors
            }
        }
    };

    const stopListening = (options?: { abort?: boolean }) => {
        if (activeRecognition) {
            const target = activeRecognition;
            activeRecognition = null;
            if (options?.abort) {
                abortInstance(target);
            } else {
                try {
                    target.stop();
                } catch {
                    try {
                        target.abort();
                    } catch {
                        // Ignore cleanup errors
                    }
                }
            }
        }
        isListening = false;
        onListeningChange(false);
    };

    const toggleListening = () => {
        if (isListening) {
            stopListening();
            return;
        }

        // Guard rapid double-tap before `onstart` fires: perform clean toggle-off and return immediately
        if (activeRecognition) {
            stopListening({ abort: true });
            return;
        }

        const SpeechRecognitionCtor =
            getSpeechRecognitionCtor?.() ??
            (typeof window !== 'undefined'
                ? window.SpeechRecognition || window.webkitSpeechRecognition
                : undefined);

        if (!SpeechRecognitionCtor) {
            if (typeof window !== 'undefined' || getSpeechRecognitionCtor) {
                onError?.(
                    'Voice input is not supported in this browser. Try Chrome, Edge, or Safari. (このブラウザは音声入力に対応していません)'
                );
            }
            return;
        }

        const recognition = new SpeechRecognitionCtor();
        const savedLang = getStorageItem(STORAGE_KEYS.VOICE_INPUT_LANG, '');
        const browserLang = typeof navigator !== 'undefined' ? navigator.language : '';
        recognition.lang = normalizeVoiceLang(savedLang || browserLang || DEFAULTS.VOICE_LANG);
        recognition.interimResults = true;
        recognition.continuous = false; // Stop after one sentence/pause

        recognition.onstart = () => {
            if (activeRecognition !== recognition) return;
            isListening = true;
            onListeningChange(true);
        };

        recognition.onresult = (event: SpeechRecognitionEvent) => {
            if (activeRecognition !== recognition) return;
            const transcript = Array.from(event.results)
                .map((result) => result[0].transcript)
                .join('');
            onResult(transcript);
        };

        recognition.onerror = (event: Event & { error?: string }) => {
            if (activeRecognition !== recognition) return;
            console.error('[VoiceInput Error]', event.error);
            activeRecognition = null;
            isListening = false;
            onListeningChange(false);
            const message = classifySpeechRecognitionError(event.error);
            if (message) {
                onError?.(message);
            }
        };

        recognition.onend = () => {
            if (activeRecognition !== recognition) return;
            activeRecognition = null;
            isListening = false;
            onListeningChange(false);
        };

        activeRecognition = recognition;
        try {
            recognition.start();
        } catch (err) {
            console.error('[VoiceInput Start Error]', err);
            if (activeRecognition === recognition) {
                activeRecognition = null;
            }
            isListening = false;
            onListeningChange(false);
            onError?.(formatVoiceStartError(err));
        }
    };

    const dispose = () => {
        if (activeRecognition) {
            const target = activeRecognition;
            activeRecognition = null;
            abortInstance(target);
        }
        isListening = false;
    };

    const hasActiveInstance = () => Boolean(activeRecognition);

    return {
        toggleListening,
        stopListening,
        dispose,
        hasActiveInstance,
    };
}

export function useVoiceInput({ onResult, onError }: UseVoiceInputProps) {
    const [isListening, setIsListening] = useState(false);
    const onResultRef = useRef(onResult);
    const onErrorRef = useRef(onError);
    const controllerRef = useRef<ReturnType<typeof createVoiceInputController> | null>(null);

    useEffect(() => {
        onResultRef.current = onResult;
        onErrorRef.current = onError;
    }, [onResult, onError]);

    const getController = useCallback(() => {
        if (!controllerRef.current) {
            controllerRef.current = createVoiceInputController({
                onListeningChange: setIsListening,
                onResult: (text) => onResultRef.current(text),
                onError: (msg) => onErrorRef.current?.(msg),
            });
        }
        return controllerRef.current;
    }, []);

    useEffect(() => {
        return () => {
            controllerRef.current?.dispose();
            controllerRef.current = null;
        };
    }, []);

    const stopListening = useCallback(
        (options?: { abort?: boolean }) => {
            getController().stopListening(options);
        },
        [getController]
    );

    const toggleListening = useCallback(() => {
        getController().toggleListening();
    }, [getController]);

    return {
        isListening,
        toggleListening,
        stopListening,
    };
}
