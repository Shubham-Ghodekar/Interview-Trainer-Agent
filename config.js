/**
 * ============================================================
 *  SAARTHI AI — Frontend Configuration
 *  File: config.js
 *
 *  When served by the Flask backend (python app.py), all AI
 *  calls go through the backend API — no credentials are
 *  ever exposed to the browser.
 *
 *  When opened as a plain file (file://) the app falls back
 *  to the built-in demo mode automatically.
 * ============================================================
 */

window.SAARTHI_CONFIG = {

  /**
   * Backend API base URL.
   * - Flask dev server  →  http://localhost:5000
   * - Same-origin (Flask serves index.html)  →  "" (empty = relative URLs)
   * - IBM Code Engine / Cloud Foundry  →  https://your-app.example.com
   */
  API_BASE: '',   // empty = same origin; change to 'http://localhost:5000' if opening index.html directly

  /**
   * Application metadata
   */
  APP_NAME:    'Saarthi AI',
  APP_VERSION: '2.0.0',

  /**
   * Interview session settings
   */
  MAX_QUESTIONS:      10,
  DEFAULT_DIFFICULTY: 'Medium',

  REQUEST_TIMEOUT_MS: 90000,   // 90 s — core report; deep report uses its own 120 s guard

  /**
   * Feature flags
   */
  FEATURES: {
    RESUME_UPLOAD:        true,
    AI_EVALUATION:        true,
    FINAL_REPORT:         true,
    DOWNLOAD_REPORT:      true,
    MOCK_TIMER:           true,
    WEAK_TOPICS:          true,
    AI_SUGGESTIONS:       true,
    PERSONALIZED_ROADMAP: true,
    CAREER_READINESS:     true,
  },

  /**
   * Timer options (seconds; 0 = disabled)
   */
  TIMER_OPTIONS: [0, 30, 60, 90, 120],
};

/* ── Runtime check: detect backend vs file:// mode ── */
(function detectMode() {
  const isFile = location.protocol === 'file:';
  window.SAARTHI_CONFIG._fileMode = isFile;

  if (isFile) {
    console.warn(
      '%c[Saarthi AI] Opened as a local file.\n' +
      'Backend API unavailable — running in DEMO mode.\n' +
      'Start the Flask server and open http://localhost:5000 for live AI.',
      'color:#f59e0b;font-weight:bold;'
    );
  } else {
    // Probe the health endpoint
    fetch((window.SAARTHI_CONFIG.API_BASE || '') + '/api/health', { signal: AbortSignal.timeout(4000) })
      .then(r => r.json())
      .then(d => {
        if (d.demo_mode) {
          console.warn('%c[Saarthi AI] Backend running in DEMO mode — IBM credentials not set in .env', 'color:#f59e0b;font-weight:bold;');
        } else {
          console.info('%c[Saarthi AI] Backend connected ✓  |  model: ' + d.model, 'color:#10b981;font-weight:bold;');
        }
      })
      .catch(() => console.warn('[Saarthi AI] Backend not reachable — demo mode will be used'));
  }
})();
