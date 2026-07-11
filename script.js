/**
 * ============================================================
 *  SAARTHI AI — Core Application Script
 *  Powered by IBM Granite AI via Flask Backend + watsonx.ai
 *  Version: 2.0.0
 *
 *  All AI operations (question generation, answer evaluation,
 *  final report) are performed by the Python Flask backend
 *  at /api/*. This script handles only UI, state, and fetch.
 *
 *  File-mode fallback: when opened as file://, the built-in
 *  demo generator runs locally so the app always works.
 * ============================================================
 */

'use strict';

/* ==========================================================
   STATE
========================================================== */
const App = {
  currentPage:      'home',
  theme:            'dark',
  interviewProfile: null,    // Populated from the setup form
  questions:        [],      // [{text, type, hint}, …]
  currentQuestion:  0,       // Current question index
  answers:          [],      // [{question, answer, evaluation}, …]
  sessionScores:    [],      // [score, …] — one per answered question
  resumeFile:       null,    // File object from <input type="file">
  resumeSkillSummary: '',    // Returned by /api/upload-resume
  isEvaluating:     false,
};

/* ==========================================================
   API LAYER
   All requests go through apiFetch() which:
     • Uses the API_BASE from config.js
     • Attaches proper headers
     • Falls back to local demo when in file:// mode
========================================================== */

