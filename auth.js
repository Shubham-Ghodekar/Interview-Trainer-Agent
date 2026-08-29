/**
 * ============================================================
 *  SAARTHI AI — Authentication & Dashboard Module
 *  Handles: login, signup, logout, profile, history, leaderboard
 * ============================================================
 */

'use strict';

/* ==========================================================
   AUTH STATE
========================================================== */
const Auth = {
  user:   null,   // current user object or null
  stats:  null,   // { total, avg_score, best_score }
  history: [],    // raw interview history array
};

/* ==========================================================
   API HELPERS
========================================================== */
const AuthAPI = {
  base: () => (window.SAARTHI_CONFIG?.API_BASE || ''),

  async fetch(path, options = {}) {
    const res  = await fetch(this.base() + path, { credentials: 'include', ...options });
    const json = await res.json();
    return json;
  },

  signup(data)   { return this.fetch('/api/auth/signup',  { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data) }); },
  login(data)    { return this.fetch('/api/auth/login',   { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data) }); },
  logout()       { return this.fetch('/api/auth/logout',  { method:'POST' }); },
  me()           { return this.fetch('/api/auth/me'); },
  updateProfile(data) { return this.fetch('/api/auth/profile', { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data) }); },
  saveInterview(data) { return this.fetch('/api/interviews/save', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data) }); },
  getInterviews()     { return this.fetch('/api/interviews'); },
  deleteInterview(id) { return this.fetch(`/api/interviews/${id}`, { method:'DELETE' }); },
  getLeaderboard()    { return this.fetch('/api/leaderboard'); },
};

/* ==========================================================
   INIT — check session on page load
========================================================== */
async function authInit() {
  try {
    const res = await AuthAPI.me();
    if (res.success) {
      Auth.user  = res.user;
      Auth.stats = res.stats;
      _onLoggedIn(false);
    } else {
      _onLoggedOut();
    }
  } catch (_) {
    _onLoggedOut();
  }
}

/* ==========================================================
   NAVBAR STATE
========================================================== */
function _onLoggedIn(redirect = true) {
  document.getElementById('navLinksGuest').style.display  = 'none';
  document.getElementById('navLinksAuth').style.display   = '';
  document.getElementById('navGuestBtns').style.display   = 'none';
  document.getElementById('navAuthBtns').style.display    = '';
  const nick = document.getElementById('navUsername');
  if (nick) nick.textContent = '@' + (Auth.user?.nickname || '');
  if (redirect) showPage('dashboard');
}

function _onLoggedOut() {
  Auth.user  = null;
  Auth.stats = null;
  Auth.history = [];
  document.getElementById('navLinksGuest').style.display  = '';
  document.getElementById('navLinksAuth').style.display   = 'none';
  document.getElementById('navGuestBtns').style.display   = '';
  document.getElementById('navAuthBtns').style.display    = 'none';
}

