// ─── Config — Runtime Settings & Defaults ───────────────
require('dotenv').config();

const pkg = require('../package.json');

function parsePositiveInt(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const APP_NAME = 'Free Edge TTS API';
const APP_VERSION = pkg.version || '3.0.0';
const PORT = parsePositiveInt(process.env.PORT, 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';

// Built-in abuse-prevention & synthesis limits
const MAX_TEXT_LENGTH = 5000;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 120;
const TTS_CONNECTION_TIMEOUT_MS = 10 * 1000;
const TTS_SYNTHESIS_TIMEOUT_MS = 30 * 1000;

module.exports = {
    APP_NAME,
    APP_VERSION,
    PORT,
    NODE_ENV,
    MAX_TEXT_LENGTH,
    RATE_LIMIT_WINDOW_MS,
    RATE_LIMIT_MAX,
    TTS_CONNECTION_TIMEOUT_MS,
    TTS_SYNTHESIS_TIMEOUT_MS,
};