const API = {
  base: () => (window.SAARTHI_CONFIG?.API_BASE || ''),

  /** Generic fetch wrapper — returns parsed JSON or throws */
  async fetch(path, options = {}) {
    const url = this.base() + path;
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(),
                   window.SAARTHI_CONFIG?.REQUEST_TIMEOUT_MS || 60000);
    try {
      const res = await fetch(url, { ...options, signal: ctrl.signal });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      return json;
    } finally {
      clearTimeout(tid);
    }
  },

  /** Health check */
  health() {
    return this.fetch('/api/health');
  },

  /** Upload resume file → skill summary */
  async uploadResume(file) {
    const fd = new FormData();
    fd.append('resume', file);
    return this.fetch('/api/upload-resume', { method: 'POST', body: fd });
  },

  /** Generate interview questions */
  generateQuestions(profile) {
    return this.fetch('/api/generate-questions', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(profile),
    });
  },

  /** Evaluate a single answer */
  evaluateAnswer(payload) {
    return this.fetch('/api/evaluate-answer', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
  },

  /** Generate the final performance report */
  generateReport(payload) {
    return this.fetch('/api/generate-report', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
  },
};

/* ==========================================================
   FILE-MODE LOCAL DEMO
   Active only when opened as file:// (no backend).
   Identical logic to the Flask demo helpers.
========================================================== */
const Demo = {
  isActive() {
    return window.SAARTHI_CONFIG?._fileMode === true;
  },

  delay(min = 800, max = 1800) {
    return new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
  },

  questions(profile) {
    const { jobRole: role = '', targetCompany: company = '',
            interviewType: type = 'Mixed', experience: level = '' } = profile;
    const tech = [
      { text: `Explain OOP core concepts with examples for a ${role}.`, type: 'Technical', hint: 'Encapsulation, Inheritance, Polymorphism, Abstraction.' },
      { text: `REST vs GraphQL — when would you use each at ${company} scale?`, type: 'Technical', hint: 'Query flexibility, over-fetching, performance.' },
      { text: 'Describe SOLID principles with a concrete code example.', type: 'Technical', hint: 'SRP, OCP, LSP, ISP, DIP.' },
      { text: 'How does garbage collection work? What memory leak patterns have you encountered?', type: 'Technical', hint: 'GC algorithms, heap, profiling tools.' },
      { text: 'Design a scalable URL shortener. What components would you include?', type: 'Technical', hint: 'Hashing, caching, horizontal scaling.' },
      { text: `Explain the CAP theorem and its implications at ${company}.`, type: 'Technical', hint: 'Consistency, Availability, Partition Tolerance.' },
      { text: 'Microservices vs monolith — trade-offs and migration challenges?', type: 'Technical', hint: 'Service discovery, inter-service comms, data consistency.' },
    ];
    const hr = [
      { text: `Tell me about yourself and your interest in the ${role} role at ${company}.`, type: 'HR', hint: 'Present → Past → Future. Under 2 minutes.' },
      { text: `Where do you see yourself in 5 years? How does ${company} fit?`, type: 'HR', hint: 'Ambition aligned with company growth.' },
      { text: 'What is your greatest strength? Give a specific example.', type: 'HR', hint: 'Use a quantifiable, real example.' },
      { text: 'How did you respond to critical feedback in the past?', type: 'HR', hint: 'Self-awareness, growth mindset.' },
    ];
    const beh = [
      { text: 'Describe a time you met a very tight deadline.', type: 'Behavioral', hint: 'STAR: Situation, Task, Action, Result.' },
      { text: 'Tell me about a time you disagreed with a manager or teammate.', type: 'Behavioral', hint: 'Empathy, professional communication, resolution.' },
      { text: 'Give an example of leadership without a formal title.', type: 'Behavioral', hint: 'Initiative, influence, measurable outcome.' },
    ];

    let selected;
    if (type === 'Technical')      selected = tech.slice(0, 7);
    else if (type === 'HR')        selected = [...hr, ...beh.slice(0, 2)];
    else                           selected = [...tech.slice(0, 4), ...hr.slice(0, 3), ...beh.slice(0, 3)];
    if (level === 'Fresher')       selected = selected.slice(0, 7);
    return selected;
  },

  evaluation() {
    const score = [6, 7, 8, 9][Math.floor(Math.random() * 4)];
    return {
      success: true, score,
      idealAnswer:   'A strong answer clearly defines the concept, provides structured technical depth, references trade-offs, and ideally includes a concrete example or pseudocode. Top candidates connect their answer to systems they have personally built and acknowledge known limitations.',
      missingPoints: '• Time/space complexity analysis was absent\n• No concrete code example or pseudocode provided\n• Alternative approaches were not compared\n• Industry-standard terminology was underutilised',
      learningTips:  '📚 Read "Designing Data-Intensive Applications" by Kleppmann.\n🎯 Solve 2–3 LeetCode problems daily in this topic area.\n💡 Structure: define → explain → trade-offs → example.\n🔗 IBM Developer: developer.ibm.com',
    };
  },

  report(avgScore) {
    const s = avgScore || 7;
    const d = () => Math.min(10, s + Math.round(Math.random() * 2 - 1));
    return {
      success: true, overallScore: s,
      dimensions:        { technical: d(), communication: d(), confidence: d(), problemSolving: d() },
      strengths:         ['Solid grasp of core technical concepts', 'Structured, articulate communication', 'Clear problem-solving methodology', 'Good awareness of real-world system trade-offs'],
      weaknesses:        ['System design depth needs development', 'Code examples were missing in several answers', 'Behavioural answers lacked quantifiable metrics'],
      recommendedSkills: ['Advanced design patterns and architecture', 'Microservices, event-driven systems, Kafka', 'Data structures and algorithm optimisation', 'Cloud-native development on IBM Cloud', 'STAR-method interview frameworks'],
      roadmap:           ['Week 1–2: Review DSA, OOP, SOLID fundamentals', 'Week 3–4: Deep dive into your role-specific tech stack', 'Week 5–6: Practise system design (YouTube / GitHub)', 'Week 7–8: Mock interviews on Pramp / Interviewing.io', 'Week 9+:  Apply with a polished resume and portfolio'],
      resources:         [
        { name: 'IBM Developer',         icon: 'fa-cloud',    url: 'https://developer.ibm.com' },
        { name: 'LeetCode',              icon: 'fa-code',     url: 'https://leetcode.com' },
        { name: 'System Design Primer',  icon: 'fa-book',     url: 'https://github.com/donnemartin/system-design-primer' },
        { name: 'watsonx.ai Docs',       icon: 'fa-brain',    url: 'https://www.ibm.com/docs/en/watsonx' },
        { name: 'Pramp Mock Interviews', icon: 'fa-users',    url: 'https://www.pramp.com' },
        { name: 'Glassdoor',             icon: 'fa-building', url: 'https://glassdoor.com' },
      ],
    };
  },
};

/* ==========================================================
   CORE AI CALLS — route to backend or local demo
========================================================== */

/**
 * Generate interview questions.
 * @param {object} profile — form fields + resumeSkillSummary
 * @returns {Promise<Array>}
 */
async function aiGenerateQuestions(profile) {
  if (Demo.isActive()) {
    await Demo.delay(1000, 1800);
    return Demo.questions(profile);
  }
  const data = await API.generateQuestions(profile);
  if (!data.questions?.length) throw new Error('Empty question list from API');
  return data.questions;
}

/**
 * Evaluate a single answer.
 * @param {object} payload — { question, questionType, answer, jobRole, targetCompany }
 * @returns {Promise<object>}
 */
async function aiEvaluateAnswer(payload) {
  if (Demo.isActive()) {
    await Demo.delay(1200, 2000);
    return Demo.evaluation();
  }
  return API.evaluateAnswer(payload);
}

/**
 * Generate the final performance report.
 * @param {object} body — { profile, answers, averageScore }
 * @returns {Promise<object>}
 */
async function aiGenerateReport(body) {
  if (Demo.isActive()) {
    await Demo.delay(1400, 2200);
    return Demo.report(body.averageScore);
  }
  return API.generateReport(body);
}

/* ==========================================================
   RESUME UPLOAD — sends file to /api/upload-resume
========================================================== */

function handleFileUpload(e) {
  const file  = e.target.files?.[0];
  if (!file) return;

  const label = document.getElementById('fileLabel');
  const zone  = document.getElementById('fileDropZone');

  const valid = ['application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
  if (!valid.includes(file.type) && !file.name.match(/\.(pdf|docx)$/i)) {
    showToast('Only PDF and DOCX files are supported.', 'error');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('File size must be under 5 MB.', 'error');
    return;
  }

  App.resumeFile = file;
  label.textContent = `✓  ${file.name}  (${(file.size / 1024).toFixed(0)} KB)`;
  zone.style.borderColor = 'var(--accent)';
  zone.style.background  = 'rgba(59,130,246,.05)';
  showToast(`Resume "${file.name}" selected. It will be analysed on submit.`, 'info');
}

function initDragDrop() {
  const zone = document.getElementById('fileDropZone');
  if (!zone) return;
  zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) {
      document.getElementById('resumeUpload').files = e.dataTransfer.files;
      handleFileUpload({ target: { files: e.dataTransfer.files } });
    }
  });
}