/* ==========================================================
   SIGNUP
========================================================== */
async function handleSignup(e) {
  e.preventDefault();
  const btn = document.getElementById('signupBtn');
  const err = document.getElementById('signupError');
  err.style.display = 'none';

  const pw  = document.getElementById('signupPassword').value;
  const cpw = document.getElementById('signupConfirm').value;
  if (pw !== cpw) { _showAuthError(err, 'Passwords do not match.'); return; }

  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating account…';

  try {
    const res = await AuthAPI.signup({
      fullName:        document.getElementById('signupFullName').value.trim(),
      nickname:        document.getElementById('signupNickname').value.trim(),
      email:           document.getElementById('signupEmail').value.trim(),
      password:        pw,
      confirmPassword: cpw,
    });
    if (res.success) {
      Auth.user  = res.user;
      Auth.stats = { total: 0, avg_score: 0, best_score: 0 };
      _onLoggedIn(true);
      showToast('Account created! Welcome to Saarthi AI 🎉', 'success');
      document.getElementById('signupForm').reset();
    } else {
      _showAuthError(err, res.error || 'Signup failed.');
    }
  } catch (_) {
    _showAuthError(err, 'Network error. Please try again.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-user-plus"></i> Create Account';
  }
}

/* ==========================================================
   LOGIN
========================================================== */
async function handleLogin(e) {
  e.preventDefault();
  const btn = document.getElementById('loginBtn');
  const err = document.getElementById('loginError');
  err.style.display = 'none';

  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Signing in…';

  try {
    const res = await AuthAPI.login({
      email:    document.getElementById('loginEmail').value.trim(),
      password: document.getElementById('loginPassword').value,
    });
    if (res.success) {
      Auth.user = res.user;
      const me  = await AuthAPI.me();
      Auth.stats = me.stats || { total: 0, avg_score: 0, best_score: 0 };
      _onLoggedIn(true);
      showToast(`Welcome back, ${Auth.user.full_name.split(' ')[0]}! 👋`, 'success');
      document.getElementById('loginForm').reset();
    } else {
      _showAuthError(err, res.error || 'Login failed.');
    }
  } catch (_) {
    _showAuthError(err, 'Network error. Please try again.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Sign In';
  }
}

/* ==========================================================
   LOGOUT
========================================================== */
async function logoutUser() {
  await AuthAPI.logout().catch(() => {});
  _onLoggedOut();
  showPage('home');
  showToast('Logged out successfully.', 'info');
}

/* ==========================================================
   DASHBOARD
========================================================== */
function renderDashboard() {
  if (!Auth.user) return;
  const u = Auth.user;
  const s = Auth.stats || {};

  // Avatar
  const av = document.getElementById('dashAvatar');
  if (u.avatar_url) {
    av.innerHTML = `<img src="${u.avatar_url}" alt="avatar" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-user\\'></i>'" />`;
  } else {
    av.innerHTML = `<span style="font-size:2rem;font-weight:700;color:var(--accent)">${(u.full_name||'?')[0].toUpperCase()}</span>`;
  }

  document.getElementById('dashFullName').textContent = u.full_name || '—';
  document.getElementById('dashNick').textContent     = '@' + (u.nickname || '');
  document.getElementById('dashEmail').textContent    = u.email || '';

  // Member since
  const since = document.getElementById('dashSince');
  if (u.created_at) {
    const d = new Date(u.created_at);
    since.textContent = 'Member since ' + d.toLocaleDateString('en-IN', { month:'long', year:'numeric' });
  }

  // Stats — normalize stored scores defensively (old records may have been saved as 0-100)
  const rawAvg  = parseFloat(s.avg_score)  || 0;
  const rawBest = parseFloat(s.best_score) || 0;
  const dispAvg  = rawAvg  > 10 ? (rawAvg  / 10).toFixed(1) : rawAvg.toFixed(1);
  const dispBest = rawBest > 10 ? Math.round(rawBest / 10)   : rawBest;
  document.getElementById('statTotal').textContent = s.total  ?? '0';
  document.getElementById('statAvg').textContent   = rawAvg  ? `${dispAvg}/10`  : '—';
  document.getElementById('statBest').textContent  = rawBest ? `${dispBest}/10` : '—';

  // Streak (count consecutive days)
  const streak = _calcStreak(Auth.history);
  document.getElementById('statStreak').textContent = streak ? `${streak} 🔥` : '0';
}

function _calcStreak(history) {
  if (!history || !history.length) return 0;
  const dates = [...new Set(history.map(h => h.date))].sort().reverse();
  let streak = 0;
  let expected = new Date();
  expected.setHours(0, 0, 0, 0);
  for (const d of dates) {
    const dt = new Date(d);
    dt.setHours(0, 0, 0, 0);
    const diff = Math.round((expected - dt) / 86400000);
    if (diff === 0 || diff === 1) { streak++; expected = dt; }
    else break;
  }
  return streak;
}

/* ==========================================================
   EDIT PROFILE
========================================================== */
function openEditProfile() {
  if (!Auth.user) return;
  document.getElementById('editFullName').value  = Auth.user.full_name  || '';
  document.getElementById('editNickname').value  = Auth.user.nickname   || '';
  document.getElementById('editEmail').value     = Auth.user.email      || '';
  document.getElementById('editAvatarUrl').value = Auth.user.avatar_url || '';
  document.getElementById('profileError').style.display = 'none';
  document.getElementById('editProfileModal').style.display = '';
}

function closeEditProfile(e) {
  if (!e || e.target === document.getElementById('editProfileModal')) {
    document.getElementById('editProfileModal').style.display = 'none';
  }
}

async function handleUpdateProfile(e) {
  e.preventDefault();
  const btn = document.getElementById('profileSaveBtn');
  const err = document.getElementById('profileError');
  err.style.display = 'none';
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving…';

  try {
    const res = await AuthAPI.updateProfile({
      fullName:  document.getElementById('editFullName').value.trim(),
      nickname:  document.getElementById('editNickname').value.trim(),
      avatarUrl: document.getElementById('editAvatarUrl').value.trim(),
    });
    if (res.success) {
      Auth.user = res.user;
      document.getElementById('navUsername').textContent = '@' + Auth.user.nickname;
      renderDashboard();
      closeEditProfile();
      showToast('Profile updated! ✓', 'success');
    } else {
      _showAuthError(err, res.error || 'Update failed.');
    }
  } catch (_) {
    _showAuthError(err, 'Network error.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-save"></i> Save Changes';
  }
}

/* ==========================================================
   INTERVIEW HISTORY
========================================================== */
async function loadHistory() {
  if (!Auth.user) return;
  try {
    const res = await AuthAPI.getInterviews();
    if (res.success) {
      Auth.history = res.interviews || [];
      _populateHistoryFilters();
      filterHistory();
    }
  } catch (_) {
    showToast('Could not load history.', 'error');
  }
}

function _populateHistoryFilters() {
  const companies  = [...new Set(Auth.history.map(h => h.company).filter(Boolean))].sort();
  const domains    = [...new Set(Auth.history.map(h => h.domain).filter(Boolean))].sort();
  _fillSelect('historyFilterCompany', companies);
  _fillSelect('historyFilterDomain',  domains);
}

function _fillSelect(id, values) {
  const sel = document.getElementById(id);
  if (!sel) return;
  const first = sel.options[0];
  sel.innerHTML = '';
  sel.appendChild(first);
  values.forEach(v => { const o = document.createElement('option'); o.value = o.textContent = v; sel.appendChild(o); });
}

function filterHistory() {
  const q    = (document.getElementById('historySearch')?.value || '').toLowerCase();
  const comp = document.getElementById('historyFilterCompany')?.value  || '';
  const dom  = document.getElementById('historyFilterDomain')?.value   || '';
  const diff = document.getElementById('historyFilterDifficulty')?.value || '';

  const filtered = Auth.history.filter(h => {
    const match = (h.company||'').toLowerCase().includes(q) ||
                  (h.domain||'').toLowerCase().includes(q)  ||
                  (h.interview_type||'').toLowerCase().includes(q);
    return match
      && (!comp || h.company  === comp)
      && (!dom  || h.domain   === dom)
      && (!diff || h.difficulty === diff);
  });

  renderHistoryList(filtered);
}

function renderHistoryList(list) {
  const container = document.getElementById('historyList');
  const empty     = document.getElementById('historyEmpty');
  if (!container) return;

  if (!list.length) {
    empty.style.display = '';
    // remove old cards
    container.querySelectorAll('.history-card').forEach(el => el.remove());
    return;
  }
  empty.style.display = 'none';
  container.querySelectorAll('.history-card').forEach(el => el.remove());

  list.forEach(h => {
    // Normalize score defensively — old records may have been stored as 0-100
    const rawSc = parseFloat(h.overall_score) || 0;
    const displayScore = rawSc > 10 ? Math.round(rawSc / 10) : rawSc;
    const scoreColor = displayScore >= 8 ? '#10b981' : displayScore >= 6 ? '#f59e0b' : '#ef4444';
    const voiceBadge = h.voice_mode ? '<span class="hist-badge voice-badge"><i class="fas fa-microphone"></i> Voice</span>' : '';
    const card = document.createElement('div');
    card.className = 'history-card glass-card animate-on-scroll';
    card.innerHTML = `
      <div class="hc-header">
        <div class="hc-meta">
          <span class="hist-badge">${h.company || '—'}</span>
          <span class="hist-badge">${h.domain || '—'}</span>
          <span class="hist-badge">${h.difficulty || '—'}</span>
          <span class="hist-badge">${h.interview_type || '—'}</span>
          ${voiceBadge}
        </div>
        <div class="hc-score" style="color:${scoreColor}">${displayScore}/10</div>
      </div>
      <div class="hc-scores">
        <div class="hc-dim"><span>Confidence</span><strong>${h.confidence_score || 0}%</strong></div>
        <div class="hc-dim"><span>Communication</span><strong>${h.communication_score || 0}%</strong></div>
        <div class="hc-dim"><span>Fluency</span><strong>${h.fluency_score || 0}%</strong></div>
        <div class="hc-dim"><span>Grammar</span><strong>${h.grammar_score || 0}%</strong></div>
      </div>
      <div class="hc-footer">
        <span class="hc-date"><i class="fas fa-calendar-alt"></i> ${h.date} ${h.time}</span>
        <div class="hc-actions">
          <button class="btn btn-ghost btn-sm" onclick="downloadHistoryReport(${h.id})">
            <i class="fas fa-download"></i> PDF
          </button>
          <button class="btn btn-sm hc-delete-btn" onclick="deleteHistoryRecord(${h.id}, this)">
            <i class="fas fa-trash"></i>
          </button>
        </div>
      </div>`;
    container.appendChild(card);
  });
  setTimeout(() => window.observeScrollElements?.(), 100);
}

async function deleteHistoryRecord(id, btn) {
  const ok = await showConfirm({
    title: 'Delete Record',
    message: 'Are you sure you want to delete this interview record? This action cannot be undone.',
    confirmText: 'Delete',
    cancelText: 'Cancel',
    icon: '🗑️',
    danger: true,
  });
  if (!ok) return;
  btn.disabled = true;
  try {
    const res = await AuthAPI.deleteInterview(id);
    if (res.success) {
      Auth.history = Auth.history.filter(h => h.id !== id);
      filterHistory();
      showToast('Record deleted.', 'success');
      // refresh stats
      const me = await AuthAPI.me().catch(() => null);
      if (me?.success) Auth.stats = me.stats;
      renderDashboard();
    } else {
      showToast(res.error || 'Delete failed.', 'error');
      btn.disabled = false;
    }
  } catch (_) {
    showToast('Network error.', 'error');
    btn.disabled = false;
  }
}

async function downloadHistoryReport(id) {
  const h = Auth.history.find(x => x.id === id);
  if (!h) return;
  let report = {};
  try { report = JSON.parse(h.report_json || '{}'); } catch (_) {}

  const rawSc       = parseFloat(h.overall_score) || 0;
  const displayScore = rawSc > 10 ? Math.round(rawSc / 10) : rawSc;

  showToast('Generating PDF report…', 'info', 'Download');

  // Build a minimal answers array from stored data for the PDF endpoint
  const answers = [];  // history records don't store individual Q&A — use an empty array

  const profile = {
    fullName:      Auth.user?.full_name      || 'Candidate',
    jobRole:       h.domain                  || '',
    targetCompany: h.company                 || '',
    interviewType: h.interview_type          || '',
    experience:    '',
    difficulty:    h.difficulty              || '',
  };

  const reportData = {
    overallScore:       displayScore,
    dimensions:         report.dimensions        || {},
    strengths:          report.strengths         || [],
    weaknesses:         report.weaknesses        || [],
    recommendedSkills:  report.recommendedSkills || [],
    roadmap:            report.roadmap           || [],
  };

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    // Need at least one dummy answer for the endpoint validation
    const safeAnswers = [{
      question:   `${h.interview_type || 'Interview'} session on ${h.date}`,
      answer:     `Overall Score: ${displayScore}/10`,
      evaluation: { score: displayScore, verdict: 'Assessed' },
    }];

    const resp = await fetch(base + '/api/download-report-pdf', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        profile,
        answers:    safeAnswers,
        reportData,
        date:       `${h.date} ${h.time}`,
      }),
    });

    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const blob     = await resp.blob();
    const url      = URL.createObjectURL(blob);
    const filename = `Saarthi_AI_Report_${h.date}_${(h.company || 'interview').replace(/\s+/g, '_')}.pdf`;
    const a        = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('PDF report downloaded!', 'success', 'Report Downloaded');
  } catch (err) {
    console.error('History PDF error:', err);
    showToast('PDF generation failed. Please try again.', 'error');
  }
}

