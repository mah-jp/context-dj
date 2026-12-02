import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    DOWNSCALE_THRESHOLD_BYTES,
    MAX_VISION_DIMENSION_PX,
    MAX_VISION_IMAGE_BYTES,
    VISION_ANALYZING_STATUS,
    VISION_ERROR_STATUS,
    createVisionAnalysisController,
    prepareVisionImagePayload,
    syncVisionControllerWithExternalStatus,
    validateVisionAnalysisOutput,
    validateVisionImageFile,
} from '../src/lib/vision-helpers';
import {
    MAX_VISION_IMAGE_BYTES as REEXPORTED_MAX_BYTES,
    validateVisionImageFile as reexportedValidateFile,
    validateVisionAnalysisOutput as reexportedValidateOutput,
} from '../src/hooks/useVisionInput';

function makeBlobWithSize(size: number, type: string, content = 'sample-bytes'): Blob {
    const base = new TextEncoder().encode(content);
    const bytes = new Uint8Array(Math.max(size, base.length));
    bytes.set(base.slice(0, bytes.length));
    return new Blob([bytes.slice(0, size)], { type });
}

describe('vision-helpers', () => {
    it('preserves backward-compatible re-exports from useVisionInput', () => {
        assert.strictEqual(REEXPORTED_MAX_BYTES, MAX_VISION_IMAGE_BYTES);
        assert.strictEqual(reexportedValidateFile, validateVisionImageFile);
        assert.strictEqual(reexportedValidateOutput, validateVisionAnalysisOutput);
    });

    describe('validateVisionImageFile', () => {
        it('keeps default behavior for OpenAI/omitted provider (allows JPEG/PNG/WebP/GIF, rejects HEIC/SVG)', () => {
            assert.deepStrictEqual(
                validateVisionImageFile({ type: 'image/jpeg', size: 1024, name: 'a.jpg' }),
                { ok: true, normalizedMimeType: 'image/jpeg' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'image/gif', size: 2048, name: 'anim.gif' },
                    { provider: 'openai' }
                ),
                { ok: true, normalizedMimeType: 'image/gif' }
            );

            const heicDefault = validateVisionImageFile({
                type: 'image/heic',
                size: 50_000,
                name: 'photo.HEIC',
            });
            assert.strictEqual(heicDefault.ok, false);
            assert.match(heicDefault.errorMessage || '', /JPEG, PNG, WebP, or GIF/);

            const heicOpenAI = validateVisionImageFile(
                { type: '', size: 50_000, name: 'photo.heif' },
                { provider: 'openai' }
            );
            assert.strictEqual(heicOpenAI.ok, false);
            assert.match(heicOpenAI.errorMessage || '', /\.heif/);
        });

        it('accepts HEIC and HEIF camera images when provider is gemini while still rejecting SVG and oversized files', () => {
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'image/heic', size: 400_000, name: 'IMG_1001.HEIC' },
                    { provider: 'gemini' }
                ),
                { ok: true, normalizedMimeType: 'image/heic' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'IMAGE/HEIF', size: 400_000, name: 'IMG_1002.HEIF' },
                    { provider: 'gemini' }
                ),
                { ok: true, normalizedMimeType: 'image/heif' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: '', size: 400_000, name: 'camera_shot.heic' },
                    { provider: 'gemini' }
                ),
                { ok: true, normalizedMimeType: 'image/heic' }
            );

            const svgRes = validateVisionImageFile(
                { type: 'image/svg+xml', size: 1000, name: 'vector.svg' },
                { provider: 'gemini' }
            );
            assert.strictEqual(svgRes.ok, false);
            assert.match(svgRes.errorMessage || '', /image\/svg\+xml/);
        });

        it('resolves extension fallback for application/octet-stream and binary/octet-stream uploads', () => {
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'application/octet-stream', size: 4096, name: 'photo.jpg' },
                    { provider: 'openai' }
                ),
                { ok: true, normalizedMimeType: 'image/jpeg' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'binary/octet-stream', size: 4096, name: 'photo.png' }
                ),
                { ok: true, normalizedMimeType: 'image/png' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'application/octet-stream', size: 4096, name: 'IMG_001.heic' },
                    { provider: 'gemini' }
                ),
                { ok: true, normalizedMimeType: 'image/heic' }
            );
            assert.deepStrictEqual(
                validateVisionImageFile(
                    { type: 'binary/octet-stream', size: 4096, name: 'IMG_002.HEIF' },
                    { provider: 'gemini' }
                ),
                { ok: true, normalizedMimeType: 'image/heif' }
            );

            const heicOctetDefault = validateVisionImageFile({
                type: 'application/octet-stream',
                size: 4096,
                name: 'IMG_001.heic',
            });
            assert.strictEqual(heicOctetDefault.ok, false);
            assert.match(heicOctetDefault.errorMessage || '', /\.heic/);

            const pdfOctet = validateVisionImageFile(
                { type: 'application/octet-stream', size: 4096, name: 'doc.pdf' },
                { provider: 'gemini' }
            );
            assert.strictEqual(pdfOctet.ok, false);
            assert.match(pdfOctet.errorMessage || '', /画像ファイルを選択/);
        });
    });

    describe('prepareVisionImagePayload', () => {
        it('transcodes image/gif via Canvas to image/jpeg so raw GIF is never sent to Gemini', async () => {
            const gifBlob = makeBlobWithSize(1024, 'image/gif');
            let drawnWidth = 0;
            let drawnHeight = 0;
            let revokedUrl = '';

            const payload = await prepareVisionImagePayload(gifBlob, 'image/gif', {
                provider: 'gemini',
                canvasDeps: {
                    createObjectURL: () => 'blob:gif-1',
                    revokeObjectURL: (url) => {
                        revokedUrl = url;
                    },
                    loadImage: async () => ({ naturalWidth: 640, naturalHeight: 480 }),
                    createCanvas: () => ({
                        width: 0,
                        height: 0,
                        getContext: () => ({
                            drawImage: (_img, _x, _y, w, h) => {
                                drawnWidth = w;
                                drawnHeight = h;
                            },
                        }),
                        toDataURL: (type) => {
                            assert.strictEqual(type, 'image/jpeg');
                            return 'data:image/jpeg;base64,R0lGVFJBTlNDT0RFRA==';
                        },
                    }),
                },
            });

            assert.strictEqual(payload.mimeType, 'image/jpeg');
            assert.strictEqual(payload.base64Data, 'R0lGVFJBTlNDT0RFRA==');
            assert.strictEqual(drawnWidth, 640);
            assert.strictEqual(drawnHeight, 480);
            assert.strictEqual(revokedUrl, 'blob:gif-1');
        });

        it('fails with a concrete error when image/gif cannot be transcoded for Gemini', async () => {
            const gifBlob = makeBlobWithSize(512, 'image/gif');

            // No Canvas available in Node
            await assert.rejects(
                () => prepareVisionImagePayload(gifBlob, 'image/gif', { provider: 'gemini' }),
                /GIF images cannot be converted to JPEG.*Gemini/
            );

            // Canvas decode throws
            let revoked = false;
            await assert.rejects(
                () =>
                    prepareVisionImagePayload(gifBlob, 'image/gif', {
                        provider: 'gemini',
                        canvasDeps: {
                            createObjectURL: () => 'blob:gif-fail',
                            revokeObjectURL: () => {
                                revoked = true;
                            },
                            loadImage: async () => {
                                throw new Error('decode failed');
                            },
                            createCanvas: () => ({
                                width: 0,
                                height: 0,
                                getContext: () => null,
                                toDataURL: () => '',
                            }),
                        },
                    }),
                /Failed to convert GIF image to JPEG for Gemini Vision/
            );
            assert.strictEqual(revoked, true);
        });

        it('downscales images larger than 1.5MB to <= 1536px JPEG and skips Canvas for small JPEG/PNG/WebP', async () => {
            const smallPng = makeBlobWithSize(1024, 'image/png', 'small-png');
            let canvasInvoked = false;
            const smallResult = await prepareVisionImagePayload(smallPng, 'image/png', {
                provider: 'gemini',
                canvasDeps: {
                    loadImage: async () => {
                        canvasInvoked = true;
                        return { naturalWidth: 100, naturalHeight: 100 };
                    },
                    createCanvas: () => ({
                        width: 0,
                        height: 0,
                        getContext: () => null,
                        toDataURL: () => '',
                    }),
                },
            });
            assert.strictEqual(canvasInvoked, false);
            assert.strictEqual(smallResult.mimeType, 'image/png');
            assert.ok(smallResult.base64Data.length > 0);

            const largeJpeg = makeBlobWithSize(DOWNSCALE_THRESHOLD_BYTES + 4096, 'image/jpeg');
            let targetW = 0;
            let targetH = 0;
            const downscaled = await prepareVisionImagePayload(largeJpeg, 'image/jpeg', {
                provider: 'gemini',
                canvasDeps: {
                    createObjectURL: () => 'blob:large-1',
                    revokeObjectURL: () => {},
                    loadImage: async () => ({ naturalWidth: 3072, naturalHeight: 2048 }),
                    createCanvas: () => ({
                        width: 0,
                        height: 0,
                        getContext: () => ({
                            drawImage: (_img, _x, _y, w, h) => {
                                targetW = w;
                                targetH = h;
                            },
                        }),
                        toDataURL: () => 'data:image/jpeg;base64,RE9XTlNDQUxFRA==',
                    }),
                },
            });
            assert.strictEqual(targetW, MAX_VISION_DIMENSION_PX);
            assert.strictEqual(targetH, 1024);
            assert.strictEqual(downscaled.mimeType, 'image/jpeg');
            assert.strictEqual(downscaled.base64Data, 'RE9XTlNDQUxFRA==');
        });

        it('transcodes HEIC via Canvas when supported, and falls back to raw base64 HEIC for Gemini when browser decode fails', async () => {
            const heicBlob = makeBlobWithSize(2048, 'image/heic', 'heic-raw');

            // 1. Browser decodes HEIC -> converts to JPEG
            const transcoded = await prepareVisionImagePayload(heicBlob, 'image/heic', {
                provider: 'gemini',
                canvasDeps: {
                    createObjectURL: () => 'blob:heic-ok',
                    revokeObjectURL: () => {},
                    loadImage: async () => ({ naturalWidth: 1200, naturalHeight: 900 }),
                    createCanvas: () => ({
                        width: 0,
                        height: 0,
                        getContext: () => ({ drawImage: () => {} }),
                        toDataURL: () => 'data:image/jpeg;base64,SEVJQzJKUEc=',
                    }),
                },
            });
            assert.strictEqual(transcoded.mimeType, 'image/jpeg');
            assert.strictEqual(transcoded.base64Data, 'SEVJQzJKUEc=');

            // 2. Browser cannot decode HEIC -> Gemini falls back to raw inline image/heic
            const geminiFallback = await prepareVisionImagePayload(heicBlob, 'image/heic', {
                provider: 'gemini',
                canvasDeps: {
                    createObjectURL: () => 'blob:heic-raw',
                    revokeObjectURL: () => {},
                    loadImage: async () => {
                        throw new Error('HEIC unsupported by browser img');
                    },
                    createCanvas: () => ({
                        width: 0,
                        height: 0,
                        getContext: () => null,
                        toDataURL: () => '',
                    }),
                },
            });
            assert.strictEqual(geminiFallback.mimeType, 'image/heic');
            assert.strictEqual(
                Buffer.from(geminiFallback.base64Data, 'base64').toString('utf8').startsWith('heic-raw'),
                true
            );

            // 3. Non-Gemini provider cannot fall back to raw HEIC
            await assert.rejects(
                () => prepareVisionImagePayload(heicBlob, 'image/heic', { provider: 'openai' }),
                /HEIC\/HEIF images cannot be decoded/
            );
        });

        it('fails fast with a concrete bilingual error when >1.5MB JPEG/PNG/WebP fails Image decode in browser/Canvas mode, while preserving headless fallback', async () => {
            const corruptLargeJpeg = makeBlobWithSize(
                DOWNSCALE_THRESHOLD_BYTES + 4096,
                'image/jpeg',
                'corrupt-jpeg'
            );
            let revoked = false;
            let readBase64Called = false;

            await assert.rejects(
                () =>
                    prepareVisionImagePayload(corruptLargeJpeg, 'image/jpeg', {
                        provider: 'gemini',
                        canvasDeps: {
                            readAsBase64: async () => {
                                readBase64Called = true;
                                return 'SHOULD_NOT_BE_SENT';
                            },
                            createObjectURL: () => 'blob:corrupt-jpeg',
                            revokeObjectURL: () => {
                                revoked = true;
                            },
                            loadImage: async () => {
                                throw new Error('Image decode failed');
                            },
                            createCanvas: () => ({
                                width: 0,
                                height: 0,
                                getContext: () => null,
                                toDataURL: () => '',
                            }),
                        },
                    }),
                /Image file could not be decoded or is corrupted.*画像ファイルを読み込めませんでした/
            );
            assert.strictEqual(revoked, true);
            assert.strictEqual(readBase64Called, false);

            // Headless / Node environment (no Canvas/Image available) still reads base64 cleanly
            const headlessLargePng = makeBlobWithSize(
                DOWNSCALE_THRESHOLD_BYTES + 1024,
                'image/png',
                'headless-png'
            );
            const headlessResult = await prepareVisionImagePayload(headlessLargePng, 'image/png', {
                provider: 'gemini',
            });
            assert.strictEqual(headlessResult.mimeType, 'image/png');
            assert.ok(headlessResult.base64Data.length > 0);
        });
    });

    describe('createVisionAnalysisController', () => {
        it('manages AbortController cancellation, monotonic sequence guards, and status ownership', () => {
            const controller = createVisionAnalysisController();
            const statusUpdates: string[] = [];
            const setStatus = (s: string) => statusUpdates.push(s);

            // Initial clearError does not touch external status (e.g., ⏰ or 📱)
            assert.strictEqual(controller.clearError(setStatus), false);
            assert.deepStrictEqual(statusUpdates, []);

            // Run 1 starts, then is cancelled before resolving
            const run1 = controller.begin();
            assert.strictEqual(controller.getState().inFlight, true);
            assert.strictEqual(controller.isCurrent(run1.seq), true);
            assert.strictEqual(run1.signal.aborted, false);

            const didCancel = controller.cancel({ resetStatus: setStatus });
            assert.strictEqual(didCancel, true);
            assert.strictEqual(run1.signal.aborted, true);
            assert.strictEqual(controller.getState().inFlight, false);
            assert.deepStrictEqual(statusUpdates, ['Ready']);

            // Stale completion or failure from run1 is suppressed
            assert.strictEqual(controller.isCurrent(run1.seq), false);
            assert.strictEqual(controller.complete(run1.seq), false);
            assert.strictEqual(controller.fail(run1.seq), false);

            // Run 2 starts, then Run 3 supersedes Run 2
            const run2 = controller.begin();
            const run3 = controller.begin();
            assert.strictEqual(run2.signal.aborted, true);
            assert.strictEqual(run3.signal.aborted, false);
            assert.strictEqual(controller.complete(run2.seq), false);
            assert.strictEqual(controller.isCurrent(run3.seq), true);

            // Run 3 fails -> visionStatusOwned becomes true, clearError resets to Ready once
            assert.strictEqual(controller.fail(run3.seq), true);
            assert.strictEqual(controller.getState().visionStatusOwned, true);
            assert.strictEqual(controller.clearError(setStatus), true);
            assert.deepStrictEqual(statusUpdates, ['Ready', 'Ready']);
            assert.strictEqual(controller.clearError(setStatus), false);

            // Run 4 fails, then external status (⏰ standby / 📱 wake) takes over -> clearError preserves it
            const run4 = controller.begin();
            assert.strictEqual(controller.fail(run4.seq), true);
            controller.markStatusExternal();
            assert.strictEqual(controller.clearError(setStatus), false);
            assert.strictEqual(statusUpdates.length, 2);

            // Run 5 succeeds -> visionStatusOwned becomes false
            const run5 = controller.begin();
            assert.strictEqual(controller.complete(run5.seq), true);
            assert.strictEqual(controller.getState().visionStatusOwned, false);
            assert.strictEqual(controller.clearError(setStatus), false);
        });

        it('wires external status observer so Vision-owned errors reset to Ready unless superseded by ⏰ or 📱 status', () => {
            const controller = createVisionAnalysisController();
            let currentStatus = 'Ready';
            const setStatus = (next: string) => {
                currentStatus = next;
            };

            // Run fails -> status becomes VISION_ERROR_STATUS (sync helper keeps ownership)
            const failRun = controller.begin();
            assert.strictEqual(syncVisionControllerWithExternalStatus(controller, VISION_ANALYZING_STATUS), false);
            assert.strictEqual(controller.fail(failRun.seq), true);
            currentStatus = VISION_ERROR_STATUS;
            assert.strictEqual(syncVisionControllerWithExternalStatus(controller, currentStatus), false);
            assert.strictEqual(controller.getState().visionStatusOwned, true);

            // Clearing error while Vision still owns status resets to Ready
            assert.strictEqual(controller.clearError(setStatus), true);
            assert.strictEqual(currentStatus, 'Ready');

            // Second failure -> external DJ standby status (⏰) arrives before user dismisses Vision error
            const failRun2 = controller.begin();
            assert.strictEqual(controller.fail(failRun2.seq), true);
            currentStatus = '⏰ Waiting for 23:00 (23:00に再生開始予定)';
            assert.strictEqual(syncVisionControllerWithExternalStatus(controller, currentStatus), true);
            assert.strictEqual(controller.getState().visionStatusOwned, false);

            // Dismissing Vision error preserves ⏰ standby status
            assert.strictEqual(controller.clearError(setStatus), false);
            assert.strictEqual(currentStatus, '⏰ Waiting for 23:00 (23:00に再生開始予定)');

            // Third failure -> external 📱 Wake Spotify status arrives -> clearError preserves 📱
            const failRun3 = controller.begin();
            assert.strictEqual(controller.fail(failRun3.seq), true);
            currentStatus = '📱 Tap "Wake Spotify & Play"';
            assert.strictEqual(syncVisionControllerWithExternalStatus(controller, currentStatus), true);
            assert.strictEqual(controller.clearError(setStatus), false);
            assert.strictEqual(currentStatus, '📱 Tap "Wake Spotify & Play"');
        });
    });

    describe('validateVisionAnalysisOutput', () => {
        it('rejects empty/placeholder output and returns trimmed text', () => {
            assert.throws(() => validateVisionAnalysisOutput(''), /画像から情景を解析できませんでした/);
            assert.throws(
                () => validateVisionAnalysisOutput('No description.'),
                /画像から情景を解析できませんでした/
            );
            assert.strictEqual(
                validateVisionAnalysisOutput('  雨の夜のネオン街に合うアンビエントエレクトロニカ  '),
                '雨の夜のネオン街に合うアンビエントエレクトロニカ'
            );
        });
    });
});
