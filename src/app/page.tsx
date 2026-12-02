'use client';

import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import styles from './page.module.css';
import { SpotifyAuth } from '../lib/spotify-auth';
import { Send, History, Loader, Settings, Mic, MicOff, Quote, XCircle, CheckCircle, Info, Camera, X } from 'lucide-react';
import { usePlayerPlayback, usePlayerQueueSchedule, usePlayerActions } from '../context/PlayerContext';
import PlayerBar from '../components/PlayerBar';
import ProcessLogViewer from '../components/ProcessLogViewer';
import ScheduleSidebar from '../components/ScheduleSidebar';
import QueueList from '../components/QueueList';
import DynamicBackground from '../components/DynamicBackground';
import { STORAGE_KEYS } from '../lib/constants';
import { ScheduleItem } from '../lib/types';
import { isWaitingForScheduleStart } from '../lib/dj-utils';
import { isDJBusyStatus, formatScheduleRecallText, resolveAIConfigFromStorage } from '../lib/player-helpers';
import { formatBilingualErrorMessage } from '../lib/ai-errors';
import { getStorageItem, setStorageItem, getStoredJSON, setStoredJSON } from '../lib/storage';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { useVisionInput } from '../hooks/useVisionInput';
import { useIsHydrated } from '../hooks/useIsHydrated';
import { useMinuteClock } from '../hooks/useMinuteClock';