/* ==========================================================
   LEADERBOARD
========================================================== */
async function loadLeaderboard() {
  const container = document.getElementById('leaderboardRows');
  if (!container) return;
  container.innerHTML = '<div class="lb-loading"><i class="fas fa-spinner fa-spin"></i> Loading…</div>';
  try {
    const res = await AuthAPI.getLeaderboard();
    if (!res.success || !res.leaderboard.length) {
      container.innerHTML = '<div class="lb-loading">No data yet. Complete an interview to appear here!</div>';
      return;
    }
    const medals = ['🥇', '🥈', '🥉'];
    container.innerHTML = res.leaderboard.map((row, i) => {
      const rank    = i + 1;
      const isMe    = Auth.user && row.nickname === Auth.user.nickname;
      const medal   = medals[i] || `#${rank}`;
      const rowCls  = isMe ? 'lb-row lb-row-me' : (rank <= 3 ? 'lb-row lb-row-top' : 'lb-row');
      // Defensive normalization: old DB rows may have score stored as 0-100 instead of 0-10
      const rawAvg  = parseFloat(row.avg_score)  || 0;
      const rawBest = parseFloat(row.best_score) || 0;
      const dispAvg  = rawAvg  > 10 ? (rawAvg  / 10).toFixed(1) : rawAvg.toFixed(1);
      const dispBest = rawBest > 10 ? Math.round(rawBest / 10)   : Math.round(rawBest);
      return `<div class="${rowCls}">
        <span class="lb-rank">${medal}</span>
        <span class="lb-nick">${row.nickname}${isMe ? ' <span class="lb-you">You</span>' : ''}</span>
        <span class="lb-avg">${dispAvg}/10</span>
        <span class="lb-best">${dispBest}/10</span>
        <span class="lb-total">${row.total_interviews}</span>
      </div>`;
    }).join('');
  } catch (_) {
    container.innerHTML = '<div class="lb-loading">Could not load leaderboard.</div>';
  }
}

