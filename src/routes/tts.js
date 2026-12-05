// ─── Text-to-Speech Routes (msedge-tts Free API) ─────────
const express = require('express');
const router = express.Router();
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const {
    MAX_TEXT_LENGTH,
    TTS_CONNECTION_TIMEOUT_MS,
    TTS_SYNTHESIS_TIMEOUT_MS,
} = require('../config');

const DEFAULT_VOICE = 'en-US-AriaNeural';
const DEFAULT_FORMAT = 'mp3';
const VOICES_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// Strict allowlists for output formats & SSML prosody values
const FORMAT_MAP = {
    mp3: {
        outputFormat: OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
        contentType: 'audio/mpeg',
    },
    'mp3-hd': {
        outputFormat: OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3,
        contentType: 'audio/mpeg',
    },
    webm: {
        outputFormat: OUTPUT_FORMAT.WEBM_24KHZ_16BIT_MONO_OPUS,
        contentType: 'audio/webm',
    },
};

const VOICE_NAME_REGEX = /^[a-zA-Z]{2,3}-[a-zA-Z]{2,4}(?:-[a-zA-Z0-9]+)+$/;
const RATE_KEYWORDS = new Set(['x-slow', 'slow', 'medium', 'fast', 'x-fast', 'default']);
const PITCH_KEYWORDS = new Set(['x-low', 'low', 'medium', 'high', 'x-high', 'default']);
const VOLUME_KEYWORDS = new Set(['silent', 'x-soft', 'soft', 'medium', 'loud', 'x-loud', 'default']);

let voicesCache = null;
let voicesCacheExpiresAt = 0;
let voicesFetchPromise = null;

/**
 * Escape XML special characters and strip illegal XML 1.0 control characters.
 * Prevents SSML injection and synthesis crashes on characters like &, <, >.
 */
function escapeXml(text) {
    return text
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function validateRate(rate) {
    if (rate === undefined || rate === null || rate === '') return { value: undefined };
    if (typeof rate === 'number') {
        if (!Number.isFinite(rate) || rate < 0.5 || rate > 2.0) {
            return { error: 'Numeric rate must be between 0.5 and 2.0' };
        }
        return { value: rate };
    }
    if (typeof rate !== 'string') {
        return { error: 'Rate must be a string or number' };
    }
    const trimmed = rate.trim();
    if (RATE_KEYWORDS.has(trimmed) || /^[+-]?\d{1,3}%$/.test(trimmed)) {
        return { value: trimmed };
    }
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber >= 0.5 && asNumber <= 2.0) {
        return { value: asNumber };
    }
    return { error: 'Invalid rate. Use keywords (slow, medium, fast), percentage (+20%, -10%), or multiplier (0.5-2.0)' };
}

function validatePitch(pitch) {
    if (pitch === undefined || pitch === null || pitch === '') return { value: undefined };
    if (typeof pitch !== 'string') {
        return { error: 'Pitch must be a string' };
    }
    const trimmed = pitch.trim();
    if (PITCH_KEYWORDS.has(trimmed) || /^[+-]?\d{1,3}(?:Hz|st|%)$/.test(trimmed)) {
        return { value: trimmed };
    }
    return { error: 'Invalid pitch. Use keywords (low, medium, high) or relative values (+50Hz, -2st, +10%)' };
}

function validateVolume(volume) {
    if (volume === undefined || volume === null || volume === '') return { value: undefined };
    if (typeof volume === 'number') {
        if (!Number.isFinite(volume) || volume < 0 || volume > 100) {
            return { error: 'Numeric volume must be between 0 and 100' };
        }
        return { value: volume };
    }
    if (typeof volume !== 'string') {
        return { error: 'Volume must be a string or number' };
    }
    const trimmed = volume.trim();
    if (VOLUME_KEYWORDS.has(trimmed) || /^[+-]?\d{1,3}%$/.test(trimmed)) {
        return { value: trimmed };
    }
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber >= 0 && asNumber <= 100) {
        return { value: asNumber };
    }
    return { error: 'Invalid volume. Use keywords (soft, medium, loud), percentage (+20%, -10%), or 0-100' };
}

function validateTtsParams(params) {
    const rawText = params?.text;
    if (typeof rawText !== 'string' || rawText.trim() === '') {
        return { error: 'A non-empty string "text" parameter is required' };
    }

    const trimmedText = rawText.trim();
    if (trimmedText.length > MAX_TEXT_LENGTH) {
        return { error: `Text exceeds the maximum allowed length of ${MAX_TEXT_LENGTH} characters` };
    }

    const rawVoice = params?.voice;
    let voice = DEFAULT_VOICE;
    if (rawVoice !== undefined && rawVoice !== null && rawVoice !== '') {
        if (typeof rawVoice !== 'string' || !VOICE_NAME_REGEX.test(rawVoice.trim())) {
            return { error: 'Invalid voice format. Example: en-US-AriaNeural' };
        }
        voice = rawVoice.trim();
    }

    const rawFormat = params?.format;
    const formatKey = typeof rawFormat === 'string' && rawFormat.trim() !== ''
        ? rawFormat.trim().toLowerCase()
        : DEFAULT_FORMAT;
    const formatConfig = FORMAT_MAP[formatKey];
    if (!formatConfig) {
        return { error: `Unsupported format. Supported formats: ${Object.keys(FORMAT_MAP).join(', ')}` };
    }

    const rateCheck = validateRate(params?.rate);
    if (rateCheck.error) return { error: rateCheck.error };

    const pitchCheck = validatePitch(params?.pitch);
    if (pitchCheck.error) return { error: pitchCheck.error };

    const volumeCheck = validateVolume(params?.volume);
    if (volumeCheck.error) return { error: volumeCheck.error };

    const prosody = {};
    if (rateCheck.value !== undefined) prosody.rate = rateCheck.value;
    if (pitchCheck.value !== undefined) prosody.pitch = pitchCheck.value;
    if (volumeCheck.value !== undefined) prosody.volume = volumeCheck.value;

    return {
        text: escapeXml(trimmedText),
        voice,
        formatConfig,
        prosody,
    };
}