/* ==========================================================
   INTERVIEW — START (form submit)
========================================================== */

async function startInterview(e) {
  e.preventDefault();

  App.interviewProfile = {
    fullName:      document.getElementById('fullName').value.trim(),
    email:         document.getElementById('email').value.trim(),
    jobRole:       document.getElementById('jobRole').value,
    experience:    document.getElementById('experience').value,
    targetCompany: document.getElementById('targetCompany').value,
    interviewType: document.getElementById('interviewType').value,
    difficulty:    document.getElementById('difficulty').value,
  };

  const btn = document.querySelector('#interviewForm [type="submit"]');
  const setBtnState = (loading) => {
    btn.disabled = loading;
    btn.innerHTML = loading
      ? '<i class="fas fa-spinner fa-spin"></i> Analysing resume &amp; generating questions…'
      : '<i class="fas fa-rocket"></i> Generate My Interview';
  };

  setBtnState(true);

  try {
    /* ── Step 1: Upload & parse resume (if provided) ── */
    App.resumeSkillSummary = '';
    if (App.resumeFile && !Demo.isActive()) {
      showToast('Uploading resume to IBM Granite for analysis…', 'info');
      try {
        const uploadResult = await API.uploadResume(App.resumeFile);
        App.resumeSkillSummary = uploadResult.skillSummary || '';
        showToast('Resume analysed ✓', 'success');
      } catch (err) {
        console.warn('Resume upload failed — continuing without it:', err.message);
        showToast('Resume analysis failed — proceeding without it.', 'error');
      }
    } else if (App.resumeFile && Demo.isActive()) {
      // Demo mode: simulate resume analysis
      App.resumeSkillSummary = `Skills extracted from ${App.resumeFile.name}: Java, Spring Boot, React, SQL, REST APIs, Docker.`;
      await Demo.delay(500, 900);
    }

    /* ── Step 2: Generate questions ── */
    showToast('IBM Granite is generating your interview questions…', 'info');
    const questions = await aiGenerateQuestions({
      ...App.interviewProfile,
      resumeSkillSummary: App.resumeSkillSummary,
    });

    App.questions       = questions;
    App.currentQuestion = 0;
    App.answers         = [];
    App.sessionScores   = [];

    switchSection('interview-session');
    renderQuestion();
    showToast(`Interview ready! ${App.questions.length} questions generated.`, 'success');

  } catch (err) {
    console.error('startInterview error:', err);
    showToast(`Could not generate questions: ${err.message}`, 'error');
  } finally {
    setBtnState(false);
  }
}

