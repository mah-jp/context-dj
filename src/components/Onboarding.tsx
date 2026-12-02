import Link from 'next/link';
import Image from 'next/image';
import { CheckCircle, XCircle } from 'lucide-react';
import styles from '../app/page.module.css';
import PrivacyNotice from './PrivacyNotice';

interface OnboardingProps {
    setupStatus: { hasClientId: boolean; hasAiKey: boolean };
    authorized: boolean;
    onLogin: () => void;
}

export default function Onboarding({ setupStatus, authorized, onLogin }: OnboardingProps) {
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
    return (
        <div className={styles.onboardingContainer}>
            <div style={{ margin: 'auto', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <div style={{ marginBottom: '1.5rem' }}>
                    <Image
                        src={`${basePath}/icon-192x192.png`}
                        alt="ContextDJ Icon"
                        width={128}
                        height={128}
                        style={{ borderRadius: '24px', boxShadow: '0 8px 32px rgba(3, 218, 198, 0.4)' }}
                    />
                </div>
                <h2 style={{ color: '#fff', marginBottom: '1rem' }}>
                    Welcome to ContextDJ!<br />
                    <span style={{ fontSize: '0.8em', fontWeight: 'normal', color: '#a3a3a3' }}>初期設定ウィザード</span>
                </h2>
                <p className={styles.onboardingDescription}>
                    ContextDJ is your personal <b>AI Music Curator</b>. <br />
                    Simply tell it what you&apos;re doing or how you&apos;re feeling, and it will curate the perfect soundtrack for your moment.<br />
                    <span style={{ fontSize: '0.9em', color: '#b3b3b3' }}>
                        (ContextDJは、あなたのための<b>AI音楽キュレーター</b>です。今の気分や状況を伝えるだけで、その瞬間に最適な音楽を選曲してくれます。)
                    </span>
                </p>

                {/* Privacy Notice */}
                <div style={{ maxWidth: '500px', width: '100%', marginBottom: '4px' }}>
                    <PrivacyNotice />
                </div>

                <div style={{
                    background: '#181818',
                    padding: '24px',
                    borderRadius: '12px',
                    maxWidth: '500px',
                    width: '100%',
                    textAlign: 'left',
                    marginBottom: '2rem',
                    border: '1px solid #333'
                }}>
                    <h3 style={{ marginTop: 0, marginBottom: '16px', color: '#fff', fontSize: '1.1rem' }}>
                        Setup Checklist (設定チェックリスト)
                    </h3>

                    {/* Step 1: Spotify Client ID */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', opacity: setupStatus.hasClientId ? 0.65 : 1 }}>
                        {setupStatus.hasClientId ? <CheckCircle size={24} color="var(--primary)" aria-hidden="true" /> : <XCircle size={24} color="#ef4444" aria-hidden="true" />}
                        <div style={{ flex: 1 }}>
                            <div style={{ color: setupStatus.hasClientId ? 'var(--primary)' : '#fff', fontWeight: 'bold' }}>1. Spotify App Settings</div>
                            <div style={{ fontSize: '0.85rem', color: '#a3a3a3' }}>
                                Set your Client ID in Settings.<br />
                                (設定画面でClient IDを入力してください)
                            </div>
                        </div>
                        {!setupStatus.hasClientId && (
                            <Link href="/settings" className={styles.setupBtn}>Settings</Link>
                        )}
                    </div>

                    {/* Step 2: AI API Key */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', opacity: setupStatus.hasAiKey ? 0.65 : 1 }}>
                        {setupStatus.hasAiKey ? <CheckCircle size={24} color="var(--primary)" aria-hidden="true" /> : <XCircle size={24} color="#ef4444" aria-hidden="true" />}
                        <div style={{ flex: 1 }}>
                            <div style={{ color: setupStatus.hasAiKey ? 'var(--primary)' : '#fff', fontWeight: 'bold' }}>2. AI API Configuration</div>
                            <div style={{ fontSize: '0.85rem', color: '#a3a3a3' }}>
                                Set valid API Key for OpenAI or Google Gemini 4.<br />
                                (OpenAI または Google Gemini のAPIキーを設定してください)
                            </div>
                        </div>
                        {(!setupStatus.hasAiKey && setupStatus.hasClientId) && (
                            <Link href="/settings" className={styles.setupBtn}>Settings</Link>
                        )}
                    </div>

                    {/* Step 3: Login */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', opacity: authorized ? 0.65 : 1 }}>
                        {authorized ? <CheckCircle size={24} color="var(--primary)" aria-hidden="true" /> : <div aria-hidden="true" style={{ width: '24px', height: '24px', borderRadius: '50%', border: '2px solid #a3a3a3', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: '#a3a3a3' }}>3</div>}
                        <div style={{ flex: 1 }}>
                            <div style={{ color: authorized ? 'var(--primary)' : '#fff', fontWeight: 'bold' }}>3. Login to Spotify</div>
                            <div style={{ fontSize: '0.85rem', color: '#a3a3a3' }}>
                                Connect your account to start playing.<br />
                                (Spotifyにログインして連携してください)
                            </div>
                        </div>
                        {(!authorized && setupStatus.hasClientId) && (
                            <button type="button" onClick={onLogin} className={styles.setupBtn} style={{ background: '#1db954', color: '#000', border: 'none' }}>
                                Login
                            </button>
                        )}
                    </div>
                </div>

                {!setupStatus.hasClientId ? (
                    <p style={{ fontSize: '0.9rem', color: '#a3a3a3' }}>
                        Please start from Step 1.<br />
                        (まずはステップ1から始めてください)
                    </p>
                ) : (
                    <p style={{ fontSize: '0.85rem', color: '#a3a3a3' }}>
                        Need to update your Client ID or API Key?{' '}
                        <Link href="/settings" className={styles.onboardingInlineSettingsLink}>
                            Open Settings (設定を変更)
                        </Link>
                    </p>
                )}
            </div>
        </div>
    );
}
