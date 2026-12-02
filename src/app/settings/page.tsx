'use client';

import { useState, useEffect, useRef, useSyncExternalStore, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import styles from './page.module.css';
import { SpotifyAuth } from '../../lib/spotify-auth';
import { STORAGE_KEYS, DEFAULT_MODELS } from '../../lib/constants';
import {
    GEMINI_DEFAULT_MODEL,
    GEMINI_MODEL_PRESETS,
    getModelImageSupport,
    migrateGeminiModelName,
} from '../../lib/ai-models';
import { AIProvider } from '../../lib/types';
import { removeStorageItem, setStorageItem } from '../../lib/storage';
import {
    SERVER_DEFAULT_SETTINGS_FORM,
    SettingsFormState,
    applySettingsStorageEvent,
    hasStoredSpotifyTokens,
    hasUnsavedSettingsChanges,
    persistSettingsFormState,
    readSettingsFormStateFromStorage,
    subscribeSpotifySessionStore,
} from '../../lib/settings-sync';
import { useIsHydrated } from '../../hooks/useIsHydrated';
import { usePlayerActions } from '../../context/PlayerContext';
import PrivacyNotice from '../../components/PrivacyNotice';
import { ArrowLeft, Github } from 'lucide-react';

const subscribeNoop = () => () => {};
const getClientRedirectUri = () => SpotifyAuth.getRedirectUri();
const getServerSpotifyTokens = () => false;

interface ConfirmDialogState {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    destructive?: boolean;
    onConfirm: () => void;
}

export default function Settings() {
    const router = useRouter();
    const { reloadConfig, authorized } = usePlayerActions();
    const hasStoredSpotifySession = useSyncExternalStore(
        subscribeSpotifySessionStore,
        hasStoredSpotifyTokens,
        getServerSpotifyTokens
    );
    const isSpotifyConnected = authorized || hasStoredSpotifySession;

    const isHydrated = useIsHydrated();
    const [savedForm, setSavedForm] = useState<SettingsFormState>(() => readSettingsFormStateFromStorage());
    const [form, setForm] = useState<SettingsFormState>(() => savedForm);
    const displayForm = isHydrated ? form : SERVER_DEFAULT_SETTINGS_FORM;
    const {
        spotifyClientId,
        openAiKey,
        openAiModel,
        geminiKey,
        geminiModel,
        migratedGeminiModelFrom,
        aiProvider,
        personalPref,
        prefHistory,
        voiceLang,
        backgroundKeepAlive,
        aiFilteringEnabled,
    } = displayForm;

    const [isCustomModelMode, setIsCustomModelMode] = useState(false);

    const trimmedGeminiModel = geminiModel.trim();
    const matchedGeminiPreset = GEMINI_MODEL_PRESETS.find((preset) => preset.id === trimmedGeminiModel);
    const geminiPresetSelectValue =
        isCustomModelMode || !matchedGeminiPreset ? '__custom__' : matchedGeminiPreset.id;
    const activeModel = aiProvider === 'gemini' ? geminiModel : openAiModel;
    const activeModelImageSupport = getModelImageSupport(aiProvider, activeModel);
    const hasUnsavedChanges = isHydrated && hasUnsavedSettingsChanges(savedForm, form);

    const setSpotifyClientId = (v: string) => setForm(prev => ({ ...prev, spotifyClientId: v }));
    const setOpenAiKey = (v: string) => setForm(prev => ({ ...prev, openAiKey: v }));
    const setOpenAiModel = (v: string) => setForm(prev => ({ ...prev, openAiModel: v }));
    const setGeminiKey = (v: string) => setForm(prev => ({ ...prev, geminiKey: v }));
    const setGeminiModel = (v: string) =>
        setForm(prev => {
            const next: SettingsFormState = { ...prev, geminiModel: v };
            delete next.migratedGeminiModelFrom;
            return next;
        });
    const setAiProvider = (v: AIProvider) => setForm(prev => ({ ...prev, aiProvider: v }));
    const setPersonalPref = (v: string) => setForm(prev => ({ ...prev, personalPref: v }));
    const setPrefHistory = (v: string[]) => setForm(prev => ({ ...prev, prefHistory: v }));
    const setVoiceLang = (v: string) => setForm(prev => ({ ...prev, voiceLang: v }));
    const setBackgroundKeepAlive = (v: boolean) => setForm(prev => ({ ...prev, backgroundKeepAlive: v }));
    const setAiFilteringEnabled = (v: boolean) => setForm(prev => ({ ...prev, aiFilteringEnabled: v }));

    const [status, setStatus] = useState('');
    const [validationWarning, setValidationWarning] = useState<string | null>(null);
    const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
    const redirectUri = useSyncExternalStore(subscribeNoop, getClientRedirectUri, () => '');
    const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const prefGroupRef = useRef<HTMLDivElement>(null);
    const customGeminiInputRef = useRef<HTMLInputElement>(null);
    const confirmCancelBtnRef = useRef<HTMLButtonElement>(null);
    const confirmProceedBtnRef = useRef<HTMLButtonElement>(null);
    const confirmTriggerRef = useRef<HTMLElement | null>(null);
    const persistedMigrationRef = useRef<string | null>(null);
    const [showPrefHistory, setShowPrefHistory] = useState(false);

    const openConfirmDialog = (dialog: ConfirmDialogState) => {
        confirmTriggerRef.current =
            typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
        setConfirmDialog(dialog);
    };

    const closeConfirmDialog = useCallback((options?: { restoreFocus?: boolean }) => {
        setConfirmDialog(null);
        if (options?.restoreFocus !== false) {
            const trigger = confirmTriggerRef.current;
            confirmTriggerRef.current = null;
            if (trigger && typeof trigger.focus === 'function') {
                requestAnimationFrame(() => trigger.focus());
            }
        } else {
            confirmTriggerRef.current = null;
        }
    }, []);

    // Auto-persist legacy Gemini model migration once after mount/detection without writing keystrokes before Save
    useEffect(() => {
        const migratedFrom = form.migratedGeminiModelFrom;
        if (!migratedFrom || persistedMigrationRef.current === migratedFrom) {
            return;
        }
        persistedMigrationRef.current = migratedFrom;
        const migratedModel = migrateGeminiModelName(migratedFrom).model;
        setStorageItem(STORAGE_KEYS.GEMINI_MODEL, migratedModel);
        setSavedForm((prev) => ({ ...prev, geminiModel: migratedModel }));
    }, [form.migratedGeminiModelFrom]);

    // Synchronize settings form state when another browser tab updates or clears localStorage
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
            return;
        }
        const handleStorage = (e: StorageEvent) => {
            setForm(prev => applySettingsStorageEvent(prev, e.key));
            setSavedForm(prev => applySettingsStorageEvent(prev, e.key));
            if (e.key === null || e.key === STORAGE_KEYS.GEMINI_MODEL) {
                setIsCustomModelMode(false);
            }
        };
        window.addEventListener('storage', handleStorage);
        return () => {
            window.removeEventListener('storage', handleStorage);
        };
    }, []);

    // Manage focus, Escape dismissal, and Tab containment for the confirmation alertdialog
    useEffect(() => {
        if (!confirmDialog) return;
        confirmCancelBtnRef.current?.focus();

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                closeConfirmDialog({ restoreFocus: true });
                return;
            }
            if (e.key === 'Tab') {
                const cancelBtn = confirmCancelBtnRef.current;
                const proceedBtn = confirmProceedBtnRef.current;
                if (!cancelBtn || !proceedBtn) return;
                e.preventDefault();
                const active = document.activeElement;
                if (active === cancelBtn) {
                    proceedBtn.focus();
                } else {
                    cancelBtn.focus();
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [confirmDialog, closeConfirmDialog]);

    const showStatusMessage = (msg: string) => {
        setStatus(msg);
        if (statusTimerRef.current) {
            clearTimeout(statusTimerRef.current);
        }
        statusTimerRef.current = setTimeout(() => {
            setStatus('');
            statusTimerRef.current = null;
        }, 3000);
    };

    useEffect(() => {
        return () => {
            if (statusTimerRef.current) {
                clearTimeout(statusTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (!showPrefHistory) return;
        const handleOutsideClick = (e: MouseEvent) => {
            if (prefGroupRef.current && !prefGroupRef.current.contains(e.target as Node)) {
                setShowPrefHistory(false);
            }
        };
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setShowPrefHistory(false);
            }
        };
        document.addEventListener('mousedown', handleOutsideClick);
        window.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('mousedown', handleOutsideClick);
            window.removeEventListener('keydown', handleEscape);
        };
    }, [showPrefHistory]);

    const handleSave = () => {
        const nextForm = persistSettingsFormState(form);
        setForm(nextForm);
        setSavedForm(nextForm);
        setIsCustomModelMode(!GEMINI_MODEL_PRESETS.some((preset) => preset.id === nextForm.geminiModel));
        reloadConfig();

        const missingFields: string[] = [];
        if (!nextForm.spotifyClientId) {
            missingFields.push('Spotify Client ID');
        }
        if (nextForm.aiProvider === 'openai' && !nextForm.openAiKey) {
            missingFields.push('OpenAI API Key');
        } else if (nextForm.aiProvider === 'gemini' && !nextForm.geminiKey) {
            missingFields.push('Google Gemini API Key');
        }

        if (missingFields.length > 0) {
            setValidationWarning(
                `Setup incomplete: missing ${missingFields.join(' & ')}. Playback and AI curation require these fields. (設定を保存しましたが、${missingFields.join('・')} が未入力のため再生・AI選曲機能は利用できません)`
            );
            showStatusMessage('Saved with missing required fields. (設定を保存しました：未入力の必須項目があります)');
        } else {
            setValidationWarning(null);
            showStatusMessage('Settings saved! (設定を保存しました)');
        }
    };

    const handleLogout = () => {
        if (!isSpotifyConnected) return;
        openConfirmDialog({
            title: 'Disconnect Spotify Session (Spotifyログアウト)',
            message: 'Are you sure you want to log out from Spotify?\n(Spotifyからログアウトしますか？)',
            cancelLabel: 'Cancel (キャンセル)',
            confirmLabel: 'Disconnect (切断する)',
            destructive: true,
            onConfirm: () => {
                closeConfirmDialog({ restoreFocus: true });
                SpotifyAuth.logout();
                reloadConfig();
                showStatusMessage('Logged out from Spotify. (ログアウトしました)');
            },
        });
    };

    const handleBackNavigation = (e: React.MouseEvent<HTMLAnchorElement>) => {
        if (!hasUnsavedChanges) return;
        e.preventDefault();
        openConfirmDialog({
            title: 'Unsaved Changes (未保存の変更)',
            message: 'You have unsaved configuration changes. Leave Settings without saving?\n(未保存の設定変更があります。保存せずに戻りますか？)',
            cancelLabel: 'Stay (編集を続ける)',
            confirmLabel: 'Leave without Saving (保存せず戻る)',
            destructive: true,
            onConfirm: () => {
                closeConfirmDialog({ restoreFocus: false });
                router.push('/');
            },
        });
    };

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <Link href="/" onClick={handleBackNavigation} className={styles.backLink}>
                    <ArrowLeft size={20} aria-hidden="true" />
                    Back
                </Link>
                <h1 className={styles.title}>Settings</h1>
                <a
                    href="https://github.com/mah-jp/context-dj"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.githubLink}
                >
                    <Github size={16} aria-hidden="true" />
                    <span>View Source on GitHub</span>
                </a>
            </header>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>Spotify Configuration</h2>
                <div className={styles.inputGroup}>
                    <label htmlFor="spotify-client-id" className={styles.label}>
                        Client ID
                        <span className={styles.subLabel}>クライアントID</span>
                    </label>
                    <input
                        id="spotify-client-id"
                        type="text"
                        className={styles.input}
                        value={spotifyClientId}
                        onChange={(e) => setSpotifyClientId(e.target.value)}
                        placeholder="Your Spotify App Client ID"
                    />
                    <p className={styles.description}>
                        Required for playback. Create an app at <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer" className={styles.primaryLink}>developer.spotify.com</a><br />
                        <span className={styles.subDescription}>音楽再生に必要です。公式サイトでアプリを作成しIDを取得してください。</span>
                        {redirectUri && (
                            <>
                                <br />
                                <span className={styles.subDescription}>
                                    Redirect URI: <code className={styles.redirectUriCode}>{redirectUri}</code>
                                </span>
                            </>
                        )}
                    </p>
                    <button
                        type="button"
                        onClick={handleLogout}
                        disabled={!isSpotifyConnected}
                        className={styles.disconnectBtn}
                    >
                        {isSpotifyConnected ? (
                            <>Disconnect Spotify Session <span style={{ fontSize: '0.8em' }}>(切断)</span></>
                        ) : (
                            <>Spotify Not Connected <span style={{ fontSize: '0.8em' }}>(未接続)</span></>
                        )}
                    </button>
                </div>
            </div>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>AI Configuration</h2>

                <PrivacyNotice />

                <div className={styles.inputGroup}>
                    <span id="ai-provider-group-label" className={styles.label}>
                        Select AI Provider
                        <span className={styles.subLabel}>AIプロバイダーの選択</span>
                    </span>
                    <div className={styles.radioGroup} role="radiogroup" aria-labelledby="ai-provider-group-label">
                        <label htmlFor="ai-provider-openai" className={styles.radioLabel}>
                            <input
                                id="ai-provider-openai"
                                type="radio"
                                name="aiProvider"
                                value="openai"
                                checked={aiProvider === 'openai'}
                                onChange={() => setAiProvider('openai')}
                                className={styles.radioInput}
                            />
                            OpenAI
                        </label>
                        <label htmlFor="ai-provider-gemini" className={styles.radioLabel}>
                            <input
                                id="ai-provider-gemini"
                                type="radio"
                                name="aiProvider"
                                value="gemini"
                                checked={aiProvider === 'gemini'}
                                onChange={() => setAiProvider('gemini')}
                                className={styles.radioInput}
                            />
                            Google Gemini
                        </label>
                    </div>
                </div>

                {aiProvider === 'openai' && (
                    <>
                        <div className={styles.inputGroup}>
                            <label htmlFor="openai-api-key" className={styles.label}>
                                OpenAI API Key
                                <span className={styles.subLabel}>OpenAI APIキー</span>
                            </label>
                            <input
                                id="openai-api-key"
                                type="password"
                                className={styles.input}
                                value={openAiKey}
                                onChange={(e) => setOpenAiKey(e.target.value)}
                                placeholder="sk-..."
                            />
                            <p className={styles.description}>
                                Create an API Key at <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer" className={styles.primaryLink}>platform.openai.com</a><br />
                                <span className={styles.subDescription}>上記サイトでAPIキーを作成してください。</span>
                            </p>
                        </div>
                        <div className={styles.inputGroup}>
                            <label htmlFor="openai-model-input" className={styles.label}>
                                OpenAI Model Name
                                <span className={styles.subLabel}>モデル名 (任意)</span>
                            </label>
                            <input
                                id="openai-model-input"
                                type="text"
                                className={styles.input}
                                value={openAiModel}
                                onChange={(e) => setOpenAiModel(e.target.value)}
                                placeholder={DEFAULT_MODELS.OPENAI}
                            />
                            {!activeModelImageSupport.supported && (
                                <div role="status" className={styles.modelVisionWarning}>
                                    <strong>Camera / Image Input Unsupported (画像解析非対応モデル):</strong>{' '}
                                    {activeModelImageSupport.reasonEn}
                                    {activeModelImageSupport.reasonJa && (
                                        <>
                                            <br />
                                            <span>{activeModelImageSupport.reasonJa}</span>
                                        </>
                                    )}
                                </div>
                            )}
                            <p className={styles.description}>
                                Optional. Default: {DEFAULT_MODELS.OPENAI}.<br />
                                <span className={styles.subDescription}>指定がない場合は {DEFAULT_MODELS.OPENAI} が使用されます。</span>
                            </p>
                        </div>
                    </>
                )}

                {aiProvider === 'gemini' && (
                    <>
                        <div className={styles.inputGroup}>
                            <label htmlFor="gemini-api-key" className={styles.label}>
                                Google Gemini API Key
                                <span className={styles.subLabel}>Google Gemini APIキー</span>
                            </label>
                            <input
                                id="gemini-api-key"
                                type="password"
                                className={styles.input}
                                value={geminiKey}
                                onChange={(e) => setGeminiKey(e.target.value)}
                                placeholder="AIza..."
                            />
                            <p className={styles.description}>
                                Create an API Key at <a href="https://aistudio.google.com/app/api-keys" target="_blank" rel="noopener noreferrer" className={styles.primaryLink}>aistudio.google.com</a><br />
                                <span className={styles.subDescription}>上記サイトでAPIキーを作成してください。</span>
                            </p>
                        </div>
                        <div className={styles.inputGroup}>
                            <label htmlFor="gemini-model-preset" className={styles.label}>
                                Gemini Model Preset
                                <span className={styles.subLabel}>Geminiモデルプリセット (推奨: Gemini 4)</span>
                            </label>
                            <select
                                id="gemini-model-preset"
                                className={`${styles.input} ${styles.selectInput}`}
                                value={geminiPresetSelectValue}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === '__custom__') {
                                        setIsCustomModelMode(true);
                                        customGeminiInputRef.current?.focus();
                                        return;
                                    }
                                    setIsCustomModelMode(false);
                                    setGeminiModel(val);
                                }}
                            >
                                {GEMINI_MODEL_PRESETS.map((preset) => (
                                    <option key={preset.id} value={preset.id}>
                                        {preset.label} ({preset.id})
                                    </option>
                                ))}
                                <option value="__custom__">Custom Model ID (カスタムモデル名を指定)</option>
                            </select>
                            {matchedGeminiPreset && !isCustomModelMode && (
                                <p className={styles.description}>
                                    {matchedGeminiPreset.descriptionEn}<br />
                                    <span className={styles.subDescription}>{matchedGeminiPreset.descriptionJa}</span>
                                </p>
                            )}
                        </div>
                        <div className={styles.inputGroup}>
                            <label htmlFor="gemini-model-input" className={styles.label}>
                                Gemini Model Name
                                <span className={styles.subLabel}>モデル名 (任意 / カスタム指定)</span>
                            </label>
                            <input
                                ref={customGeminiInputRef}
                                id="gemini-model-input"
                                type="text"
                                className={styles.input}
                                value={geminiModel}
                                onChange={(e) => {
                                    const nextVal = e.target.value;
                                    setGeminiModel(nextVal);
                                    const matchesPreset = GEMINI_MODEL_PRESETS.some(
                                        (preset) => preset.id === nextVal.trim()
                                    );
                                    setIsCustomModelMode(!matchesPreset);
                                }}
                                placeholder={GEMINI_DEFAULT_MODEL}
                            />
                            {migratedGeminiModelFrom && (
                                <div role="status" className={styles.migrationNotice}>
                                    Legacy model <code>{migratedGeminiModelFrom}</code> is deprecated/retired and was automatically upgraded to <code>{geminiModel}</code>.<br />
                                    <span>旧モデル「{migratedGeminiModelFrom}」は廃止・非推奨のため、最新の「{geminiModel}」へ自動移行しました。</span>
                                </div>
                            )}
                            {!activeModelImageSupport.supported && (
                                <div role="status" className={styles.modelVisionWarning}>
                                    <strong>Camera / Image Input Unsupported (画像解析非対応モデル):</strong>{' '}
                                    {activeModelImageSupport.reasonEn}
                                    {activeModelImageSupport.reasonJa && (
                                        <>
                                            <br />
                                            <span>{activeModelImageSupport.reasonJa}</span>
                                        </>
                                    )}
                                </div>
                            )}
                            <p className={styles.description}>
                                Optional. Default: {GEMINI_DEFAULT_MODEL}. See <a href="https://ai.google.dev/gemini-api/docs/models" target="_blank" rel="noopener noreferrer" className={styles.primaryLink}>Gemini Models</a>.<br />
                                <span className={styles.subDescription}>指定がない場合は {GEMINI_DEFAULT_MODEL} が使用されます。</span>
                            </p>
                        </div>
                    </>
                )}
            </div>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>Voice Input Settings</h2>
                <div className={styles.inputGroup}>
                    <label htmlFor="voice-lang-select" className={styles.label}>
                        Recognition Language
                        <span className={styles.subLabel}>音声認識の言語</span>
                    </label>
                    <select
                        id="voice-lang-select"
                        className={`${styles.input} ${styles.selectInput}`}
                        value={voiceLang}
                        onChange={(e) => setVoiceLang(e.target.value)}
                    >
                        <option value="ja-JP">Japanese (日本語)</option>
                        <option value="en-US">English (US)</option>
                        <option value="en-GB">English (UK)</option>
                        <option value="es-ES">Spanish (Español)</option>
                        <option value="fr-FR">French (Français)</option>
                        <option value="de-DE">German (Deutsch)</option>
                        <option value="ko-KR">Korean (한국어)</option>
                        <option value="zh-CN">Chinese (Simplified) (简体中文)</option>
                    </select>
                    <p className={styles.description}>
                        Select the language for voice input. Default: Browser/OS setting if available, otherwise Japanese.<br />
                        <span className={styles.subDescription}>音声入力で使用する言語を選択してください。</span>
                    </p>
                </div>
            </div>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>
                    Personal Preferences
                    <span className={styles.sectionSubTitle}>個人の好み・設定 (Personal Preferences)</span>
                </h2>
                <div ref={prefGroupRef} className={styles.inputGroup}>
                    <div className={styles.labelRow}>
                        <label htmlFor="personal-pref-input" className={styles.label} style={{ marginBottom: 0 }}>
                            Universal Style Instructions
                            <span className={styles.subLabel}>共通スタイル指示 (毎回AIへの指示に追加されます)</span>
                        </label>
                        <button
                            type="button"
                            disabled={prefHistory.length === 0}
                            onClick={() => setShowPrefHistory(!showPrefHistory)}
                            className={styles.historyToggleBtn}
                        >
                            History (履歴)
                        </button>
                    </div>

                    {showPrefHistory && prefHistory.length > 0 && (
                        <div className={styles.prefHistoryDropdown}>
                            {prefHistory.map((h, i) => (
                                <button
                                    key={`${h}-${i}`}
                                    type="button"
                                    onClick={() => {
                                        setPersonalPref(h);
                                        setShowPrefHistory(false);
                                    }}
                                    className={styles.prefHistoryItem}
                                >
                                    {h.length > 60 ? `${h.slice(0, 60)}...` : h}
                                </button>
                            ))}
                        </div>
                    )}

                    <textarea
                        id="personal-pref-input"
                        className={`${styles.input} ${styles.textareaInput}`}
                        value={personalPref}
                        onChange={(e) => setPersonalPref(e.target.value)}
                        placeholder="e.g. I generally prefer 90s rock. I love live recordings. / 例: 基本的に90年代ロックが好き。ライブ音源は大好きです。"
                    />
                    <p className={styles.description}>
                        These preferences will be appended to the AI prompt as high-priority instructions for every request.<br />
                        <span className={styles.subDescription}>ここで設定した内容は、AIへのリクエストの際に「最優先の指示」として常に追加されます。</span>
                    </p>
                </div>
            </div>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>
                    Experimental Features
                    <span className={styles.sectionSubTitle}>実験的機能</span>
                </h2>

                <div className={styles.inputGroup}>
                    <label htmlFor="ai-filtering-checkbox" className={styles.checkboxLabel}>
                        <input
                            id="ai-filtering-checkbox"
                            type="checkbox"
                            checked={aiFilteringEnabled}
                            onChange={(e) => setAiFilteringEnabled(e.target.checked)}
                            className={styles.checkboxInput}
                        />
                        <span>
                            AI Filtering / Smart Selection (AIによる選曲フィルタリング)
                        </span>
                    </label>
                    <p className={styles.description}>
                        Uses AI to verify if searched tracks match your request. Improves quality and adds a few seconds of AI curation time.<br />
                        <span className={styles.subDescription}>検索された曲がリクエストに合っているかAIが判定し、無関係な曲を除外します。精度が向上しますが、選曲時に数秒のAI精査時間が発生します。</span>
                    </p>
                </div>
                <div className={styles.inputGroup}>
                    <label htmlFor="background-keepalive-checkbox" className={styles.checkboxLabel}>
                        <input
                            id="background-keepalive-checkbox"
                            type="checkbox"
                            checked={backgroundKeepAlive}
                            onChange={(e) => setBackgroundKeepAlive(e.target.checked)}
                            className={styles.checkboxInput}
                        />
                        <span>
                            Run in Background (Keep Alive)
                        </span>
                    </label>
                    <p className={styles.description}>
                        Plays a silent audio loop to keep the app running when screen is off.
                        <br />
                        <b>Warning:</b> This may stop music playback if you are listening on the <b>same device</b> (due to Audio Focus). Recommended only when controlling a separate device (PC, Alexa, etc).
                        <br />
                        <span className={styles.subDescription}>
                            画面消灯時もアプリを動作させ続けるため、無音の音声をループ再生します。<br />
                            <b>注意:</b> <b>同じ端末</b>で音楽を聴いている場合、再生が止まることがあります (オーディオ権限の競合)。PCやスマートスピーカーを操作する場合にのみ推奨します。
                        </span>
                    </p>
                </div>
            </div>

            <div className={styles.section}>
                <h2 className={styles.sectionTitle}>Data Management</h2>
                <div className={styles.inputGroup}>
                    <p className={styles.description}>
                        Manage your locally stored history data.<br />
                        <span className={styles.subDescription}>ブラウザに保存された履歴データを管理します。</span>
                    </p>
                    <div className={styles.dangerButtonGroup}>
                        <button
                            type="button"
                            onClick={() => {
                                openConfirmDialog({
                                    title: 'Clear Chat History (チャット履歴の削除)',
                                    message: 'Are you sure you want to clear the main chat prompt history?\n(チャット履歴を削除しますか？)',
                                    cancelLabel: 'Cancel (キャンセル)',
                                    confirmLabel: 'Clear (削除する)',
                                    destructive: true,
                                    onConfirm: () => {
                                        closeConfirmDialog({ restoreFocus: true });
                                        removeStorageItem(STORAGE_KEYS.PROMPT_HISTORY);
                                        showStatusMessage('Chat history cleared! (チャット履歴を削除しました)');
                                    },
                                });
                            }}
                            className={styles.dangerBtn}
                        >
                            Clear Chat History<br />
                            <span style={{ fontSize: '0.8em' }}>(チャット履歴削除)</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                openConfirmDialog({
                                    title: 'Clear Preferences History (設定履歴の削除)',
                                    message: 'Are you sure you want to clear your personal preferences history?\n(設定履歴を削除しますか？)',
                                    cancelLabel: 'Cancel (キャンセル)',
                                    confirmLabel: 'Clear (削除する)',
                                    destructive: true,
                                    onConfirm: () => {
                                        closeConfirmDialog({ restoreFocus: true });
                                        removeStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY);
                                        setPrefHistory([]);
                                        setShowPrefHistory(false);
                                        showStatusMessage('Preferences history cleared! (設定履歴を削除しました)');
                                    },
                                });
                            }}
                            className={`${styles.dangerBtn} ${styles.dangerBtnDark}`}
                        >
                            Clear Preferences History<br />
                            <span style={{ fontSize: '0.8em' }}>(設定履歴削除)</span>
                        </button>
                    </div>
                </div>
            </div>

            {validationWarning && (
                <div role="alert" className={styles.validationWarning}>
                    {validationWarning}
                </div>
            )}

            {hasUnsavedChanges && (
                <div role="status" className={styles.unsavedNotice}>
                    You have unsaved changes. Press &ldquo;Save Configuration&rdquo; to apply them. (未保存の変更があります)
                </div>
            )}

            <div className={styles.statusArea}>
                {status && <span>{status}</span>}
            </div>

            <button type="button" className={styles.saveBtn} onClick={handleSave}>
                Save Configuration <span style={{ fontSize: '0.8em', marginLeft: '4px' }}>(保存)</span>
            </button>

            <div className={styles.footerVersion}>
                ContextDJ v{process.env.NEXT_PUBLIC_APP_VERSION}
            </div>

            {confirmDialog && (
                <div
                    className={styles.confirmOverlay}
                    onClick={() => closeConfirmDialog({ restoreFocus: true })}
                >
                    <div
                        role="alertdialog"
                        aria-modal="true"
                        aria-labelledby="settings-confirm-title"
                        aria-describedby="settings-confirm-message"
                        className={styles.confirmDialog}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <h2 id="settings-confirm-title" className={styles.confirmTitle}>
                            {confirmDialog.title}
                        </h2>
                        <p id="settings-confirm-message" className={styles.confirmMessage}>
                            {confirmDialog.message}
                        </p>
                        <div className={styles.confirmActions}>
                            <button
                                ref={confirmCancelBtnRef}
                                type="button"
                                className={styles.confirmCancelBtn}
                                onClick={() => closeConfirmDialog({ restoreFocus: true })}
                            >
                                {confirmDialog.cancelLabel}
                            </button>
                            <button
                                ref={confirmProceedBtnRef}
                                type="button"
                                className={`${styles.confirmProceedBtn} ${confirmDialog.destructive ? styles.confirmDangerBtn : ''}`}
                                onClick={confirmDialog.onConfirm}
                            >
                                {confirmDialog.confirmLabel}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