/* ==========================================================
   INTERVIEW — RENDER QUESTION
========================================================== */

function renderQuestion() {
  const q     = App.questions[App.currentQuestion];
  const total = App.questions.length;
  const num   = App.currentQuestion + 1;

  document.getElementById('sessionBadge').textContent =
    `${App.interviewProfile.interviewType} · ${App.interviewProfile.targetCompany} · ${App.interviewProfile.difficulty}`;
  document.getElementById('questionCounter').textContent = `Question ${num} of ${total}`;
  document.getElementById('progressFill').style.width   = `${(num / total) * 100}%`;

  document.getElementById('qTypeBadge').textContent    = q.type;
  document.getElementById('qNum').textContent          = `Q${num}`;
  document.getElementById('questionText').textContent   = q.text;
  document.getElementById('questionHint').textContent   = q.hint ? `💡 Hint: ${q.hint}` : '';

  document.getElementById('userAnswer').value      = '';
  document.getElementById('wordCount').textContent = '0 words';

  hideElement('evaluationCard');
  hideElement('loadingCard');
  showElement('submitAnswerBtn');

  document.getElementById('interview-session')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ==========================================================
   INTERVIEW — SUBMIT & EVALUATE
========================================================== */

async function submitAnswer() {
  const answer = document.getElementById('userAnswer').value.trim();
  if (answer.length < 20) {
    showToast('Please write a more detailed answer (at least 20 characters).', 'error');
    return;
  }
  if (App.isEvaluating) return;
  App.isEvaluating = true;

  hideElement('submitAnswerBtn');
  showElement('loadingCard');

  const q = App.questions[App.currentQuestion];

  try {
    const evalData = await aiEvaluateAnswer({
      question:      q.text,
      questionType:  q.type,
      answer,
      jobRole:       App.interviewProfile.jobRole,
      targetCompany: App.interviewProfile.targetCompany,
    });

    App.answers.push({ question: q.text, answer, evaluation: evalData });
    App.sessionScores.push(evalData.score || 7);
    renderEvaluation(evalData);

  } catch (err) {
    console.error('submitAnswer error:', err);
    showToast(`Evaluation failed: ${err.message}`, 'error');
    showElement('submitAnswerBtn');
  } finally {
    hideElement('loadingCard');
    App.isEvaluating = false;
  }
}

function renderEvaluation(evalData) {
  document.getElementById('evalScoreBadge').textContent  = `${evalData.score}/10`;
  document.getElementById('idealAnswer').textContent      = evalData.idealAnswer || '';
  document.getElementById('missingPoints').innerHTML      = formatBullets(evalData.missingPoints);
  document.getElementById('learningTips').innerHTML       = formatBullets(evalData.learningTips);

  const badge = document.getElementById('evalScoreBadge');
  badge.style.color = evalData.score >= 8 ? '#10b981' : evalData.score >= 6 ? '#f59e0b' : '#ef4444';

  const isLast = App.currentQuestion >= App.questions.length - 1;
  const nextBtn = document.getElementById('nextQuestionBtn');
  nextBtn.innerHTML = isLast
    ? '<i class="fas fa-flag-checkered"></i> See Final Report'
    : '<i class="fas fa-arrow-right"></i> Next Question';

  showElement('evaluationCard');
  document.getElementById('evaluationCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function formatBullets(text) {
  if (!text) return '';
  return text.split('\n')
    .map(l => l.trim()).filter(Boolean)
    .map(l => `<p style="margin-bottom:6px">${l}</p>`)
    .join('');
}

/* ==========================================================
   INTERVIEW — NEXT QUESTION / EARLY END
========================================================== */

function loadNextQuestion() {
  App.currentQuestion++;
  if (App.currentQuestion >= App.questions.length) {
    generateFinalReport();
  } else {
    renderQuestion();
  }
}

function endInterviewEarly() {
  if (App.answers.length === 0) { showPage('home'); return; }
  if (confirm('End the interview early and view a partial report?')) generateFinalReport();
}

/* ==========================================================
   FINAL REPORT
========================================================== */

async function generateFinalReport() {
  switchSection('interview-report');
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Show loading skeleton in score circle
  document.getElementById('overallScoreText').textContent = '…';
  document.getElementById('scoreLabelText').textContent   = 'Generating report…';

  try {
    const reportData = await aiGenerateReport({
      profile:      App.interviewProfile,
      averageScore: calculateAverageScore(),
      answers:      App.answers.map(a => ({
        question: a.question,
        answer:   a.answer,
        score:    a.evaluation?.score || 7,
      })),
    });
    renderReport(reportData);
  } catch (err) {
    console.error('generateFinalReport error:', err);
    showToast('Report generation failed — showing local estimate.', 'error');
    renderReport(Demo.report(calculateAverageScore()));
  }
}

function calculateAverageScore() {
  if (!App.sessionScores.length) return 7;
  return Math.round(App.sessionScores.reduce((a, b) => a + b, 0) / App.sessionScores.length);
}

function renderReport(data) {
  const score = Math.min(10, Math.max(1, data.overallScore || calculateAverageScore()));
  const pct   = Math.round(score * 10);

  // Score circle (SVG stroke animation)
  const arc = document.getElementById('scoreArc');
  if (arc) {
    const circ = 2 * Math.PI * 50;   // r = 50
    arc.style.strokeDashoffset = circ;
    setTimeout(() => {
      arc.style.strokeDashoffset = circ - (pct / 100) * circ;
    }, 300);
  }
  document.getElementById('overallScoreText').textContent = `${pct}%`;
  document.getElementById('scoreLabelText').textContent   =
    score >= 8 ? 'Excellent ✨' : score >= 6 ? 'Good 👍' : score >= 4 ? 'Fair 📈' : 'Needs Work 📚';

  // Dimension bars
  const dims = data.dimensions || {};
  const dimColors  = { technical:'#3b82f6', communication:'#8b5cf6', confidence:'#10b981', problemSolving:'#f59e0b' };
  const dimLabels  = { technical:'Technical Knowledge', communication:'Communication', confidence:'Confidence', problemSolving:'Problem Solving' };
  const dimList = document.getElementById('dimensionList');
  dimList.innerHTML = '';
  Object.entries(dims).forEach(([key, val]) => {
    const w = Math.round(Math.min(10, val) * 10);
    dimList.innerHTML += `
      <div class="dimension-item">
        <div class="dim-header">
          <span class="dim-label">${dimLabels[key] || key}</span>
          <span class="dim-value">${val}/10</span>
        </div>
        <div class="dim-bar">
          <div class="dim-fill" style="width:0%;background:${dimColors[key]}" data-target="${w}%"></div>
        </div>
      </div>`;
  });
  setTimeout(() => {
    document.querySelectorAll('.dim-fill').forEach(el => { el.style.width = el.dataset.target; });
  }, 400);

  // Verdict
  const isReady = score >= 7;
  const verdictDisplay = document.getElementById('verdictDisplay');
  verdictDisplay.className = `verdict-display ${isReady ? 'verdict-ready' : 'verdict-improve'}`;
  verdictDisplay.innerHTML = isReady
    ? `<div style="font-size:2rem;margin-bottom:8px">✅</div>
       <div>Ready for Interview</div>
       <div style="font-size:.8rem;margin-top:6px;opacity:.8">
         You're well-prepared for ${App.interviewProfile?.targetCompany || 'your target'} interviews!
       </div>`
    : `<div style="font-size:2rem;margin-bottom:8px">⚠️</div>
       <div>Needs Improvement</div>
       <div style="font-size:.8rem;margin-top:6px;opacity:.8">
         Follow the learning roadmap below to strengthen your skills.
       </div>`;

  // Lists
  renderList('reportStrengths',  data.strengths         || []);
  renderList('reportWeaknesses', data.weaknesses        || []);
  renderList('reportSkills',     data.recommendedSkills || []);
  renderList('reportRoadmap',    data.roadmap           || []);

  // Resources
  const grid = document.getElementById('resourcesGrid');
  grid.innerHTML = (data.resources || []).map(r =>
    `<div class="resource-chip" onclick="window.open('${r.url}','_blank')">
       <i class="fas ${r.icon}"></i> ${r.name}
     </div>`
  ).join('');

  setTimeout(observeScrollElements, 200);
}

function renderList(id, items) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = items.map(i => `<li>${i}</li>`).join('');
}

/* ==========================================================
   RESTART
========================================================== */

function restartInterview() {
  App.interviewProfile    = null;
  App.questions           = [];
  App.currentQuestion     = 0;
  App.answers             = [];
  App.sessionScores       = [];
  App.resumeFile          = null;
  App.resumeSkillSummary  = '';

  document.getElementById('interviewForm')?.reset();
  const label = document.getElementById('fileLabel');
  if (label) label.textContent = 'Drop your PDF or DOCX here, or click to browse';
  const zone = document.getElementById('fileDropZone');
  if (zone) { zone.style.borderColor = ''; zone.style.background = ''; }

  switchSection('interview-setup');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ==========================================================
   DOWNLOAD REPORT
========================================================== */

function downloadReport() {
  if (!App.answers.length) { showToast('No report data to download yet.', 'error'); return; }
  const p     = App.interviewProfile || {};
  const score = calculateAverageScore();
  const lines = [
    '============================================================',
    '  SAARTHI AI — INTERVIEW PERFORMANCE REPORT',
    `  Generated : ${new Date().toLocaleString()}`,
    '============================================================',
    '',
    `  Candidate  : ${p.fullName  || 'N/A'}`,
    `  Email      : ${p.email     || 'N/A'}`,
    `  Role       : ${p.jobRole   || 'N/A'}`,
    `  Experience : ${p.experience || 'N/A'}`,
    `  Company    : ${p.targetCompany || 'N/A'}`,
    `  Type       : ${p.interviewType || 'N/A'}`,
    `  Difficulty : ${p.difficulty || 'N/A'}`,
    '',
    `  OVERALL SCORE: ${score}/10  (${score >= 7 ? '✅ Ready for Interview' : '⚠ Needs Improvement'})`,
    '',
    '------------------------------------------------------------',
    '  QUESTION & ANSWER SUMMARY',
    '------------------------------------------------------------',
    '',
    ...App.answers.flatMap((a, i) => [
      `  Q${i + 1}: ${a.question}`,
      `  Answer  : ${a.answer}`,
      `  Score   : ${a.evaluation?.score || '—'}/10`,
      '',
    ]),
    '============================================================',
    '  Powered by IBM Granite AI via watsonx.ai',
    '  https://www.ibm.com/watsonx',
    '============================================================',
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href:     url,
    download: `saarthi-report-${(p.fullName || 'candidate').replace(/\s+/g, '-')}.txt`,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Report downloaded successfully!', 'success');
}

/* ==========================================================
   CONTACT FORM
========================================================== */

function submitContact(e) {
  e.preventDefault();
  showToast("Message sent! We'll be in touch soon. 🚀", 'success');
  e.target.reset();
}

/* ==========================================================
   PAGE NAVIGATION
========================================================== */

function showPage(pageId) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-link').forEach(l => {
    l.classList.toggle('active', l.dataset.page === pageId);
  });
  const target = document.getElementById(`page-${pageId}`);
  if (target) {
    target.classList.add('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    App.currentPage = pageId;
    setTimeout(observeScrollElements, 100);
  }
  closeMobileMenu();
}

/* ==========================================================
   THEME
========================================================== */

function toggleTheme() {
  App.theme = App.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', App.theme);
  const icon = document.getElementById('themeIcon');
  if (icon) icon.className = App.theme === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
  localStorage.setItem('saarthi-theme', App.theme);
}

function loadSavedTheme() {
  const saved = localStorage.getItem('saarthi-theme');
  if (saved) {
    App.theme = saved;
    document.documentElement.setAttribute('data-theme', saved);
    const icon = document.getElementById('themeIcon');
    if (icon) icon.className = saved === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
  }
}

/* ==========================================================
   MOBILE MENU
========================================================== */

function toggleMenu() {
  document.getElementById('navLinks')?.classList.toggle('open');
  document.getElementById('hamburger')?.classList.toggle('open');
}

function closeMobileMenu() {
  document.getElementById('navLinks')?.classList.remove('open');
  document.getElementById('hamburger')?.classList.remove('open');
}

/* ==========================================================
   SCROLL ANIMATIONS + COUNTERS
========================================================== */

function observeScrollElements() {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('visible');
        const val = e.target.querySelector('[data-count]');
        if (val && !val.dataset.animated) {
          val.dataset.animated = '1';
          animateCounter(val, parseInt(val.dataset.count), 1600);
        }
      }
    });
  }, { threshold: 0.12 });
  document.querySelectorAll('.animate-on-scroll').forEach(el => observer.observe(el));
}

