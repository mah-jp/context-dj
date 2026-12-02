import { useEffect, useRef } from 'react';
import { X, Terminal } from 'lucide-react';
import { usePlayerLogs } from '../context/PlayerContext';
import styles from '../app/page.module.css';

interface ProcessLogViewerProps {
    logs?: string[];
    onClose: () => void;
}

export default function ProcessLogViewer({ logs: logsProp, onClose }: ProcessLogViewerProps) {
    const { logs: contextLogs } = usePlayerLogs();
    const logs = logsProp ?? contextLogs;
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const onCloseRef = useRef(onClose);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        const previouslyFocused =
            typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
        closeButtonRef.current?.focus();

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onCloseRef.current();
            } else if (e.key === 'Tab') {
                // Keep keyboard focus contained within the modal dialog
                e.preventDefault();
                closeButtonRef.current?.focus();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
                previouslyFocused.focus();
            }
        };
    }, []);

    return (
        <div
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label="DJ Process Log"
            style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                background: 'rgba(0,0,0,0.7)',
                zIndex: 3000,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backdropFilter: 'blur(4px)',
                padding: 'max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left))'
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    background: '#1e1e1e',
                    width: '100%',
                    maxWidth: '600px',
                    maxHeight: '85dvh',
                    height: '80dvh',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
                    border: '1px solid #333'
                }}
            >
                {/* Header */}
                <div style={{
                    padding: '12px 16px',
                    borderBottom: '1px solid #333',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: '#252525',
                    borderRadius: '8px 8px 0 0'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary)', fontWeight: 'bold' }}>
                        <Terminal size={20} />
                        <span>DJ Process Log</span>
                    </div>
                    <button
                        ref={closeButtonRef}
                        type="button"
                        onClick={onClose}
                        aria-label="Close Process Log"
                        className={styles.modalCloseBtn}
                    >
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                {/* Log Content */}
                <div style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: '16px',
                    fontFamily: 'monospace',
                    fontSize: '0.85rem',
                    color: '#ccc',
                    lineHeight: 1.5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px'
                }}>
                    {logs.length > 0 ? logs.map((log, i) => (
                        <div key={`${log}-${i}`} style={{
                            borderBottom: '1px solid #2a2a2a',
                            paddingBottom: '4px',
                            color: log.includes('❌') || log.includes('⚠️') ? '#cf6679' :
                                log.includes('✅') ? 'var(--primary)' :
                                    log.includes('▶️') ? '#bb86fc' : '#ccc'
                        }}>
                            {log}
                        </div>
                    )) : (
                        <div style={{ color: '#a3a3a3', fontStyle: 'italic', textAlign: 'center', marginTop: '20px' }}>
                            Waiting for DJ activity...
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