export default function Home() {
  const isHydrated = useIsHydrated();
  const {
    status,
    isPlaying,
    currentTrack,
    currentQuery,
    deviceName,
    error,
    mobileWakeRequired,
  } = usePlayerPlayback();

  const {
    schedule,
    setSchedule,
    queue,
    handleRemoveScheduleItem,
  } = usePlayerQueueSchedule();
  const minuteClock = useMinuteClock(schedule.length > 0);

  const {
    djCore,
    authorized,
    aiConfigSummary,
    setStatus,
    needsOnboarding,
    setupStatus,
    clearError,
    startBackgroundKeepAlive,
    syncUIState,
    handlePlayQueueIndex,
  } = usePlayerActions();

  const [inputText, setInputText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputBarRef = useRef<HTMLDivElement>(null);
  const isSubmittingRef = useRef(false);

  const [showHistory, setShowHistory] = useState(false);
  const [showNotesState, setShowNotes] = useState(() => getStorageItem(STORAGE_KEYS.SHOW_NOTES) === 'true');
  const showNotes = isHydrated ? showNotesState : false;
  const [showLogs, setShowLogs] = useState(false);
  const [toast, setToast] = useState<{ msg: string, type: 'info' | 'error' | 'success' } | null>(null);

  const [historyState, setHistory] = useState<string[]>(() => getStoredJSON<string[]>(STORAGE_KEYS.PROMPT_HISTORY, []));
  const history = isHydrated ? historyState : [];
  const [historyIndex, setHistoryIndex] = useState(-1);

  const activeToast = toast || (error ? { msg: error, type: 'error' as const } : null);
  const storedAiConfig = isHydrated ? resolveAIConfigFromStorage() : null;
  const fallbackAiProvider = aiConfigSummary?.provider ?? storedAiConfig?.provider;
  const fallbackAiModel = aiConfigSummary?.model ?? storedAiConfig?.model;

  // Custom Hooks
  const { isListening, toggleListening, stopListening } = useVoiceInput({
    onResult: setInputText,
    onError: (msg) => setToast({ msg, type: 'error' }),
  });

  const {
    fileInputRef,
    isAnalyzing,
    visionError,
    activeProvider,
    clearVisionError,
    cancelVisionAnalysis,
    handleCameraClick,
    handleImageUpload,
  } = useVisionInput({
    djCore,
    aiProvider: fallbackAiProvider,
    aiModel: fallbackAiModel,
    status,
    onPromptGenerated: setInputText,
    setStatus,
    setToast,
  });

  // Derived state for AI/DJ active operations (playback-start transitions never lock prompt inputs)
  const isBusy = isDJBusyStatus(status, {
    isSubmitting,
    isAnalyzingImage: isAnalyzing,
  });
  const isHistoryOpen = showHistory && !isBusy && !isListening;

  // Auto-dismiss local toast (longer duration for error messages)
  useEffect(() => {
    if (!toast) return;
    const duration = toast.type === 'error' ? 6000 : 4000;
    const timer = setTimeout(() => {
      setToast(null);
    }, duration);
    return () => clearTimeout(timer);
  }, [toast]);

  // Auto-dismiss global error (only while visible and not shadowed by a local toast)
  useEffect(() => {
    if (!error || toast) return;
    const timer = setTimeout(() => {
      clearError();
    }, 6000);
    return () => clearTimeout(timer);
  }, [error, toast, clearError]);

  // Dismiss history dropdown on outside click or Escape
  useEffect(() => {
    if (!isHistoryOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (inputBarRef.current && !inputBarRef.current.contains(e.target as Node)) {
        setShowHistory(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [isHistoryOpen]);

  // Sync prompt history & showNotes across browser tabs
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === STORAGE_KEYS.SHOW_NOTES) {
        setShowNotes(getStorageItem(STORAGE_KEYS.SHOW_NOTES) === 'true');
      }
      if (e.key === null || e.key === STORAGE_KEYS.PROMPT_HISTORY) {
        setHistory(getStoredJSON<string[]>(STORAGE_KEYS.PROMPT_HISTORY, []));
        setHistoryIndex(-1);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Autosize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [inputText]);

  const handleLogin = async () => {
    const clientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();
    if (!clientId) {
      setToast({
        msg: 'Please set Spotify Client ID in Settings first. (設定画面でSpotify Client IDを設定してください)',
        type: 'error',
      });
      return;
    }

    if (typeof window !== 'undefined' && !window.crypto?.subtle) {
      setToast({
        msg: 'Spotify login requires Web Crypto (HTTPS or http://127.0.0.1). Please open ContextDJ via HTTPS or http://127.0.0.1. (SpotifyログインにはHTTPSまたは http://127.0.0.1 環境が必要です)',
        type: 'error',
      });
      return;
    }

    try {
      await SpotifyAuth.login(clientId);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      const needsSecureContext = /subtle|digest|secure|crypto/i.test(detail);
      setToast({
        msg: needsSecureContext
          ? `Spotify login failed (${detail}). Please use HTTPS or http://127.0.0.1. (HTTPSまたは http://127.0.0.1 を使用してください)`
          : `Failed to start Spotify login: ${detail} (Spotifyログインの開始に失敗しました)`,
        type: 'error',
      });
    }
  };

  const handleHistorySelect = (text: string) => {
    if (isBusy || isListening) return;
    clearVisionError();
    setInputText(text);
    setShowHistory(false);
  };

  const handleSend = async () => {
    if (!inputText.trim() || !djCore || isBusy || isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setShowHistory(false);
    clearVisionError();
    clearError();
    setToast(null);

    // Abort any active microphone session immediately (detaching late onresult) so mobile OS Audio Focus is free for Spotify
    stopListening({ abort: true });

    // Activate background mode (keep alive)
    startBackgroundKeepAlive();

    // Save to history
    const newHistory = [inputText, ...history.filter(h => h !== inputText)].slice(0, 50);
    setHistory(newHistory);
    setStoredJSON(STORAGE_KEYS.PROMPT_HISTORY, newHistory);
    setHistoryIndex(-1);

    setStatus('🤖 AI is thinking... (AIが考え中...)');
    try {
      const prevSchedule = djCore.getSchedule();
      const prevCurrentQuery = djCore.getDJStatus().currentQuery;
      const wasSessionActive = djCore.isSessionPlaybackActive();
      const personalPref = getStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE, '');
      const schedule = await djCore.createSchedule(inputText, personalPref);

      if (!schedule || schedule.length === 0) {
        setToast({ msg: "AI processed the request but returned no schedule. Try a different prompt.\n(AIがスケジュールを作成できませんでした。別の表現で試してください)", type: 'error' });
        setStatus('⚠️ No schedule created. (作成失敗)');
      } else {
        setInputText('');
        setSchedule(schedule);
        const preserveCurrentPlayback = djCore.shouldPreservePlaybackAfterScheduleChange(
          prevSchedule,
          prevCurrentQuery,
          wasSessionActive
        );
        if (!preserveCurrentPlayback) {
          setStatus('🔎 Curating & preparing tracks... (楽曲を選曲・準備中...)');
        }

        const prevLastError = djCore.getStateSnapshot().lastError;
        // Trigger immediate check & play (or preserve active playback if only future slots changed)
        await djCore.processDJLoop(false, !preserveCurrentPlayback);
        const snapshot = djCore.getStateSnapshot();
        const latestStatus = snapshot.status;
        const activeCurationWarning = latestStatus.startsWith('⏰')
          ? null
          : !preserveCurrentPlayback
            ? snapshot.lastError
            : snapshot.lastError && snapshot.lastError !== prevLastError
              ? snapshot.lastError
              : null;

        if (latestStatus.startsWith('⏰')) {
          setStatus(latestStatus);
          setToast({
            msg: `Scheduled to start at ${schedule[0].start}! Standing by. (${schedule[0].start}開始でスケジュールを予約しました)`,
            type: 'info',
          });
        } else if (djCore.isMobileWakeRequired() || latestStatus.startsWith('📱')) {
          setStatus(latestStatus);
          setToast(
            activeCurationWarning
              ? {
                  msg: `${activeCurationWarning} — 選曲完了！下の「Spotifyを起動して再生」をタップしてください (Tap Wake Spotify & Play)`,
                  type: 'error',
                }
              : {
                  msg: '選曲完了！下の「Spotifyを起動して再生」をタップしてください (Tracks ready — tap Wake Spotify & Play)',
                  type: 'info',
                }
          );
        } else if (latestStatus.startsWith('⚠️')) {
          setStatus(latestStatus);
          setToast({
            msg: latestStatus.replace(/^⚠️\s*/, ''),
            type: 'error',
          });
        } else if (latestStatus.startsWith('⏳')) {
          setStatus(latestStatus);
          if (!activeCurationWarning) {
            setToast({ msg: `Schedule created with ${schedule.length} blocks! (スケジュールを作成しました)`, type: 'success' });
          } else {
            setToast({ msg: activeCurationWarning, type: 'error' });
          }
        } else {
          setStatus('Ready');
          if (!activeCurationWarning) {
            setToast({ msg: `Schedule created with ${schedule.length} blocks! (スケジュールを作成しました)`, type: 'success' });
          } else {
            setToast({ msg: activeCurationWarning, type: 'error' });
          }
        }

        await syncUIState({ forceAll: true });
      }

    } catch (e: unknown) {
      console.error(e);
      const formatted = formatBilingualErrorMessage(
        e,
        'Failed to contact AI',
        'AIとの通信に失敗しました'
      );
      setStatus(`⚠️ ${formatted}`);
      setToast({
        msg: formatted,
        type: 'error',
      });
      // If tracks were already curated into the session before a device/playback error (e.g. 404),
      // sync UI immediately so Track 1 and Up Next are ready for 1-tap Play recovery.
      if (djCore.isSessionPlaybackActive()) {
        void syncUIState({ forceAll: true });
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isBusy) return;
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing) return;
      if (!e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    } else if (e.key === 'ArrowUp') {
      if ((!inputText || historyIndex >= 0) && history.length > 0) {
        e.preventDefault();
        const nextIndex = Math.min(historyIndex + 1, history.length - 1);
        setHistoryIndex(nextIndex);
        setInputText(history[nextIndex]);
      }
    } else if (e.key === 'ArrowDown') {
      if (historyIndex >= 0) { // Only if traversing history
        e.preventDefault();
        if (historyIndex > 0) {
          const nextIndex = historyIndex - 1;
          setHistoryIndex(nextIndex);
          setInputText(history[nextIndex]);
        } else {
          setHistoryIndex(-1);
          setInputText('');
        }
      }
    }
  };

  const handleRecallItem = (item: ScheduleItem) => {
    if (isBusy || isListening) return;
    const text = formatScheduleRecallText(item);
    if (!text) return;

    clearVisionError();
    setInputText(text);

    // Focus and scroll to input
    if (textareaRef.current) {
      textareaRef.current.focus();
      // Smooth scroll if needed (though usually it's in view)
      textareaRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    setToast({ msg: 'Context recalled! You can edit or press Send. (文脈を読み込みました)', type: 'info' });
  };

  return (
    <main className={styles.main}>
      {/* Use the smallest image (last in array) for the blur to massively save CPU/GPU */}
      <DynamicBackground imageUrl={currentTrack?.album?.images?.[currentTrack.album.images.length - 1]?.url} />
      {/* 1. Header & Search Bar */}
      <header className={styles.headerContainer}>
        <div className={styles.titleWrapper}>
          <h1 className={styles.title}>
            <a
              href="https://github.com/mah-jp/context-dj"
              target="_blank"
              rel="noopener noreferrer"
              className={styles.titleLink}
              title="View ContextDJ on GitHub"
            >
              ContextDJ
            </a>
          </h1>
          <span className={styles.versionText} style={{ color: '#a3a3a3', fontWeight: 400 }}>v{process.env.NEXT_PUBLIC_APP_VERSION}</span>
        </div>

        {/* Input Wrapper for columnar layout of Input + Status */}
        <div className={styles.inputColumnWrapper}>

          {/* Input Bar */}
          <div ref={inputBarRef} className={styles.inputBar} style={{ width: '100%', position: 'relative' }}>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleImageUpload}
              accept={
                activeProvider === 'gemini'
                  ? 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif'
                  : 'image/jpeg,image/png,image/webp,image/gif'
              }
              capture="environment"
              aria-hidden="true"
              tabIndex={-1}
              style={{ display: 'none' }}
            />

            {isAnalyzing ? (
              <button
                type="button"
                className={`${styles.iconBtn} ${styles.cancelVisionBtn}`}
                onClick={cancelVisionAnalysis}
                title="Cancel image analysis / 画像解析をキャンセル"
                aria-label="Cancel image analysis"
              >
                <X size={20} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => {
                  setShowHistory(false);
                  handleCameraClick();
                }}
                disabled={!authorized || isBusy}
                title="Camera/Vision Input"
                aria-label="Camera or Image Input"
                style={{ color: 'var(--primary)' }}
              >
                <Camera size={20} aria-hidden="true" />
              </button>
            )}

            {/* Voice Input Button (Moved Left) */}
            <button
              type="button"
              onClick={() => {
                setShowHistory(false);
                toggleListening();
              }}
              disabled={!authorized || (isBusy && !isListening)}
              className={`${styles.iconBtn} ${styles.voiceBtn}`}
              title={isListening ? "Stop Listening" : "Voice Input"}
              aria-label={isListening ? "Stop Voice Input" : "Start Voice Input"}
              style={{
                color: isListening ? '#ef4444' : 'var(--primary)'
              }}
            >
              {isListening ? <MicOff size={20} className={isListening ? styles.pulse : ''} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
            </button>

            <textarea
              ref={textareaRef}
              placeholder={isListening ? "Listening..." : "Hey DJ, play some music for..."}
              aria-label="Music prompt input"
              className={styles.input}
              value={inputText}
              onChange={(e) => {
                clearVisionError();
                setInputText(e.target.value);
                setHistoryIndex(-1);
              }}
              onKeyDown={handleKeyDown}
              onFocus={() => setShowHistory(false)} // Auto hide when typing
              disabled={!authorized || isListening || isBusy}
              rows={1}
            />

            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => setShowHistory(!isHistoryOpen)}
              disabled={!authorized || isBusy || isListening || history.length === 0}
              title="History"
              aria-label="Prompt History"
              style={{ color: isHistoryOpen ? '#ffec3d' : 'var(--primary)' }}
            >
              <History size={20} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={styles.sendBtn}
              onClick={handleSend}
              title="Send Request"
              aria-label="Send Request"
              disabled={!authorized || isBusy || !inputText.trim()}
              style={{ color: 'var(--primary)' }}
            >
              {isBusy ? (
                <Loader size={20} className={styles.spin} aria-hidden="true" />
              ) : (
                <Send size={20} aria-hidden="true" />
              )}
            </button>

            {isHistoryOpen && history.length > 0 && (
              <div className={styles.historyDropdown}>
                {history.map((item, i) => (
                  <button
                    key={`${item}-${i}`}
                    type="button"
                    onClick={() => handleHistorySelect(item)}
                    className={styles.historyItem}
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Status Display - Below Input Bar */}
          {status && status !== 'Ready' && (
            <div className={styles.statusText}>
              {status}
            </div>
          )}

          {/* Persistent, dismissible Vision error banner */}
          {visionError && (
            <div role="alert" className={styles.visionErrorBanner}>
              <XCircle size={18} className={styles.visionErrorIcon} aria-hidden="true" />
              <span className={styles.visionErrorText}>{visionError}</span>
              <button
                type="button"
                onClick={clearVisionError}
                className={styles.visionErrorDismissBtn}
                aria-label="Dismiss image analysis error"
                title="Dismiss error"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <div className={styles.headerRight}>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={() => {
              const next = !showNotes;
              setShowNotes(next);
              setStorageItem(STORAGE_KEYS.SHOW_NOTES, String(next));
            }}
            style={{ color: showNotes ? '#ffec3d' : 'var(--primary)' }}
            title={showNotes ? "Hide DJ Notes / 選曲理由を隠す" : "Show DJ Notes / 選曲理由を表示"}
            aria-label={showNotes ? "Hide DJ Notes" : "Show DJ Notes"}
            aria-pressed={showNotes}
          >
            <Quote size={20} fill={showNotes ? "#ffec3d" : "none"} />
          </button>
          <Link href="/settings" className={styles.settingsLink} aria-label="Settings">
            <Settings size={20} />
          </Link>
        </div>
      </header>

      {/* 2. Main Content Grid */}
      <div className={styles.contentGrid}>
        {/* Left Sidebar: Schedule */}
        <ScheduleSidebar
          schedule={schedule}
          currentQuery={currentQuery}
          now={minuteClock}
          onRemoveItem={handleRemoveScheduleItem}
          onRecallItem={handleRecallItem}
        />

        {/* Main Area: Queue & Strategy */}
        <QueueList
          needsOnboarding={needsOnboarding}
          setupStatus={setupStatus}
          authorized={authorized}
          onLogin={handleLogin}
          deviceName={deviceName}
          currentQuery={currentQuery}
          standbyStartTime={isWaitingForScheduleStart(schedule, minuteClock) ? schedule[0]?.start ?? null : null}
          showLogs={() => setShowLogs(true)}
          queue={queue}
          showNotes={showNotes}
          onSelectTrack={handlePlayQueueIndex}
        />
      </div>

      {/* Log Viewer Modal */}
      {showLogs && (
        <ProcessLogViewer onClose={() => setShowLogs(false)} />
      )}

      {/* Toast Notification */}
      {activeToast && (
        <div
          className={`${styles.toast} ${authorized && mobileWakeRequired && !isPlaying ? styles.toastAboveWakeBanner : ''}`}
          role={activeToast.type === 'error' ? 'alert' : 'status'}
          style={{ borderLeft: `4px solid ${activeToast.type === 'error' ? '#ef4444' : activeToast.type === 'success' ? 'var(--primary)' : '#3b82f6'}` }}
        >
          {activeToast.type === 'error' && <XCircle size={20} color="#ef4444" style={{ flexShrink: 0 }} aria-hidden="true" />}
          {activeToast.type === 'success' && <CheckCircle size={20} color="var(--primary)" style={{ flexShrink: 0 }} aria-hidden="true" />}
          {activeToast.type === 'info' && <Info size={20} color="#3b82f6" style={{ flexShrink: 0 }} aria-hidden="true" />}
          <span className={styles.toastMsg}>{activeToast.msg}</span>
          <button
            type="button"
            className={styles.toastDismissBtn}
            onClick={() => {
              setToast(null);
              clearError();
            }}
            aria-label="Dismiss notification"
            title="Dismiss notification"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 3. Bottom Player Bar */}
      <PlayerBar
        onLogin={handleLogin}
      />
    </main>
  );
}