function animateCounter(el, target, duration) {
  const start = performance.now();
  const tick  = now => {
    const p = Math.min((now - start) / duration, 1);
    el.textContent = Math.round((1 - Math.pow(1 - p, 3)) * target);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* ==========================================================
   NAVBAR SCROLL
========================================================== */

function initNavbarScroll() {
  window.addEventListener('scroll', () => {
    document.getElementById('navbar')?.classList.toggle('scrolled', window.scrollY > 10);
  }, { passive: true });
}

/* ==========================================================
   TYPING ANIMATION (Hero subtitle)
========================================================== */

function initTypingAnimation() {
  const target = document.getElementById('typingTarget');
  if (!target) return;
  const phrases = [
    'Your Intelligent AI Interview Mentor',
    'Ace Technical Interviews with IBM Granite AI',
    'HR, Behavioral & System Design — All in One',
    'Personalised Feedback. Real-time Evaluation.',
  ];
  let pi = 0, ci = 0, del = false;
  target.classList.add('cursor');
  const tick = () => {
    const phrase = phrases[pi];
    if (!del) {
      target.textContent = phrase.slice(0, ++ci);
      if (ci === phrase.length) { del = true; setTimeout(tick, 2200); return; }
      setTimeout(tick, 55);
    } else {
      target.textContent = phrase.slice(0, --ci);
      if (ci === 0) { del = false; pi = (pi + 1) % phrases.length; setTimeout(tick, 400); return; }
      setTimeout(tick, 28);
    }
  };
  setTimeout(tick, 900);
}

/* ==========================================================
   TERMINAL CARD ANIMATION
========================================================== */

function initTerminalAnimation() {
  const questions = [
    'Q: Design a distributed cache. How would you handle cache invalidation at Google scale?',
    "Q: Explain the difference between process and thread. When would you use each?",
    "Q: What is the time complexity of Dijkstra's algorithm and when should you prefer A*?",
    'Q: Walk me through a challenging bug you fixed. What was your debugging process?',
    'Q: How would you architect a real-time notification system for 10 million users?',
  ];
  let idx = 0;
  const el = document.getElementById('termQuestion');
  if (!el) return;
  const typeQ = (text, cb) => {
    let i = 0; el.textContent = '';
    const t = setInterval(() => {
      el.textContent += text[i++];
      if (i === text.length) { clearInterval(t); setTimeout(cb, 3000); }
    }, 38);
  };
  const cycle = () => typeQ(questions[idx++ % questions.length], () => { el.textContent = ''; setTimeout(cycle, 400); });
  setTimeout(cycle, 1000);
}

/* ==========================================================
   WORD COUNT
========================================================== */

function initWordCount() {
  const ta = document.getElementById('userAnswer');
  const wc = document.getElementById('wordCount');
  if (!ta || !wc) return;
  ta.addEventListener('input', () => {
    const n = ta.value.trim().split(/\s+/).filter(Boolean).length;
    wc.textContent = `${n} word${n !== 1 ? 's' : ''}`;
  });
}

/* ==========================================================
   SECTION SWITCHER (within the Interview page)
========================================================== */

function switchSection(id) {
  document.querySelectorAll('.interview-section').forEach(s => s.classList.remove('active-section'));
  document.getElementById(id)?.classList.add('active-section');
}

/* ==========================================================
   DOM HELPERS
========================================================== */

function showElement(id) { const e = document.getElementById(id); if (e) e.style.display = ''; }
function hideElement(id) { const e = document.getElementById(id); if (e) e.style.display = 'none'; }

/* ==========================================================
   TOAST
========================================================== */

let _toastTimer = null;
function showToast(msg, type = 'info') {
  const t = document.getElementById('toast');
  if (!t) return;
  const icons = { success: '✓ ', error: '✕ ', info: 'ℹ ' };
  t.textContent = (icons[type] || '') + msg;
  t.className   = `toast ${type} show`;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
}

/* ==========================================================
   SVG GRADIENT DEF  (for score circle)
========================================================== */

function injectSvgGradient() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'svgDefs';
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  svg.innerHTML = `<defs>
    <linearGradient id="scoreGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%"   stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#8b5cf6"/>
    </linearGradient>
  </defs>`;
  document.body.prepend(svg);
}

/* ==========================================================
   INIT
========================================================== */

document.addEventListener('DOMContentLoaded', () => {
  loadSavedTheme();
  injectSvgGradient();
  initNavbarScroll();
  initTypingAnimation();
  initTerminalAnimation();
  initDragDrop();
  initWordCount();
  observeScrollElements();

  // Close mobile menu on outside click
  document.addEventListener('click', e => {
    const nav    = document.getElementById('navLinks');
    const burger = document.getElementById('hamburger');
    if (nav?.classList.contains('open') && !nav.contains(e.target) && !burger.contains(e.target)) {
      closeMobileMenu();
    }
  });

  setTimeout(observeScrollElements, 300);
});
