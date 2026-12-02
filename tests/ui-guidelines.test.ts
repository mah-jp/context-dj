import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf-8');
}

interface CSSRuleEntry {
    selector: string;
    media: string | null;
    declarations: Record<string, string>;
}

function stripCssComments(css: string): string {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseCssDeclarations(body: string): Record<string, string> {
    const declarations: Record<string, string> = {};
    for (const part of body.split(';')) {
        const colonIdx = part.indexOf(':');
        if (colonIdx === -1) continue;
        const prop = part.slice(0, colonIdx).trim().toLowerCase();
        const val = part.slice(colonIdx + 1).trim();
        if (prop && val) {
            declarations[prop] = val;
        }
    }
    return declarations;
}

function parseCssRules(css: string): CSSRuleEntry[] {
    const cleaned = stripCssComments(css);
    const rules: CSSRuleEntry[] = [];

    function walkBlock(text: string, currentMedia: string | null): void {
        let i = 0;
        while (i < text.length) {
            while (i < text.length && /\s/.test(text[i])) i++;
            if (i >= text.length) break;

            const openBrace = text.indexOf('{', i);
            if (openBrace === -1) break;

            const prelude = text.slice(i, openBrace).trim();
            let depth = 1;
            let j = openBrace + 1;
            while (j < text.length && depth > 0) {
                if (text[j] === '{') depth++;
                else if (text[j] === '}') depth--;
                j++;
            }
            const body = text.slice(openBrace + 1, j - 1);

            if (prelude.startsWith('@media')) {
                walkBlock(body, prelude);
            } else if (prelude.startsWith('@')) {
                // Skip @keyframes, etc.
            } else {
                const declarations = parseCssDeclarations(body);
                for (const sel of prelude.split(',')) {
                    const trimmed = sel.trim();
                    if (trimmed) {
                        rules.push({
                            selector: trimmed,
                            media: currentMedia,
                            declarations,
                        });
                    }
                }
            }

            i = j;
        }
    }

    walkBlock(cleaned, null);
    return rules;
}

function getMergedDeclarations(
    rules: CSSRuleEntry[],
    selector: string,
    mediaFilter: string | null = null
): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const rule of rules) {
        if (rule.selector === selector && rule.media === mediaFilter) {
            Object.assign(merged, rule.declarations);
        }
    }
    return merged;
}

function parsePx(value: string | undefined): number | null {
    if (!value) return null;
    const trimmed = value.trim();
    const pxMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)px$/);
    if (pxMatch) return Number(pxMatch[1]);

    const remMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)rem$/);
    if (remMatch) return Number(remMatch[1]) * 16;

    // Extract leading px term from calc(204px + env(safe-area-inset-bottom)) or max(6px, env(...))
    const calcPxMatch = trimmed.match(/(?:calc|max)\(\s*(-?\d+(?:\.\d+)?)px\b/);
    if (calcPxMatch) return Number(calcPxMatch[1]);

    return null;
}