/* ==========================================================
   SAVE INTERVIEW (called from script.js after report)
========================================================== */
/**
 * Normalize any score value to a canonical 0–10 integer.
 * Handles: 0-10, 0-100 (treated as percentage→÷10), "8/10", "80%", "8", 80
 */
function _normalizeScore10(raw) {
  if (raw == null) return 0;
  // String like "8/10"
  if (typeof raw === 'string') {
    const m = raw.match(/^(\d+(?:\.\d+)?)\s*\/\s*10/);
    if (m) return Math.min(10, Math.max(0, Math.round(parseFloat(m[1]))));
    // String like "80%"
    const pct = raw.match(/^(\d+(?:\.\d+)?)\s*%/);
    if (pct) return Math.min(10, Math.max(0, Math.round(parseFloat(pct[1]) / 10)));
    raw = parseFloat(raw);
  }
  if (isNaN(raw)) return 0;
  // If value > 10, treat as percentage
  if (raw > 10) return Math.min(10, Math.max(0, Math.round(raw / 10)));
  return Math.min(10, Math.max(0, Math.round(raw)));
}

async function saveInterviewToHistory(reportData, profile, voiceScores) {
  if (!Auth.user) return;  // guest — skip silently

  // Average voice scores across all voice answers
  let confAvg = 0, commAvg = 0, fluAvg = 0, gramAvg = 0;
  if (voiceScores && voiceScores.length) {
    const vs = voiceScores.map(x => x.voiceScore);
    confAvg = Math.round(vs.reduce((a, b) => a + (b.confidence       || 0), 0) / vs.length);
    commAvg = Math.round(vs.reduce((a, b) => a + (b.communication    || 0), 0) / vs.length);
    fluAvg  = Math.round(vs.reduce((a, b) => a + (b.fluency          || 0), 0) / vs.length);
    gramAvg = Math.round(vs.reduce((a, b) => a + (b.grammar          || 0), 0) / vs.length);
  }

  // Normalize overallScore to 0-10 canonical scale
  const normalizedScore = _normalizeScore10(reportData?.overallScore);

  const now  = new Date();
  const data = {
    date:               now.toISOString().slice(0, 10),
    time:               now.toTimeString().slice(0, 5),
    company:            profile?.targetCompany  || '',
    domain:             profile?.jobRole        || '',
    difficulty:         profile?.difficulty     || '',
    interviewType:      profile?.interviewType  || '',
    overallScore:       normalizedScore,
    confidenceScore:    confAvg,
    communicationScore: commAvg,
    fluencyScore:       fluAvg,
    grammarScore:       gramAvg,
    clarityScore:       0,
    voiceMode:          (voiceScores && voiceScores.length > 0),
    reportJson:         JSON.stringify(reportData || {}),
  };

  try {
    const res = await AuthAPI.saveInterview(data);
    if (res.success) {
      showToast('Interview saved to your history ✓', 'success');
      // refresh stats silently
      const me = await AuthAPI.me().catch(() => null);
      if (me?.success) { Auth.stats = me.stats; }
    }
  } catch (_) { /* non-critical */ }
}

/* ==========================================================
   HELPERS
========================================================== */
function _showAuthError(el, msg) {
  el.textContent    = msg;
  el.style.display  = '';
}

function togglePw(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  btn.innerHTML = show ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
}
