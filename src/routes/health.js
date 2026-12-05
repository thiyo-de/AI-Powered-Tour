// ─── Health Check Routes ─────────────────────────────────
const express = require('express');
const router = express.Router();
const { APP_VERSION } = require('../config');

// Basic health check
router.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: Math.floor(process.uptime()),
        version: APP_VERSION,
        engine: 'msedge-tts',
    });
});

module.exports = router;