function hexToRgb(hex: string): [number, number, number] {
    let cleaned = hex.trim().replace(/^#/, '');
    if (cleaned.length === 3) {
        cleaned = cleaned.split('').map((c) => c + c).join('');
    }
    assert.strictEqual(cleaned.length, 6, `Invalid hex color: ${hex}`);
    return [
        parseInt(cleaned.slice(0, 2), 16),
        parseInt(cleaned.slice(2, 4), 16),
        parseInt(cleaned.slice(4, 6), 16),
    ];
}

function relativeLuminance(rgb: [number, number, number]): number {
    const [r, g, b] = rgb.map((channel) => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
    const lumA = relativeLuminance(hexToRgb(hexA));
    const lumB = relativeLuminance(hexToRgb(hexB));
    const lighter = Math.max(lumA, lumB);
    const darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
}

describe('R4 UI/UX Design Guidelines & R2 Accessibility Verification', () => {
    const globalsCss = readRepoFile('src/app/globals.css');
    const pageModuleCss = readRepoFile('src/app/page.module.css');
    const settingsModuleCss = readRepoFile('src/app/settings/page.module.css');

    const globalsRules = parseCssRules(globalsCss);
    const pageRules = parseCssRules(pageModuleCss);
    const settingsRules = parseCssRules(settingsModuleCss);

    const MOBILE_MEDIA = '@media (max-width: 768px)';

    describe('Minimum Touch / Click Target Sizes (Apple HIG >= 44px, Material Design 3 >= 48px)', () => {
        it('enforces >= 44px min-height on all interactive controls in page.module.css', () => {
            const min44Classes = [
                '.iconBtn',
                '.sendBtn',
                '.settingsLink',
                '.controlBtn',
                '.deviceLabel',
                '.loginInlineBtn',
                '.mobileWakeBtn',
                '.modalCloseBtn',
                '.scheduleDeleteBtn',
                '.scheduleRecallArea',
                '.titleLink',
                '.toastDismissBtn',
                '.visionErrorDismissBtn',
                '.deviceRefreshBtn',
                '.onboardingInlineSettingsLink',
                '.aiStatus',
                '.input',
                '.nowPlayingLink',
                '.nowPlayingArtistLink',
            ];

            for (const cls of min44Classes) {
                const decls = getMergedDeclarations(pageRules, cls);
                const minH = parsePx(decls['min-height']) ?? parsePx(decls['height']);
                assert.ok(
                    minH !== null && minH >= 44,
                    `Expected ${cls} in page.module.css to have min-height >= 44px, got ${decls['min-height'] ?? decls['height']}`
                );
            }

            const squareMin44Classes = [
                '.iconBtn',
                '.sendBtn',
                '.settingsLink',
                '.controlBtn',
                '.deviceLabel',
                '.modalCloseBtn',
                '.scheduleDeleteBtn',
                '.toastDismissBtn',
                '.visionErrorDismissBtn',
                '.titleLink',
            ];
            for (const cls of squareMin44Classes) {
                const decls = getMergedDeclarations(pageRules, cls);
                const minW = parsePx(decls['min-width']) ?? parsePx(decls['width']);
                assert.ok(
                    minW !== null && minW >= 44,
                    `Expected ${cls} in page.module.css to have min-width >= 44px, got ${decls['min-width'] ?? decls['width']}`
                );
            }
        });

        it('enforces >= 48px target height on primary actions and interactive list rows', () => {
            const min48PageClasses = [
                '.playPauseBtn',
                '.queueItem',
                '.setupBtn',
                '.scheduleItem',
                '.historyItem',
                '.deviceDropdownItem',
            ];

            for (const cls of min48PageClasses) {
                const decls = getMergedDeclarations(pageRules, cls);
                const minH = parsePx(decls['min-height']) ?? parsePx(decls['height']);
                assert.ok(
                    minH !== null && minH >= 48,
                    `Expected ${cls} in page.module.css to have min-height >= 48px, got ${decls['min-height'] ?? decls['height']}`
                );
            }

            const playPause = getMergedDeclarations(pageRules, '.playPauseBtn');
            assert.ok((parsePx(playPause['min-width']) ?? parsePx(playPause['width']) ?? 0) >= 48);

            const setupBtn = getMergedDeclarations(pageRules, '.setupBtn');
            assert.ok((parsePx(setupBtn['min-width']) ?? 0) >= 48);

            const settingsSave = getMergedDeclarations(settingsRules, '.saveBtn');
            assert.ok((parsePx(settingsSave['min-height']) ?? 0) >= 48);

            const prefHistoryItem = getMergedDeclarations(settingsRules, '.prefHistoryItem');
            assert.ok(
                (parsePx(prefHistoryItem['min-height']) ?? 0) >= 48,
                `Expected .prefHistoryItem in settings/page.module.css to have min-height >= 48px, got ${prefHistoryItem['min-height']}`
            );
        });

        it('enforces >= 44px touch targets across /settings controls and globals.css utilities', () => {
            const settingsMin44Classes = [
                '.backLink',
                '.githubLink',
                '.disconnectBtn',
                '.historyToggleBtn',
                '.dangerBtn',
                '.prefHistoryItem',
                '.confirmCancelBtn',
                '.confirmProceedBtn',
                '.checkboxLabel',
                '.radioLabel',
                '.input',
                '.selectInput',
            ];

            for (const cls of settingsMin44Classes) {
                const decls = getMergedDeclarations(settingsRules, cls);
                const minH = parsePx(decls['min-height']);
                assert.ok(
                    minH !== null && minH >= 44,
                    `Expected ${cls} in settings/page.module.css to have min-height >= 44px, got ${decls['min-height']}`
                );
            }

            const btnPrimary = getMergedDeclarations(globalsRules, '.btn-primary');
            assert.ok((parsePx(btnPrimary['min-height']) ?? 0) >= 44);

            const btnIcon = getMergedDeclarations(globalsRules, '.btn-icon');
            assert.ok((parsePx(btnIcon['min-width']) ?? 0) >= 44);
            assert.ok((parsePx(btnIcon['min-height']) ?? 0) >= 44);
        });

        it('preserves >= 44px targets inside mobile @media (max-width: 768px) overrides', () => {
            for (const cls of [
                '.iconBtn',
                '.sendBtn',
                '.settingsLink',
                '.deviceLabel',
                '.loginInlineBtn',
                '.input',
                '.nowPlayingLink',
                '.nowPlayingArtistLink',
            ]) {
                const mobileDecls = getMergedDeclarations(pageRules, cls, MOBILE_MEDIA);
                if (mobileDecls['min-height']) {
                    assert.ok((parsePx(mobileDecls['min-height']) ?? 0) >= 44, `Mobile ${cls} min-height < 44px`);
                }
                if (mobileDecls['min-width']) {
                    assert.ok((parsePx(mobileDecls['min-width']) ?? 0) >= 44, `Mobile ${cls} min-width < 44px`);
                }
            }
        });
    });

    describe('Adjacent Control Clearance, Mobile Toast Offset & Now-Playing Link Spacing', () => {
        it('maintains >= 8px gap between adjacent interactive controls', () => {
            const pageGapContainers = [
                '.headerRight',
                '.inputBar',
                '.controlButtons',
                '.extraControls',
                '.scheduleItem',
                '.historyDropdown',
                '.deviceDropdown',
                '.queueList',
                '.nowPlayingText',
                '.toast',
                '.visionErrorBanner',
            ];

            for (const cls of pageGapContainers) {
                const decls = getMergedDeclarations(pageRules, cls);
                const gapPx = parsePx(decls['gap']);
                assert.ok(gapPx !== null && gapPx >= 8, `Expected ${cls} gap >= 8px, got ${decls['gap']}`);
            }

            for (const mobileCls of ['.inputBar', '.controlButtons', '.extraControls', '.nowPlayingText']) {
                const mobileDecls = getMergedDeclarations(pageRules, mobileCls, MOBILE_MEDIA);
                const gapPx = parsePx(mobileDecls['gap']);
                assert.ok(
                    gapPx !== null && gapPx >= 8,
                    `Expected mobile ${mobileCls} gap >= 8px, got ${mobileDecls['gap']}`
                );
            }

            const settingsGapContainers = [
                '.header',
                '.labelRow',
                '.radioGroup',
                '.prefHistoryDropdown',
                '.dangerButtonGroup',
                '.confirmActions',
            ];
            for (const cls of settingsGapContainers) {
                const decls = getMergedDeclarations(settingsRules, cls);
                const gapPx = parsePx(decls['gap']);
                assert.ok(gapPx !== null && gapPx >= 8, `Expected settings ${cls} gap >= 8px, got ${decls['gap']}`);
            }
        });

        it('ensures desktop & mobile toast wake-banner clearance and Now-Playing link spacing', () => {
            const desktopToastWake = getMergedDeclarations(pageRules, '.toastAboveWakeBanner');
            assert.ok(
                (parsePx(desktopToastWake['bottom']) ?? 0) >= 204,
                `Desktop .toastAboveWakeBanner bottom must be >= 204px, got ${desktopToastWake['bottom']}`
            );

            const mobileToast = getMergedDeclarations(pageRules, '.toast', MOBILE_MEDIA);
            const mobileToastWake = getMergedDeclarations(pageRules, '.toastAboveWakeBanner', MOBILE_MEDIA);
            const mobileContentGrid = getMergedDeclarations(pageRules, '.contentGrid', MOBILE_MEDIA);

            assert.ok(
                (parsePx(mobileToast['bottom']) ?? 0) >= 186,
                `Mobile .toast bottom must be >= 186px to clear bottomPlayer, got ${mobileToast['bottom']}`
            );
            assert.ok(
                (parsePx(mobileToastWake['bottom']) ?? 0) >= 284,
                `Mobile .toastAboveWakeBanner bottom must be >= 284px to clear mobileWakeBanner, got ${mobileToastWake['bottom']}`
            );
            assert.ok(
                (parsePx(mobileContentGrid['padding-bottom']) ?? 0) >= 136,
                'Mobile .contentGrid padding-bottom must clear fixed bottomPlayer'
            );

            const npTitle = getMergedDeclarations(pageRules, '.nowPlayingTitle');
            assert.strictEqual(npTitle['display'], 'flex', '.nowPlayingTitle must use display: flex');

            const desktopNpLink = getMergedDeclarations(pageRules, '.nowPlayingLink');
            const desktopNpArtistLink = getMergedDeclarations(pageRules, '.nowPlayingArtistLink');
            assert.ok((parsePx(desktopNpLink['min-height']) ?? 0) >= 44);
            assert.ok((parsePx(desktopNpArtistLink['min-height']) ?? 0) >= 44);

            const mobileNpLink = getMergedDeclarations(pageRules, '.nowPlayingLink', MOBILE_MEDIA);
            const mobileNpArtistLink = getMergedDeclarations(pageRules, '.nowPlayingArtistLink', MOBILE_MEDIA);
            assert.ok((parsePx(mobileNpLink['min-height']) ?? 0) >= 44);
            assert.ok((parsePx(mobileNpArtistLink['min-height']) ?? 0) >= 44);
            assert.match(mobileNpLink['padding'] ?? '', /4px/);
            assert.match(mobileNpArtistLink['padding'] ?? '', /4px/);
        });

        it('clears bottomPlayer for largeCoverPopup/immersiveBgContainer, keeps narrow 359px horizontal padding compact, and removes dead .saveBtn from page.module.css', () => {
            const NARROW_MEDIA = '@media (max-width: 359px)';
            const narrowBottomPlayer = getMergedDeclarations(pageRules, '.bottomPlayer', NARROW_MEDIA);
            const padLeft = parsePx(narrowBottomPlayer['padding-left']);
            const padRight = parsePx(narrowBottomPlayer['padding-right']);
            assert.ok(
                padLeft !== null && padLeft <= 6,
                `Expected @media (max-width: 359px) .bottomPlayer padding-left <= 6px, got ${narrowBottomPlayer['padding-left']}`
            );
            assert.ok(
                padRight !== null && padRight <= 6,
                `Expected @media (max-width: 359px) .bottomPlayer padding-right <= 6px, got ${narrowBottomPlayer['padding-right']}`
            );

            const desktopCover = getMergedDeclarations(pageRules, '.largeCoverPopup');
            const desktopBg = getMergedDeclarations(pageRules, '.immersiveBgContainer');
            assert.ok(
                (parsePx(desktopCover['bottom']) ?? 0) >= 113,
                `Desktop .largeCoverPopup bottom must be >= 113px, got ${desktopCover['bottom']}`
            );
            assert.ok(
                (parsePx(desktopBg['bottom']) ?? 0) >= 113,
                `Desktop .immersiveBgContainer bottom must be >= 113px, got ${desktopBg['bottom']}`
            );

            const mobileCover = getMergedDeclarations(pageRules, '.largeCoverPopup', MOBILE_MEDIA);
            const mobileBg = getMergedDeclarations(pageRules, '.immersiveBgContainer', MOBILE_MEDIA);
            assert.ok(
                (parsePx(mobileCover['bottom']) ?? 0) >= 173,
                `Mobile .largeCoverPopup bottom must be >= 173px, got ${mobileCover['bottom']}`
            );
            assert.ok(
                (parsePx(mobileBg['bottom']) ?? 0) >= 173,
                `Mobile .immersiveBgContainer bottom must be >= 173px, got ${mobileBg['bottom']}`
            );

            assert.strictEqual(
                /\.saveBtn\b/.test(pageModuleCss),
                false,
                'Dead .saveBtn rule should be removed from src/app/page.module.css'
            );
            const settingsSave = getMergedDeclarations(settingsRules, '.saveBtn');
            assert.ok((parsePx(settingsSave['min-height']) ?? 0) >= 48);
        });
    });

    describe(':focus-visible, Reduced Motion & Contrast', () => {
        it('defines explicit :focus-visible outline rules across globals, main page, and settings', () => {
            for (const sel of [
                ':focus-visible',
                'a:focus-visible',
                'button:focus-visible',
                'input:focus-visible',
                'select:focus-visible',
                'textarea:focus-visible',
            ]) {
                const decls = getMergedDeclarations(globalsRules, sel);
                assert.ok(decls['outline'] && decls['outline'] !== 'none', `Missing :focus-visible outline on ${sel}`);
            }

            const expectedPageFocusSelectors = [
                '.queueItem:focus-visible',
                '.aiStatus:focus-visible',
                '.historyItem:focus-visible',
                '.deviceDropdownItem:focus-visible',
                '.deviceRefreshBtn:focus-visible',
                '.modalCloseBtn:focus-visible',
                '.djInsight:focus-visible',
                '.sendBtn:focus-visible',
                '.iconBtn:focus-visible',
                '.controlBtn:focus-visible',
                '.deviceLabel:focus-visible',
                '.settingsLink:focus-visible',
                '.setupBtn:focus-visible',
                '.mobileWakeBtn:focus-visible',
                '.onboardingInlineSettingsLink:focus-visible',
                '.scheduleRecallArea:focus-visible',
                '.scheduleDeleteBtn:focus-visible',
                '.titleLink:focus-visible',
                '.toastDismissBtn:focus-visible',
                '.visionErrorDismissBtn:focus-visible',
                '.nowPlayingLink:focus-visible',
                '.nowPlayingArtistLink:focus-visible',
            ];
            for (const sel of expectedPageFocusSelectors) {
                const decls = getMergedDeclarations(pageRules, sel);
                assert.ok(decls['outline'] && decls['outline'] !== 'none', `Missing page.module.css ${sel}`);
            }

            const expectedSettingsFocusSelectors = [
                '.prefHistoryItem:focus-visible',
                '.disconnectBtn:focus-visible',
                '.historyToggleBtn:focus-visible',
                '.saveBtn:focus-visible',
                '.dangerBtn:focus-visible',
                '.confirmCancelBtn:focus-visible',
                '.confirmProceedBtn:focus-visible',
                '.backLink:focus-visible',
                '.githubLink:focus-visible',
                '.primaryLink:focus-visible',
                '.input:focus-visible',
                '.selectInput:focus-visible',
                '.radioInput:focus-visible',
                '.checkboxInput:focus-visible',
            ];
            for (const sel of expectedSettingsFocusSelectors) {
                const decls = getMergedDeclarations(settingsRules, sel);
                assert.ok(decls['outline'] && decls['outline'] !== 'none', `Missing settings/page.module.css ${sel}`);
            }
        });

        it('ensures .btn-primary uses high-contrast #000000 text on --primary (#03dac6)', () => {
            const rootDecls = getMergedDeclarations(globalsRules, ':root');
            const primaryHex = rootDecls['--primary'];
            assert.strictEqual(primaryHex.toLowerCase(), '#03dac6');

            const btnPrimary = getMergedDeclarations(globalsRules, '.btn-primary');
            assert.strictEqual(btnPrimary['color'].toLowerCase(), '#000000');
            assert.ok(
                contrastRatio(btnPrimary['color'], primaryHex) >= 4.5,
                'WCAG AA contrast (>= 4.5:1) failed for .btn-primary'
            );
        });

        it('supports prefers-reduced-motion in globals, main, and settings stylesheets', () => {
            assert.match(globalsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
            assert.match(pageModuleCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
            assert.match(settingsModuleCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
        });
    });

    describe('Semantic Controls, Keyboard Parity, Modal Focus & /settings Accessibility', () => {
        const pageTsx = readRepoFile('src/app/page.tsx');
        const settingsTsx = readRepoFile('src/app/settings/page.tsx');
        const sidebarTsx = readRepoFile('src/components/ScheduleSidebar.tsx');
        const queueTsx = readRepoFile('src/components/QueueList.tsx');
        const playerBarTsx = readRepoFile('src/components/PlayerBar.tsx');
        const logViewerTsx = readRepoFile('src/components/ProcessLogViewer.tsx');

        it('uses semantic <button> elements with no nested clickables or div role="button" hacks', () => {
            for (const [name, src] of [
                ['ScheduleSidebar.tsx', sidebarTsx],
                ['QueueList.tsx', queueTsx],
                ['PlayerBar.tsx', playerBarTsx],
                ['page.tsx', pageTsx],
                ['settings/page.tsx', settingsTsx],
            ] as const) {
                assert.strictEqual(
                    /role=["']button["']/.test(src),
                    false,
                    `${name} should use semantic <button> instead of role="button"`
                );
            }

            for (const [name, src] of [
                ['ScheduleSidebar.tsx', sidebarTsx],
                ['QueueList.tsx', queueTsx],
                ['PlayerBar.tsx', playerBarTsx],
                ['page.tsx', pageTsx],
            ] as const) {
                assert.strictEqual(
                    /<div[^>]*onClick=/.test(src),
                    false,
                    `${name} should not attach onClick to <div>`
                );
            }

            // In settings/page.tsx, only the alertdialog backdrop/container may use onClick on <div>
            const settingsDivOnClicks = [...settingsTsx.matchAll(/<div\b([^>]*)>/g)]
                .map((m) => m[1])
                .filter((attrs) => /onClick=/.test(attrs));
            assert.strictEqual(
                settingsDivOnClicks.every((attrs) => /confirmOverlay|confirmDialog/.test(attrs)),
                true,
                'settings/page.tsx must not attach onClick to non-modal <div> elements'
            );

            // ScheduleSidebar: scheduleRecallArea and scheduleDeleteBtn are sibling <button> elements
            assert.match(sidebarTsx, /<button[\s\S]*?className=\{styles\.scheduleRecallArea\}/);
            assert.match(sidebarTsx, /<button[\s\S]*?className=\{styles\.scheduleDeleteBtn\}/);
            const recallStart = sidebarTsx.indexOf('styles.scheduleRecallArea');
            const recallCloseButton = sidebarTsx.indexOf('</button>', recallStart);
            const deletePos = sidebarTsx.indexOf('styles.scheduleDeleteBtn');
            assert.ok(recallStart !== -1 && recallCloseButton !== -1 && deletePos > recallCloseButton);

            // Other interactive list/widget items use <button type="button">
            assert.match(pageTsx, /<button[\s\S]*?className=\{styles\.historyItem\}/);
            assert.match(settingsTsx, /<button[\s\S]*?className=\{styles\.prefHistoryItem\}/);
            assert.match(playerBarTsx, /<button[\s\S]*?className=\{`\$\{styles\.deviceDropdownItem\}/);
            assert.match(playerBarTsx, /<button[\s\S]*?className=\{styles\.djInsight\}/);
            assert.match(queueTsx, /<button[\s\S]*?className=\{styles\.aiStatus\}/);
            assert.match(queueTsx, /<button[\s\S]*?className=\{styles\.queueItem\}/);
        });

        it('enforces loading lock, status sync, history/recall guards, in-place vision cancel, and dismissible alerts in page.tsx', () => {
            assert.match(pageTsx, /useVisionInput\(\{[\s\S]*?\bstatus\b,[\s\S]*?\}\)/);
            assert.match(pageTsx, /disabled=\{!authorized \|\| isListening \|\| isBusy\}/);
            assert.match(pageTsx, /disabled=\{!authorized \|\| isBusy \|\| isListening \|\| history\.length === 0\}/);
            assert.match(pageTsx, /const handleHistorySelect = \(text: string\) => \{\s*if \(isBusy \|\| isListening\) return;/);
            assert.match(pageTsx, /const handleRecallItem = \(item: ScheduleItem\) => \{\s*if \(isBusy \|\| isListening\) return;/);
            assert.match(pageTsx, /isAnalyzing\s*\?\s*\(\s*<button[\s\S]*?cancelVisionBtn[\s\S]*?onClick=\{cancelVisionAnalysis\}/);
            assert.match(pageTsx, /<div role="alert" className=\{styles\.visionErrorBanner\}>/);
            assert.match(pageTsx, /className=\{styles\.visionErrorDismissBtn\}/);
            assert.match(pageTsx, /role=\{activeToast\.type === 'error' \? 'alert' : 'status'\}/);
            assert.match(pageTsx, /className=\{styles\.toastDismissBtn\}/);
        });

        it('associates every <label htmlFor="..."> on /settings with matching control id and avoids blocking confirm()', () => {
            // Every <label> must have htmlFor
            const labelTags = settingsTsx.match(/<label\b[^>]*>/g) ?? [];
            assert.ok(labelTags.length >= 10, 'Expected >= 10 labeled form controls on /settings');
            for (const tag of labelTags) {
                assert.match(tag, /\bhtmlFor=["'][^"']+["']/, `Label missing htmlFor: ${tag}`);
            }

            // Every htmlFor target must match an existing id in settings/page.tsx
            const htmlForTargets = [...settingsTsx.matchAll(/<label\b[^>]*\bhtmlFor=["']([^"']+)["']/g)].map((m) => m[1]);
            const controlIds = new Set([...settingsTsx.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
            for (const target of htmlForTargets) {
                assert.ok(controlIds.has(target), `Missing control id="${target}" for <label htmlFor="${target}">`);
            }

            // Zero blocking browser dialogs
            assert.strictEqual(/\b(?:window\.)?confirm\s*\(/.test(settingsTsx), false);
            assert.strictEqual(/\b(?:window\.)?alert\s*\(/.test(settingsTsx), false);
            assert.strictEqual(/\b(?:window\.)?prompt\s*\(/.test(settingsTsx), false);

            // Non-blocking alertdialog modal + role="alert" validation warning
            assert.match(settingsTsx, /role="alertdialog"/);
            assert.match(settingsTsx, /aria-modal="true"/);
            assert.match(settingsTsx, /aria-labelledby="settings-confirm-title"/);
            assert.match(settingsTsx, /aria-describedby="settings-confirm-message"/);
            assert.match(settingsTsx, /role="alert" className=\{styles\.validationWarning\}/);
        });

        it('configures ProcessLogViewer with role="dialog", aria-modal="true", Escape/Tab handling, and stable [] focus restoration', () => {
            assert.match(logViewerTsx, /role="dialog"/);
            assert.match(logViewerTsx, /aria-modal="true"/);
            assert.match(logViewerTsx, /const onCloseRef = useRef\(onClose\)/);
            assert.match(logViewerTsx, /onCloseRef\.current\(\)/);
            assert.match(logViewerTsx, /closeButtonRef\.current\?\.focus\(\)/);
            assert.match(logViewerTsx, /e\.key === 'Escape'/);
            assert.match(logViewerTsx, /e\.key === 'Tab'/);
            assert.match(logViewerTsx, /previouslyFocused\.focus\(\)/);
            assert.match(logViewerTsx, /previouslyFocused\.focus\(\);[\s\S]*?\}\s*,\s*\[\s*\]\s*\);/);
        });
    });
});
