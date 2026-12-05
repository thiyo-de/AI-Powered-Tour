// ─── Express Server Entry Point ──────────────────────────
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const {
    APP_NAME,
    APP_VERSION,
    PORT,
    NODE_ENV,
    MAX_TEXT_LENGTH,
    RATE_LIMIT_WINDOW_MS,
    RATE_LIMIT_MAX,
} = require('./config');

// Import routes
const healthRoutes = require('./routes/health');
const ttsRoutes = require('./routes/tts');

const app = express();

// Trust the first reverse proxy (Render, Cloud Run, Cloudflare, etc.)
// so express-rate-limit tracks real client IPs instead of the proxy IP.
app.set('trust proxy', 1);

// ─── Middleware ───────────────────────────────────────────

app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

// Open CORS for public free API usage from any origin
app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept'],
}));

app.use(express.json({ limit: '100kb' }));

const apiLimiter = rateLimit({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/health',
    message: { error: 'Too many requests. Please wait and try again.' },
});

app.use('/api', apiLimiter);

// ─── Routes ──────────────────────────────────────────────
app.use('/api', healthRoutes);
app.use('/api', ttsRoutes);

app.get('/', (req, res) => {
    res.json({
        name: APP_NAME,
        version: APP_VERSION,
        engine: 'msedge-tts',
        cors: '*',
        limits: {
            maxTextLength: MAX_TEXT_LENGTH,
            rateLimitMax: RATE_LIMIT_MAX,
            rateLimitWindowMs: RATE_LIMIT_WINDOW_MS,
        },
        endpoints: {
            health: 'GET /api/health',
            voices: 'GET /api/voices?locale=en-US&gender=Female',
            ttsPost: 'POST /api/tts { text, voice?, rate?, pitch?, volume?, format? }',
            ttsGet: 'GET /api/tts?text=Hello&voice=en-US-AriaNeural&format=mp3',
        },
        formats: ['mp3', 'mp3-hd', 'webm'],
    });
});

app.use((req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request payload is too large' });
    }

    console.error('[Server] Unhandled error:', err.message);
    res.status(500).json({ error: 'An internal error occurred' });
});

// ─── Start Server ────────────────────────────────────────
const server = app.listen(PORT, () => {
    console.log(`\n${'═'.repeat(55)}`);
    console.log(`  🗣️  ${APP_NAME} — v${APP_VERSION}`);
    console.log(`  🌐 http://localhost:${PORT}`);
    console.log(`  📡 Environment: ${NODE_ENV}`);
    console.log(`  ⚡ Engine: msedge-tts (Neural)`);
    console.log(`  🛡️  CORS: * (public)`);
    console.log(`${'═'.repeat(55)}\n`);
});

// Graceful shutdown for Render / container deployments
function shutdown(signal) {
    console.log(`[Server] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
        process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