async function fetchVoicesCached() {
    const now = Date.now();
    if (voicesCache && now < voicesCacheExpiresAt) {
        return voicesCache;
    }

    if (!voicesFetchPromise) {
        voicesFetchPromise = (async () => {
            const tts = new MsEdgeTTS();
            try {
                const rawVoices = await tts.getVoices();
                const normalized = rawVoices.map((v) => ({
                    shortName: v.ShortName,
                    name: v.Name,
                    friendlyName: v.FriendlyName,
                    gender: v.Gender,
                    locale: v.Locale,
                    codec: v.SuggestedCodec,
                }));
                voicesCache = normalized;
                voicesCacheExpiresAt = Date.now() + VOICES_CACHE_TTL_MS;
                return normalized;
            } finally {
                try {
                    tts.close();
                } catch {
                    // ignore close errors
                }
                voicesFetchPromise = null;
            }
        })();
    }

    return voicesFetchPromise;
}

async function handleTtsRequest(req, res, params, isCacheable) {
    const validated = validateTtsParams(params);
    if (validated.error) {
        return res.status(400).json({ error: validated.error });
    }

    const { text, voice, formatConfig, prosody } = validated;

    // Fresh instance per request — avoids shared WebSocket race conditions
    const tts = new MsEdgeTTS({
        connectionTimeoutMs: TTS_CONNECTION_TIMEOUT_MS,
        synthesisTimeoutMs: TTS_SYNTHESIS_TIMEOUT_MS,
    });

    let audioStream = null;
    let cleanedUp = false;
    let startedStreaming = false;
    let clientDisconnected = false;

    function cleanup() {
        if (cleanedUp) return;
        cleanedUp = true;
        try {
            tts.close();
        } catch {
            // ignore close errors during teardown
        }
    }

    const onResponseClose = () => {
        if (!res.writableEnded) {
            clientDisconnected = true;
            if (audioStream && !audioStream.destroyed) {
                audioStream.destroy();
            }
            cleanup();
        }
    };
    res.on('close', onResponseClose);

    try {
        await tts.setMetadata(voice, formatConfig.outputFormat);

        if (clientDisconnected) {
            cleanup();
            return;
        }

        ({ audioStream } = tts.toStream(text, prosody));

        audioStream.on('data', (chunk) => {
            if (clientDisconnected || res.writableEnded) {
                return;
            }

            if (!startedStreaming) {
                startedStreaming = true;
                res.setHeader('Content-Type', formatConfig.contentType);
                res.setHeader('Cache-Control', isCacheable ? 'public, max-age=3600' : 'no-store');
                res.setHeader('X-TTS-Voice', voice);
            }

            const canContinue = res.write(chunk);
            if (!canContinue) {
                audioStream.pause();
                res.once('drain', () => {
                    if (!clientDisconnected && !audioStream.destroyed) {
                        audioStream.resume();
                    }
                });
            }
        });

        audioStream.on('end', () => {
            res.off('close', onResponseClose);
            cleanup();

            if (clientDisconnected || res.writableEnded) {
                return;
            }

            if (!startedStreaming) {
                return res.status(502).json({
                    error: 'No audio data returned by Edge TTS. Check that the voice name is valid.',
                });
            }

            res.end();
        });

        audioStream.on('error', (err) => {
            res.off('close', onResponseClose);
            cleanup();

            if (clientDisconnected || res.writableEnded) {
                return;
            }

            console.error('[TTS] Stream error:', err.message);
            if (!res.headersSent) {
                res.status(502).json({ error: 'TTS generation failed' });
            } else {
                res.end();
            }
        });
    } catch (error) {
        res.off('close', onResponseClose);
        cleanup();

        if (clientDisconnected || res.writableEnded) {
            return;
        }

        console.error('[TTS] Synthesis setup error:', error.message);
        const status = error.message && error.message.includes('voiceLocale') ? 400 : 502;
        if (!res.headersSent) {
            res.status(status).json({
                error: status === 400 ? 'Invalid voice name' : 'Failed to connect to Edge TTS service',
            });
        }
    }
}

// GET /api/voices — list available Microsoft Edge Neural voices (cached)
router.get('/voices', async (req, res) => {
    try {
        let voices = await fetchVoicesCached();

        const locale = typeof req.query.locale === 'string' ? req.query.locale.trim().toLowerCase() : '';
        const gender = typeof req.query.gender === 'string' ? req.query.gender.trim().toLowerCase() : '';

        if (locale) {
            voices = voices.filter((v) => v.locale.toLowerCase().startsWith(locale));
        }
        if (gender) {
            voices = voices.filter((v) => v.gender.toLowerCase() === gender);
        }

        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.json({ count: voices.length, voices });
    } catch (error) {
        console.error('[TTS] Failed to fetch voices:', error.message);
        res.status(502).json({ error: 'Failed to retrieve voice list' });
    }
});

// POST /api/tts — convert text to natural speech audio (JSON body)
router.post('/tts', (req, res) => handleTtsRequest(req, res, req.body || {}, false));

// GET /api/tts — direct URL synthesis (works inside <audio src="..."> tags)
router.get('/tts', (req, res) => handleTtsRequest(req, res, req.query || {}, true));

module.exports = router;
