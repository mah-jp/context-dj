import { useState, useRef, useEffect } from 'react';
import { usePlayerPlayback, usePlayerActions } from '../context/PlayerContext';
import styles from '../app/page.module.css';
import { Play, Pause, SkipBack, SkipForward, MonitorSpeaker, Share2, Sparkles, Anchor, Smartphone, Loader } from 'lucide-react';
import { STORAGE_KEYS } from '../lib/constants';
import { formatShareText } from '../lib/player-helpers';
import { getStorageItem, setStorageItem } from '../lib/storage';
import { useIsHydrated } from '../hooks/useIsHydrated';

interface PlayerBarProps {
    onLogin: () => void;
}

export default function PlayerBar({ onLogin }: PlayerBarProps) {
    const isHydrated = useIsHydrated();
    const [showAiThoughtState, setShowAiThought] = useState<boolean>(() => {
        const stored = getStorageItem(STORAGE_KEYS.SHOW_AI_THOUGHT, '');
        return stored === '' ? true : stored === 'true';
    });
    const showAiThought = isHydrated ? showAiThoughtState : true;

    const toggleAiThought = () => {
        const newVal = !showAiThought;
        setShowAiThought(newVal);
        setStorageItem(STORAGE_KEYS.SHOW_AI_THOUGHT, String(newVal));
    };

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const handleStorage = (e: StorageEvent) => {
            if (e.key === null || e.key === STORAGE_KEYS.SHOW_AI_THOUGHT) {
                const stored = getStorageItem(STORAGE_KEYS.SHOW_AI_THOUGHT, '');
                setShowAiThought(stored === '' ? true : stored === 'true');
            }
        };
        window.addEventListener('storage', handleStorage);
        return () => window.removeEventListener('storage', handleStorage);
    }, []);

    const {
        status,
        isPlaying,
        isPlayPending,
        currentTrack,
        deviceName,
        devices,
        currentQuery,
        currentThought,
        mobileWakeRequired,
    } = usePlayerPlayback();

    const {
        authorized,
        refreshDevices,
        setDevice,
        handlePrev,
        handleNext,
        handleTogglePlay,
        handleWakeSpotify,
    } = usePlayerActions();


    // Local UI state
    const [showCover, setShowCover] = useState(false);
    const [showDevices, setShowDevices] = useState(false);
    const [shareCopied, setShareCopied] = useState(false);
    const deviceMenuRef = useRef<HTMLDivElement>(null);
    const shareCopiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (shareCopiedTimerRef.current) {
                clearTimeout(shareCopiedTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (!showDevices) return;
        const handleOutsideClick = (e: MouseEvent) => {
            if (deviceMenuRef.current && !deviceMenuRef.current.contains(e.target as Node)) {
                setShowDevices(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setShowDevices(false);
            }
        };
        document.addEventListener('mousedown', handleOutsideClick);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleOutsideClick);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [showDevices]);

    const handleShare = async () => {
        if (!currentTrack) return;

        const shareText = formatShareText(currentTrack, currentQuery);
        const shareUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://contextdj.remoteroom.jp';
        const fullSharePayload = `${shareText}\n${shareUrl}`;

        const openXIntent = () => {
            const textParam = encodeURIComponent(fullSharePayload);
            window.open(`https://x.com/intent/post?text=${textParam}`, '_blank', 'noopener,noreferrer');
        };

        // Check if mobile to decide sharing method
        // On Desktop (macOS/Windows), native share menu is often less useful or hides 'Copy'.
        // We prefer direct X (Twitter) intent on Desktop for better UX.
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

        if (isMobile && typeof navigator.share === 'function') {
            try {
                await navigator.share({
                    title: 'ContextDJ',
                    text: shareText,
                    url: shareUrl,
                });
            } catch (err: unknown) {
                if (err instanceof Error && err.name === 'AbortError') {
                    return;
                }
                console.warn('Share failed, attempting fallback:', err);
                let copied = false;
                if (typeof navigator.clipboard?.writeText === 'function') {
                    try {
                        await navigator.clipboard.writeText(fullSharePayload);
                        copied = true;
                        setShareCopied(true);
                        if (shareCopiedTimerRef.current) {
                            clearTimeout(shareCopiedTimerRef.current);
                        }
                        shareCopiedTimerRef.current = setTimeout(() => {
                            setShareCopied(false);
                            shareCopiedTimerRef.current = null;
                        }, 2000);
                    } catch {
                        copied = false;
                    }
                }
                if (!copied) {
                    openXIntent();
                }
            }
        } else {
            // Desktop or non-supported browsers: Open X (Twitter) Intent directly
            openXIntent();
        }
    };

    return (
        <div className={styles.bottomPlayer}>
            {/* Large Cover Popup */}
            {showCover && currentTrack?.album?.images?.[0]?.url && (
                <div className={styles.largeCoverPopup}>
                    <img
                        src={currentTrack.album.images[0].url}
                        alt="Large Cover"
                        className={styles.largeCoverImg}
                    />
                </div>
            )}
            {/* Mobile Spotify 1-Tap Wake & Play Pill */}
            {authorized && mobileWakeRequired && !isPlaying && (
                <div className={styles.mobileWakeBanner}>
                    <div className={styles.mobileWakeInfo}>
                        <Smartphone size={18} className={styles.mobileWakeIcon} />
                        <div className={styles.mobileWakeTextGroup}>
                            <span className={styles.mobileWakeTitle}>Spotifyがスリープ中です</span>
                            <span className={styles.mobileWakeSub}>
                                バックグラウンド制限を解除して再生を開始します
                            </span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleWakeSpotify}
                        className={styles.mobileWakeBtn}
                        aria-busy={isPlayPending}
                    >
                        {isPlayPending ? (
                            <>
                                <Loader size={14} className={styles.spin} />
                                <span>Spotifyを起動中...</span>
                            </>
                        ) : (
                            <>
                                <Play size={14} fill="currentColor" />
                                <span>Spotifyを起動して再生</span>
                            </>
                        )}
                    </button>
                </div>
            )}
            {/* DJ Insight Pop-up */}
            {showAiThought && !(mobileWakeRequired && !isPlaying) && (currentThought || currentTrack?.selectionReason) && (
                <div
                    className={styles.djInsight}
                    role="button"
                    tabIndex={0}
                    aria-label="Hide DJ Insight"
                    onClick={() => toggleAiThought()}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleAiThought();
                        }
                    }}
                    title="Click to hide insight"
                >
                    <div className={styles.djInsightIcon}>
                        <Sparkles size={20} />
                    </div>
                    <div className={styles.djInsightContent}>
                        <div className={styles.djInsightHeader}>
                            <span>DJ Insight</span>
                            {currentTrack?.vibeTag && (
                                <span className={styles.vibeBadge} style={{ marginLeft: '8px', fontSize: '0.65rem' }}>
                                    {currentTrack.vibeTag}
                                </span>
                            )}
                        </div>
                        {currentThought && <div className={styles.djInsightText}>{currentThought}</div>}
                        {currentTrack?.selectionReason && (
                            <div style={{ marginTop: currentThought ? '6px' : '0', fontSize: '0.8rem', color: '#94a3b8', borderTop: currentThought ? '1px solid rgba(255,255,255,0.1)' : 'none', paddingTop: currentThought ? '6px' : '0', fontStyle: 'italic' }}>
                                <span style={{ color: 'var(--primary)', fontStyle: 'normal', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                    {currentTrack.contextName?.startsWith('Anchor:') && <Anchor size={12} style={{ color: '#38bdf8' }} />}
                                    Now Playing
                                    {currentTrack.contextName?.startsWith('Anchor:') && (
                                        <span style={{ fontSize: '0.65rem', padding: '1px 5px', borderRadius: '3px', background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8', fontWeight: 500 }}>
                                            象徴曲
                                        </span>
                                    )}:
                                </span> {currentTrack.selectionReason}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Left: Now Playing Info */}
            <div className={styles.nowPlaying}>
                {currentTrack ? (
                    <>
                        <div
                            style={{ position: 'relative', cursor: currentTrack.album?.images?.[0]?.url ? 'zoom-in' : 'default' }}
                            onMouseEnter={() => {
                                if (currentTrack.album?.images?.[0]?.url) setShowCover(true);
                            }}
                            onMouseLeave={() => setShowCover(false)}
                        >
                            {currentTrack.album?.images?.[0]?.url ? (
                                <img
                                    src={currentTrack.album.images[0].url}
                                    className={styles.nowPlayingImg}
                                    alt="Now Playing"
                                />
                            ) : (
                                <div className={styles.nowPlayingImg} aria-hidden="true" />
                            )}
                        </div>
                        <div className={styles.nowPlayingText}>
                            {/* Line 1: Track Name + Equalizer */}
                            <div className={styles.nowPlayingTitle}>
                                {currentTrack.external_urls?.spotify ? (
                                    <a href={currentTrack.external_urls.spotify} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px' }} className={styles.hoverUnderline}>
                                        {currentTrack.name}
                                    </a>
                                ) : (
                                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>{currentTrack.name}</span>
                                )}
                                {isPlaying && (
                                    <div className={styles.equalizer}>
                                        <div className={styles.bar}></div>
                                        <div className={styles.bar}></div>
                                        <div className={styles.bar}></div>
                                    </div>
                                )}
                            </div>

                            {/* Line 2: Artist + Vibe Badge */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'nowrap', marginTop: '2px', fontSize: '0.85rem', overflow: 'hidden' }}>
                                {currentTrack.artists?.[0]?.external_urls?.spotify ? (
                                    <a href={currentTrack.artists[0].external_urls.spotify} target="_blank" rel="noopener noreferrer" style={{ color: '#aaa', textDecoration: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 0 }} className={styles.hoverUnderline}>
                                        {(currentTrack.artists || []).map(a => a.name).join(', ')}
                                    </a>
                                ) : (
                                    <span style={{ color: '#aaa', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 0 }}>
                                        {(currentTrack.artists || []).map(a => a.name).join(', ')}
                                    </span>
                                )}
                                {currentTrack.vibeTag && (
                                    <span
                                        className={styles.vibeBadge}
                                        title={currentTrack.selectionReason ? `【選曲理由】${currentTrack.selectionReason}` : currentTrack.vibeTag}
                                        style={{ fontSize: '0.65rem', margin: 0, padding: '1px 6px', flexShrink: 0 }}
                                    >
                                        {currentTrack.vibeTag}
                                    </span>
                                )}
                            </div>
                        </div>
                    </>
                ) : (
                    <div style={{ display: 'flex', alignItems: 'center', color: '#a3a3a3' }}>
                        <div className={styles.nowPlayingImg} />
                        <span>Not Playing</span>
                    </div>
                )}
            </div>

            {/* Center: Controls */}
            <div className={styles.playerControls}>
                <div className={styles.controlButtons}>
                    <button type="button" className={styles.controlBtn} onClick={handlePrev} disabled={!authorized} title="Previous" aria-label="Previous Track" style={{ color: 'var(--primary)' }}>
                        <SkipBack size={20} fill="currentColor" />
                    </button>

                    {!authorized && status === 'connect_needed' ? (
                        <button type="button" className={`${styles.controlBtn} ${styles.loginInlineBtn}`} onClick={onLogin} aria-label="Login to Spotify">
                            Log in to Spotify
                        </button>
                    ) : (
                        <button
                            type="button"
                            className={`${styles.controlBtn} ${styles.playPauseBtn}`}
                            onClick={handleTogglePlay}
                            disabled={!authorized}
                            aria-busy={isPlayPending && !isPlaying}
                            aria-label={isPlaying ? 'Pause' : isPlayPending ? 'Starting playback' : 'Play'}
                        >
                            {isPlaying ? (
                                <Pause size={20} fill="black" />
                            ) : isPlayPending ? (
                                <Loader size={18} className={styles.spin} color="black" />
                            ) : (
                                <Play size={20} fill="black" style={{ marginLeft: '2px' }} />
                            )}
                        </button>
                    )}

                    <button type="button" className={styles.controlBtn} onClick={handleNext} disabled={!authorized} title="Next" aria-label="Next Track" style={{ color: 'var(--primary)' }}>
                        <SkipForward size={20} fill="currentColor" />
                    </button>
                </div>
            </div>

            {/* Right: Extra Controls */}
            <div className={styles.extraControls}>
                {/* AI Insight Toggle */}
                <button
                    type="button"
                    className={styles.deviceLabel}
                    onClick={() => toggleAiThought()}
                    title={showAiThought ? "Hide DJ Insight" : "Show DJ Insight"}
                    aria-label="Toggle DJ Insight"
                    aria-pressed={showAiThought}
                    style={{ color: showAiThought ? '#ffec3d' : 'var(--primary)' }}
                >
                    <Sparkles size={16} fill={showAiThought ? "#ffec3d" : "none"} />
                    <span style={{ color: showAiThought ? '#ffec3d' : 'var(--primary)' }}>Insight</span>
                </button>

                {/* Share Button */}
                {currentTrack && (
                    <button
                        type="button"
                        className={styles.deviceLabel}
                        onClick={handleShare}
                        title={shareCopied ? 'Copied!' : 'Share Context'}
                        aria-label={shareCopied ? 'Share text copied to clipboard' : 'Share Context'}
                    >
                        <Share2 size={16} />
                        <span>{shareCopied ? 'Copied!' : 'Share'}</span>
                    </button>
                )}

                <div ref={deviceMenuRef} style={{ position: 'relative' }}>
                    <button
                        type="button"
                        className={styles.deviceLabel}
                        disabled={!authorized}
                        onClick={() => {
                            if (!authorized) return;
                            setShowDevices(!showDevices);
                            if (!showDevices) refreshDevices();
                        }}
                        title="Switch Device"
                        aria-label="Switch Device"
                    >
                        <MonitorSpeaker size={16} />
                        <span>{deviceName || "No Device"}</span>
                    </button>

                    {/* Device Dropdown */}
                    {showDevices && (
                        <div className={styles.deviceDropdown}>
                            <div className={styles.deviceDropdownHeader}>
                                Select Device
                            </div>
                            {devices.length > 0 ? devices.map((device, i) => (
                                <div
                                    key={`${device.id || device.name || 'device'}-${i}`}
                                    role="button"
                                    tabIndex={0}
                                    aria-label={`Switch playback to ${device.name}`}
                                    onClick={() => {
                                        if (device.id) setDevice(device.id);
                                        setShowDevices(false);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            if (device.id) setDevice(device.id);
                                            setShowDevices(false);
                                        }
                                    }}
                                    className={`${styles.deviceDropdownItem} ${device.is_active ? styles.deviceDropdownItemActive : ''}`}
                                >
                                    <MonitorSpeaker size={14} />
                                    <div style={{ flex: 1 }}>
                                        <div style={{ fontSize: '0.9rem' }}>{device.name}</div>
                                        <div style={{ fontSize: '0.7rem', color: '#a3a3a3' }}>{device.type}</div>
                                    </div>
                                    {device.is_active && <div style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--primary)' }} />}
                                </div>
                            )) : (
                                <div style={{ padding: '12px', textAlign: 'center', color: '#a3a3a3', fontSize: '0.9rem' }}>
                                    No devices found.<br />Open Spotify first.
                                    <br />
                                    <button
                                        type="button"
                                        onClick={() => refreshDevices()}
                                        className={styles.deviceRefreshBtn}
                                    >
                                        Refresh
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
