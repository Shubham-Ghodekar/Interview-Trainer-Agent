/**
 * ============================================================
 *  SAARTHI AI — Core Application Script
 *  Powered by Saarthi AI via Flask Backend + watsonx.ai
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
  currentPage:        'home',
  theme:              'dark',
  interviewProfile:   null,    // Populated from the setup form
  questions:          [],      // [{text, type, hint}, …]
  currentQuestion:    0,       // Current question index
  answers:            [],      // [{question, answer, evaluation}, …]
  sessionScores:      [],      // [score, …] — one per answered question
  resumeFile:         null,    // File object from <input type="file">
  resumeSkillSummary: '',      // Returned by /api/upload-resume
  isEvaluating:       false,
  answerMode:         'text',  // 'text' | 'voice'
  voiceScores:        [],      // [{questionIndex, voiceScore}, …]
  timerDuration:      0,       // 0 = no timer; 30/60/90/120 = seconds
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

  /** Generate the fast core performance report */
  generateReport(payload) {
    return this.fetch('/api/generate-report', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
  },

  /** Generate the deep analysis (weakTopics, roadmap, careerReadiness) */
  generateReportDeep(payload) {
    // Use a separate AbortController with a longer timeout for the deep call
    const url  = this.base() + '/api/generate-report-deep';
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), 120000);   // 2 min max
    return fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
      signal:  ctrl.signal,
    })
      .then(r => r.json())
      .finally(() => clearTimeout(tid));
  },

  /** Analyze voice transcript for confidence & communication */
  analyzeVoice(payload) {
    return this.fetch('/api/analyze-voice', {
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
    const pct = s * 10;
    const dim = () => Math.min(100, Math.max(30, pct + Math.round((Math.random() * 30) - 15)));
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
      weakTopics: [
        { topic: 'Java Core',        score: dim(), level: dim() > 74 ? 'strong' : dim() > 49 ? 'medium' : 'weak' },
        { topic: 'Spring Boot',      score: 45,   level: 'weak'   },
        { topic: 'SQL',              score: 52,   level: 'medium' },
        { topic: 'Data Structures',  score: 68,   level: 'medium' },
        { topic: 'System Design',    score: 40,   level: 'weak'   },
        { topic: 'Communication',    score: 81,   level: 'strong' },
        { topic: 'Confidence',       score: 78,   level: 'strong' },
        { topic: 'Problem Solving',  score: 60,   level: 'medium' },
      ],
      topicSuggestions: [
        { topic: 'Spring Boot',    tips: ['Learn REST API development with Spring Boot', 'Practice Dependency Injection', 'Build a CRUD project with JPA'] },
        { topic: 'System Design',  tips: ['Study CAP theorem and trade-offs', 'Practice designing scalable systems', 'Watch Gaurav Sen on YouTube'] },
        { topic: 'SQL',            tips: ['Practice JOIN queries daily', 'Learn GROUP BY and aggregates', 'Study database normalization (1NF–3NF)'] },
      ],
      weeklyRoadmap: [
        { week: 'Week 1', topic: 'Java OOP Fundamentals',    tasks: ['Review classes, interfaces, inheritance', 'Practice 10 OOP problems on LeetCode'] },
        { week: 'Week 2', topic: 'Java Collections & Streams', tasks: ['Master ArrayList, HashMap, LinkedList', 'Practice Stream API and Lambda expressions'] },
        { week: 'Week 3', topic: 'Spring Boot Basics',       tasks: ['Build a REST API with Spring Boot', 'Learn Spring Data JPA with H2/MySQL'] },
        { week: 'Week 4', topic: 'SQL & Databases',          tasks: ['Practice 20 SQL queries with JOINs', 'Study indexing and query optimization'] },
        { week: 'Week 5', topic: 'System Design',            tasks: ['Design URL shortener, Twitter clone', 'Study load balancing and caching'] },
        { week: 'Week 6', topic: 'Mock Interviews',          tasks: ['Do 5 full mock interviews', 'Review and refine answers using STAR method'] },
      ],
      careerReadiness: {
        overallScore:        pct,
        technicalScore:      Math.min(100, Math.max(40, pct - 10)),
        communicationScore:  Math.min(100, Math.max(40, pct + 5)),
        confidenceScore:     Math.min(100, Math.max(40, pct - 5)),
        problemSolvingScore: Math.min(100, Math.max(40, pct)),
        label: pct >= 80 ? 'Excellent Candidate' : pct >= 65 ? 'Interview Ready' : pct >= 50 ? 'Highly Recommended' : 'Needs Improvement',
        summary: pct >= 65
          ? `You demonstrate strong potential for your target role. Focus on the weak areas highlighted below to maximise your chances.`
          : `You are building solid foundations. Follow the personalised roadmap below to reach interview readiness in 6 weeks.`,
      },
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
 * Generate the fast core performance report.
 * @param {object} body — { profile, answers, averageScore }
 * @returns {Promise<object>}
 */
async function aiGenerateReport(body) {
  if (Demo.isActive()) {
    await Demo.delay(800, 1400);
    return Demo.report(body.averageScore);
  }
  return API.generateReport(body);
}

/**
 * Generate the deep analysis section (weakTopics, roadmap, careerReadiness).
 * Called in the background after the core report is already rendered.
 * @param {object} body — same payload as aiGenerateReport
 * @returns {Promise<object>}
 */
async function aiGenerateReportDeep(body) {
  if (Demo.isActive()) {
    await Demo.delay(600, 1000);
    // Deep sections come from the same demo object
    const d = Demo.report(body.averageScore);
    return {
      weakTopics:      d.weakTopics      || [],
      topicSuggestions:d.topicSuggestions|| [],
      weeklyRoadmap:   d.weeklyRoadmap   || [],
      careerReadiness: d.careerReadiness || null,
    };
  }
  return API.generateReportDeep(body);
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

/* ==========================================================
   MOCK INTERVIEW TIMER
========================================================== */

let _timerInterval = null;
let _timerSeconds  = 0;

function startTimer(seconds) {
  stopTimer();
  if (!seconds || seconds <= 0) { hideElement('timerWrap'); return; }

  _timerSeconds = seconds;
  const timerWrap  = document.getElementById('timerWrap');
  const timerLabel = document.getElementById('timerLabel');
  const timerArc   = document.getElementById('timerArc');
  const timerText  = document.getElementById('timerText');
  const warning    = document.getElementById('timerWarning');

  if (!timerWrap) return;
  timerWrap.style.display = '';
  if (warning) warning.style.display = 'none';

  const circ = 2 * Math.PI * 24;   // r=24
  if (timerArc) {
    timerArc.style.strokeDasharray  = circ;
    timerArc.style.strokeDashoffset = 0;
    timerArc.style.stroke = '#3b82f6';
  }
  if (timerLabel) timerLabel.textContent = seconds;
  if (timerText)  timerText.textContent  = 'Time left';

  let remaining = seconds;

  _timerInterval = setInterval(() => {
    remaining--;
    _timerSeconds = remaining;

    const pct = remaining / seconds;
    if (timerArc) {
      timerArc.style.strokeDashoffset = circ * (1 - pct);
      // Colour shift: green → yellow → red
      if (pct > 0.5) {
        timerArc.style.stroke = '#10b981';
      } else if (pct > 0.2) {
        timerArc.style.stroke = '#f59e0b';
      } else {
        timerArc.style.stroke = '#ef4444';
      }
    }
    if (timerLabel) timerLabel.textContent = remaining;

    // 10-second warning
    if (remaining === 10) {
      if (warning) {
        warning.style.display = '';
        const ws = document.getElementById('timerWarnSecs');
        if (ws) ws.textContent = '10';
      }
      showToast('⚠️ Only 10 seconds remaining — wrap up!', 'error');
    }

    if (remaining <= 0) {
      stopTimer();
      _onTimerExpired();
    }
  }, 1000);
}

function stopTimer() {
  if (_timerInterval) { clearInterval(_timerInterval); _timerInterval = null; }
  const warning = document.getElementById('timerWarning');
  if (warning) warning.style.display = 'none';
  const timerWrap = document.getElementById('timerWrap');
  if (timerWrap && !App.timerDuration) timerWrap.style.display = 'none';
}

function _onTimerExpired() {
  hideElement('timerWrap');
  const warning = document.getElementById('timerWarning');
  if (warning) warning.style.display = 'none';

  // Disable all answer inputs
  const ta = document.getElementById('userAnswer');
  if (ta) ta.disabled = true;
  const submitBtn = document.getElementById('submitAnswerBtn');
  if (submitBtn) submitBtn.disabled = true;
  const voiceBtn = document.getElementById('submitVoiceBtn');
  if (voiceBtn) voiceBtn.disabled = true;
  if (_isRecording) stopRecording();

  showToast('⏰ Time is up! Moving to the next question…', 'info');

  // Auto-submit with whatever was typed, or skip if empty
  setTimeout(() => {
    const answer = (document.getElementById('userAnswer')?.value?.trim() || '');
    const voiceAnswer = (document.getElementById('voiceTranscript')?.value?.trim() || '');
    const activeAnswer = App.answerMode === 'voice' ? voiceAnswer : answer;

    if (activeAnswer.length >= 10) {
      // Re-enable for normal submit flow, then auto-submit
      if (ta) ta.disabled = false;
      if (submitBtn) submitBtn.disabled = false;
      if (App.answerMode === 'voice') {
        submitVoiceAnswer();
      } else {
        submitAnswer();
      }
    } else {
      // No answer — record empty and advance
      const q = App.questions[App.currentQuestion];
      App.answers.push({
        question:   q.text,
        answer:     '[Time expired — no answer submitted]',
        evaluation: { score: 0, idealAnswer: 'No answer was provided.', missingPoints: 'Answer was skipped due to timer expiry.', learningTips: 'Practice answering within the time limit.' },
      });
      App.sessionScores.push(0);
      loadNextQuestion();
    }
  }, 800);
}

/* ==========================================================
   INTERVIEW — START (form submit)
========================================================== */

/* ==========================================================
   VALIDATE & READ UNIFIED CONFIG FORM
   Returns the profile object or null if validation fails.
========================================================== */

function _readUnifiedConfig() {
  const fullName     = document.getElementById('fullName')?.value.trim() || '';
  const email        = document.getElementById('email')?.value.trim() || '';
  const jobRole      = document.getElementById('jobRole')?.value || '';
  const experience   = document.getElementById('experience')?.value || '';
  const targetCompany= document.getElementById('targetCompany')?.value || '';
  const interviewType= document.getElementById('interviewType')?.value || '';
  const difficulty   = document.getElementById('difficulty')?.value || '';
  const questionCount= parseInt(document.getElementById('questionCount')?.value || '7', 10);
  const timerDuration= parseInt(document.getElementById('timerDuration')?.value || '0', 10);

  const missing = [];
  if (!fullName)      missing.push('Full Name');
  if (!email)         missing.push('Email');
  if (!jobRole)       missing.push('Job Role');
  if (!experience)    missing.push('Experience Level');
  if (!targetCompany) missing.push('Target Company');
  if (!interviewType) missing.push('Interview Type');
  if (!difficulty)    missing.push('Difficulty');

  if (missing.length) {
    showToast(`Please fill in: ${missing.join(', ')}`, 'error', 'Missing Fields');
    return null;
  }

  return { fullName, email, jobRole, experience, targetCompany, interviewType, difficulty, questionCount, timerDuration };
}

async function startInterview(mode = 'text') {
  const config = _readUnifiedConfig();
  if (!config) return;

  // Store into App state — shared by both text and live interview
  App.interviewProfile = {
    fullName:      config.fullName,
    email:         config.email,
    jobRole:       config.jobRole,
    experience:    config.experience,
    targetCompany: config.targetCompany,
    interviewType: config.interviewType,
    difficulty:    config.difficulty,
    questionCount: config.questionCount,
  };
  App.timerDuration = config.timerDuration;

  // ── Live Interview mode — launch live interview with shared config ──
  if (mode === 'live') {
    // Pass config to the live interview module and navigate
    window._liLaunchWithConfig?.(App.interviewProfile);
    showPage('live-interview');
    return;
  }

  // ── Text Interview mode — continue with existing flow ──
  const textBtn = document.getElementById('startTextInterviewBtn');
  const liveBtn = document.getElementById('startLiveInterviewBtn');
  const setBtnState = (loading) => {
    if (textBtn) {
      textBtn.disabled = loading;
      textBtn.innerHTML = loading
        ? '<i class="fas fa-spinner fa-spin"></i> Generating questions…'
        : '<i class="fas fa-keyboard"></i><span class="unified-btn-main">📝 Start Text Interview</span><span class="unified-btn-sub">Type your answers</span>';
    }
    if (liveBtn) liveBtn.disabled = loading;
  };

  setBtnState(true);

  try {
    /* ── Step 1: Upload & parse resume (if provided) ── */
    App.resumeSkillSummary = '';
    if (App.resumeFile && !Demo.isActive()) {
      showToast('Uploading resume to Saarthi AI for analysis…', 'info');
      try {
        const uploadResult = await API.uploadResume(App.resumeFile);
        App.resumeSkillSummary = uploadResult.skillSummary || '';
        showToast('Resume analysed ✓', 'success');
      } catch (err) {
        console.warn('Resume upload failed — continuing without it:', err.message);
        showToast('Resume analysis failed — proceeding without it.', 'error');
      }
    } else if (App.resumeFile && Demo.isActive()) {
      App.resumeSkillSummary = `Skills extracted from ${App.resumeFile.name}: Java, Spring Boot, React, SQL, REST APIs, Docker.`;
      await Demo.delay(500, 900);
    }

    /* ── Step 2: Generate questions ── */
    showToast('Saarthi AI is generating your interview questions…', 'info');
    const questions = await aiGenerateQuestions({
      ...App.interviewProfile,
      resumeSkillSummary: App.resumeSkillSummary,
    });

    App.questions       = questions.slice(0, config.questionCount);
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

  const ua = document.getElementById('userAnswer');
  if (ua) { ua.value = ''; ua.disabled = false; }
  document.getElementById('wordCount').textContent = '0 words';

  // Reset voice panel for new question
  stopRecording();
  const ta = document.getElementById('voiceTranscript');
  if (ta) ta.value = '';
  _updateVoiceWordCount();
  hideElement('voiceTranscriptBox');
  hideElement('voiceScorecardCard');
  _setVoiceStatus('idle', 'Press Start Recording to begin');
  if (document.getElementById('submitVoiceBtn')) document.getElementById('submitVoiceBtn').disabled = false;
  if (document.getElementById('startRecordBtn')) document.getElementById('startRecordBtn').disabled = false;

  hideElement('evaluationCard');
  hideElement('loadingCard');
  showElement('submitAnswerBtn');

  // Start countdown timer if configured
  startTimer(App.timerDuration || 0);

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

  stopTimer();   // stop countdown on submission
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
  const score = evalData.score ?? 0;
  document.getElementById('evalScoreBadge').textContent  = `${score}/10`;
  document.getElementById('idealAnswer').textContent      = evalData.improved_sample_answer || evalData.idealAnswer || '';
  document.getElementById('missingPoints').innerHTML      = formatBullets(evalData.missingPoints);
  document.getElementById('learningTips').innerHTML       = formatBullets(evalData.learningTips);

  const badge = document.getElementById('evalScoreBadge');
  badge.style.color = score >= 8 ? '#10b981' : score >= 6 ? '#f59e0b' : '#ef4444';

  // Show verdict label if available
  const verdictEl = document.getElementById('evalVerdictLabel');
  if (verdictEl && evalData.verdict) {
    const colors = { 'Correct': '#10b981', 'Partially Correct': '#f59e0b', 'Incorrect': '#ef4444', 'Skipped': '#94a3b8' };
    verdictEl.textContent = evalData.verdict;
    verdictEl.style.color = colors[evalData.verdict] || '#94a3b8';
    verdictEl.style.display = '';
  }

  // ── Fix #5: Render deeper explanation fields ──────────────
  // Concept explanation (shown when score < 7 or concept not understood)
  const conceptSection = document.getElementById('conceptExplainSection');
  const conceptText    = document.getElementById('conceptExplanation');
  if (conceptSection && conceptText) {
    const showConcept = evalData.needs_concept_explanation || (score < 7 && evalData.concept_explanation);
    if (showConcept && evalData.concept_explanation) {
      conceptText.textContent = evalData.concept_explanation;
      conceptSection.style.display = '';
    } else {
      conceptSection.style.display = 'none';
    }
  }

  // What was wrong (only if there are items)
  const wrongSection = document.getElementById('whatWrongSection');
  const wrongText    = document.getElementById('whatWasWrong');
  const wrongItems   = Array.isArray(evalData.what_was_wrong) ? evalData.what_was_wrong.filter(Boolean) : [];
  if (wrongSection && wrongText && wrongItems.length) {
    wrongText.innerHTML = formatBullets(wrongItems);
    wrongSection.style.display = '';
  } else if (wrongSection) {
    wrongSection.style.display = 'none';
  }

  // What was missing
  const missingSection = document.getElementById('whatMissingSection');
  const missingText2   = document.getElementById('whatWasMissing');
  const missingItems   = Array.isArray(evalData.what_was_missing) ? evalData.what_was_missing.filter(Boolean) : [];
  if (missingSection && missingText2 && missingItems.length) {
    missingText2.innerHTML = formatBullets(missingItems);
    missingSection.style.display = '';
  } else if (missingSection) {
    missingSection.style.display = 'none';
  }

  // What you should have said
  const shouldSection = document.getElementById('shouldHaveSaidSection');
  const shouldText    = document.getElementById('whatShouldHaveSaid');
  if (shouldSection && shouldText && evalData.what_you_should_have_said) {
    shouldText.textContent = evalData.what_you_should_have_said;
    shouldSection.style.display = '';
  } else if (shouldSection) {
    shouldSection.style.display = 'none';
  }

  // How to improve
  const improveSection = document.getElementById('howToImproveSection');
  const improveText    = document.getElementById('howToImprove');
  const improveTips    = Array.isArray(evalData.how_to_improve) ? evalData.how_to_improve.filter(Boolean) : [];
  if (improveSection && improveText && improveTips.length) {
    improveText.innerHTML = formatBullets(improveTips);
    improveSection.style.display = '';
  } else if (improveSection) {
    improveSection.style.display = 'none';
  }

  // Communication feedback (only if score was good but communication was weak)
  const commSection = document.getElementById('commFeedbackSection');
  const commText    = document.getElementById('commFeedback');
  if (commSection && commText && evalData.communication_feedback) {
    commText.textContent = evalData.communication_feedback;
    commSection.style.display = '';
  } else if (commSection) {
    commSection.style.display = 'none';
  }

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
  const lines = Array.isArray(text) ? text : String(text).split('\n');
  return lines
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

async function endInterviewEarly() {
  if (App.answers.length === 0) { showPage('home'); return; }
  const ok = await showConfirm({
    title: 'End Interview Early?',
    message: `You have answered ${App.answers.length} question${App.answers.length !== 1 ? 's' : ''} so far. You can still see a partial report.`,
    confirmText: 'End & See Report',
    cancelText: 'Continue Interview',
    icon: '🏳️',
  });
  if (ok) generateFinalReport();
}

/* ==========================================================
   FINAL REPORT
========================================================== */

async function generateFinalReport() {
  switchSection('interview-report');
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Show loading state in score circle
  document.getElementById('overallScoreText').textContent = '…';
  document.getElementById('scoreLabelText').textContent   = 'Generating report…';

  // Show skeleton placeholders on the deep-analysis sections while they load
  _showDeepSectionSkeletons();

  const payload = {
    profile:      App.interviewProfile,
    averageScore: calculateAverageScore(),
    answers:      App.answers.map(a => ({
      question: a.question,
      answer:   a.answer,
      score:    a.evaluation?.score || 7,
    })),
    mentorWeakTopics: App.mentorWeakTopics || [],
  };

  // ── Phase 1: fast core report ──────────────────────────────────────────────
  let coreData;
  try {
    coreData = await aiGenerateReport(payload);
    renderReport(coreData);
    saveInterviewToHistory(coreData, App.interviewProfile, App.voiceScores).catch(() => {});
  } catch (err) {
    console.error('generateFinalReport (core) error:', err);
    showToast('Report generation failed — showing local estimate.', 'error');
    coreData = Demo.report(calculateAverageScore());
    renderReport(coreData);
    saveInterviewToHistory(coreData, App.interviewProfile, App.voiceScores).catch(() => {});
    _hideDeepSectionSkeletons();
    return;   // Don't bother with deep call if core already fell back to demo
  }

  // ── Phase 2: deep analysis (non-blocking, updates sections when ready) ─────
  try {
    const deepData = await aiGenerateReportDeep(payload);
    _renderDeepSections(deepData);
  } catch (err) {
    console.warn('generateFinalReport (deep) error — skipping deep sections:', err);
    _hideDeepSectionSkeletons();
  }
}

/** Show "loading…" placeholders on sections that depend on the deep call. */
function _showDeepSectionSkeletons() {
  const skeleton = `<div class="deep-loading-msg">
    <i class="fas fa-spinner fa-spin" style="margin-right:6px;color:#3b82f6"></i>
    Analysing in depth…
  </div>`;
  ['readinessSection', 'weakSection', 'suggestionsSection', 'weeklyRoadmapSection'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.style.display = '';
      el._originalHTML = el.innerHTML;
      el.innerHTML = skeleton;
    }
  });
}

/** Remove skeleton placeholders (called on deep-call failure). */
function _hideDeepSectionSkeletons() {
  ['readinessSection', 'weakSection', 'suggestionsSection', 'weeklyRoadmapSection'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      if (el._originalHTML !== undefined) el.innerHTML = el._originalHTML;
      el.style.display = 'none';
    }
  });
}

/** Render the sections that come from the deep-analysis endpoint. */
function _renderDeepSections(deepData) {
  if (deepData.careerReadiness) {
    const sec = document.getElementById('readinessSection');
    if (sec) { sec.innerHTML = sec._originalHTML || ''; }
    renderCareerReadiness(deepData.careerReadiness);
  } else {
    const sec = document.getElementById('readinessSection');
    if (sec) sec.style.display = 'none';
  }

  if (deepData.weakTopics && deepData.weakTopics.length) {
    const sec = document.getElementById('weakSection');
    if (sec) { sec.innerHTML = sec._originalHTML || ''; }
    renderWeakTopics(deepData.weakTopics);
  } else {
    const sec = document.getElementById('weakSection');
    if (sec) sec.style.display = 'none';
  }

  if (deepData.topicSuggestions && deepData.topicSuggestions.length) {
    const sec = document.getElementById('suggestionsSection');
    if (sec) { sec.innerHTML = sec._originalHTML || ''; }
    renderTopicSuggestions(deepData.topicSuggestions);
  } else {
    const sec = document.getElementById('suggestionsSection');
    if (sec) sec.style.display = 'none';
  }

  if (deepData.weeklyRoadmap && deepData.weeklyRoadmap.length) {
    const sec = document.getElementById('weeklyRoadmapSection');
    if (sec) { sec.innerHTML = sec._originalHTML || ''; }
    renderWeeklyRoadmap(deepData.weeklyRoadmap);
  } else {
    const sec = document.getElementById('weeklyRoadmapSection');
    if (sec) sec.style.display = 'none';
  }

  setTimeout(observeScrollElements, 200);
}

function calculateAverageScore() {
  if (!App.sessionScores.length) return 7;
  return Math.round(App.sessionScores.reduce((a, b) => a + b, 0) / App.sessionScores.length);
}

function renderReport(data) {
  // Cache the full report data for PDF download
  App._lastReportData = data;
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

  // Deep sections (careerReadiness, weakTopics, topicSuggestions, weeklyRoadmap)
  // are rendered separately by _renderDeepSections() after the async deep call.
  // If the core data already carries them (demo mode), render them now.
  if (data.weakTopics || data.careerReadiness || data.topicSuggestions || data.weeklyRoadmap) {
    _renderDeepSections(data);
  }

  setTimeout(observeScrollElements, 200);
}

function renderList(id, items) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = items.map(i => `<li>${i}</li>`).join('');
}

/* ==========================================================
   CAREER READINESS SCORE
========================================================== */

function renderCareerReadiness(cr) {
  const section = document.getElementById('readinessSection');
  if (!section) return;
  section.style.display = '';

  const score = cr.overallScore || 0;
  const label = cr.label || (score >= 80 ? 'Excellent Candidate' : score >= 65 ? 'Interview Ready' : score >= 50 ? 'Highly Recommended' : 'Needs Improvement');

  // Icon & colour based on label
  const icon    = document.getElementById('readinessIcon');
  const badge   = document.getElementById('readinessBadge');
  const scoreEl = document.getElementById('readinessScore');

  const colours = {
    'Excellent Candidate':  { c: '#10b981', i: 'fa-star' },
    'Highly Recommended':   { c: '#3b82f6', i: 'fa-thumbs-up' },
    'Interview Ready':      { c: '#8b5cf6', i: 'fa-check-circle' },
    'Needs Improvement':    { c: '#f59e0b', i: 'fa-exclamation-circle' },
  };
  const meta = colours[label] || { c: '#3b82f6', i: 'fa-medal' };

  if (icon)    { icon.className  = `fas ${meta.i} readiness-icon`; icon.style.color = meta.c; }
  if (badge)   { badge.textContent = label; badge.style.background = meta.c + '22'; badge.style.color = meta.c; badge.style.borderColor = meta.c + '44'; }
  if (scoreEl) { scoreEl.textContent = `${score}%`; scoreEl.style.color = meta.c; }

  const dims = document.getElementById('readinessDims');
  if (!dims) return;
  const dimData = [
    { label: 'Technical',       value: cr.technicalScore     || 0, color: '#3b82f6' },
    { label: 'Communication',   value: cr.communicationScore || 0, color: '#8b5cf6' },
    { label: 'Confidence',      value: cr.confidenceScore    || 0, color: '#10b981' },
    { label: 'Problem Solving', value: cr.problemSolvingScore|| 0, color: '#f59e0b' },
    { label: 'Career Readiness',value: cr.overallScore       || 0, color: '#ef4444' },
  ];

  dims.innerHTML = dimData.map(d => `
    <div class="readiness-dim-item">
      <div class="rdi-header">
        <span class="rdi-label">${d.label}</span>
        <span class="rdi-value" style="color:${d.color}">${d.value}%</span>
      </div>
      <div class="rdi-bar">
        <div class="rdi-fill" style="width:0%;background:${d.color}" data-target="${d.value}%"></div>
      </div>
    </div>`).join('');

  if (cr.summary) {
    dims.innerHTML += `<p class="readiness-summary">${cr.summary}</p>`;
  }

  setTimeout(() => {
    dims.querySelectorAll('.rdi-fill').forEach(el => { el.style.width = el.dataset.target; });
  }, 400);
}

/* ==========================================================
   WEAK TOPICS DASHBOARD  (Chart.js)
========================================================== */

let _topicBarChart   = null;
let _skillRadarChart = null;

function renderWeakTopics(topics) {
  const section = document.getElementById('weakSection');
  if (!section) return;
  section.style.display = '';

  // Categorise
  const strong = topics.filter(t => t.level === 'strong');
  const medium = topics.filter(t => t.level === 'medium');
  const weak   = topics.filter(t => t.level === 'weak');

  // ── Bar Chart ──
  const barCtx = document.getElementById('topicBarChart');
  if (barCtx) {
    if (_topicBarChart) { _topicBarChart.destroy(); _topicBarChart = null; }
    const barColors = topics.map(t =>
      t.level === 'strong' ? '#10b981' : t.level === 'medium' ? '#f59e0b' : '#ef4444'
    );
    _topicBarChart = new Chart(barCtx, {
      type: 'bar',
      data: {
        labels:   topics.map(t => t.topic),
        datasets: [{
          label:           'Score (%)',
          data:            topics.map(t => t.score),
          backgroundColor: barColors.map(c => c + 'cc'),
          borderColor:     barColors,
          borderWidth:     2,
          borderRadius:    6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: ctx => `Score: ${ctx.parsed.y}%`,
            },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            max: 100,
            ticks: { color: '#94a3b8', callback: v => v + '%' },
            grid:  { color: 'rgba(255,255,255,.05)' },
          },
          x: {
            ticks: { color: '#94a3b8', maxRotation: 30 },
            grid:  { display: false },
          },
        },
      },
    });
  }

  // ── Radar Chart ──
  const radCtx = document.getElementById('skillRadarChart');
  if (radCtx) {
    if (_skillRadarChart) { _skillRadarChart.destroy(); _skillRadarChart = null; }
    _skillRadarChart = new Chart(radCtx, {
      type: 'radar',
      data: {
        labels:   topics.map(t => t.topic),
        datasets: [{
          label:           'Your Score',
          data:            topics.map(t => t.score),
          backgroundColor: 'rgba(59,130,246,.2)',
          borderColor:     '#3b82f6',
          pointBackgroundColor: '#3b82f6',
          pointRadius:     4,
          borderWidth:     2,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: '#94a3b8' } } },
        scales: {
          r: {
            beginAtZero: true,
            max: 100,
            ticks: { color: '#475569', stepSize: 25, backdropColor: 'transparent' },
            grid:  { color: 'rgba(255,255,255,.08)' },
            pointLabels: { color: '#94a3b8', font: { size: 11 } },
            angleLines:  { color: 'rgba(255,255,255,.06)' },
          },
        },
      },
    });
  }

  // ── Topic Cards Grid ──
  const grid = document.getElementById('weakTopicsGrid');
  if (!grid) return;

  const renderGroup = (arr, title, cls, icon) => arr.length
    ? `<div class="wtg-group">
         <div class="wtg-group-title ${cls}"><i class="fas ${icon}"></i> ${title}</div>
         ${arr.map(t => _topicCard(t)).join('')}
       </div>`
    : '';

  grid.innerHTML =
    renderGroup(strong, 'Strong Areas',  'wtg-strong', 'fa-check-circle') +
    renderGroup(medium, 'Medium Areas',  'wtg-medium', 'fa-minus-circle') +
    renderGroup(weak,   'Weak Areas',    'wtg-weak',   'fa-exclamation-circle');

  // Animate progress bars
  setTimeout(() => {
    grid.querySelectorAll('.wt-bar-fill').forEach(el => { el.style.width = el.dataset.target; });
  }, 300);
}

function _topicCard(t) {
  const color = t.level === 'strong' ? '#10b981' : t.level === 'medium' ? '#f59e0b' : '#ef4444';
  const label = t.level === 'strong' ? 'Strong' : t.level === 'medium' ? 'Medium' : 'Needs Work';

  // Enriched fields from Feature 3 (Weakness Map Intelligence)
  const whyWeak   = t.whyWeak   || '';
  const pattern   = t.pattern   || '';
  const priority  = t.priority  != null ? `#${t.priority}` : '';
  const isMentor  = t.isMentorWeak === true;
  const evidence  = Array.isArray(t.evidence) ? t.evidence : [];

  const mentorBadge = isMentor
    ? `<span style="font-size:.7rem;background:#7c5cd822;color:#7c5cd8;border:1px solid #7c5cd844;border-radius:4px;padding:2px 7px;margin-left:6px;">⚑ Mentor Flagged</span>`
    : '';

  const evidenceHtml = evidence.length
    ? `<div class="wt-evidence">
        ${evidence.map(e => `<div class="wt-evidence-item">${e}</div>`).join('')}
       </div>`
    : '';

  const insightHtml = (whyWeak || pattern)
    ? `<div class="wt-insights">
        ${whyWeak ? `<div class="wt-insight-why"><i class="fas fa-exclamation-triangle"></i> ${whyWeak}</div>` : ''}
        ${pattern ? `<div class="wt-insight-pattern"><i class="fas fa-chart-line"></i> ${pattern}</div>` : ''}
       </div>`
    : '';

  return `
    <div class="wt-card${isMentor ? ' wt-card-mentor' : ''}">
      <div class="wt-card-header">
        <span class="wt-topic-name">${t.topic}${mentorBadge}</span>
        <div style="display:flex;align-items:center;gap:8px;">
          ${priority ? `<span style="font-size:.72rem;color:var(--text-muted);">${priority}</span>` : ''}
          <span class="wt-score-badge" style="color:${color};border-color:${color}44;background:${color}18">${t.score}%</span>
        </div>
      </div>
      <div class="wt-bar">
        <div class="wt-bar-fill" style="width:0%;background:${color}" data-target="${t.score}%"></div>
      </div>
      <span class="wt-level-tag" style="background:${color}18;color:${color}">${label}</span>
      ${insightHtml}
      ${evidenceHtml}
    </div>`;
}

/* ==========================================================
   AI IMPROVEMENT SUGGESTIONS
========================================================== */

function renderTopicSuggestions(suggestions) {
  const section = document.getElementById('suggestionsSection');
  if (!section) return;
  section.style.display = '';

  const grid = document.getElementById('suggestionsGrid');
  if (!grid) return;

  grid.innerHTML = suggestions.map(s => `
    <div class="suggestion-card glass-card">
      <div class="sg-header">
        <div class="sg-icon"><i class="fas fa-bullseye"></i></div>
        <h4 class="sg-topic">${s.topic}</h4>
      </div>
      <ul class="sg-tips">
        ${(s.tips || []).map(tip => `
          <li class="sg-tip">
            <i class="fas fa-arrow-right sg-arrow"></i>
            <span>${tip}</span>
          </li>`).join('')}
      </ul>
    </div>`).join('');
}

/* ==========================================================
   PERSONALISED AI ROADMAP
========================================================== */

function renderWeeklyRoadmap(weeks) {
  const section = document.getElementById('roadmapSection');
  if (!section) return;
  section.style.display = '';

  const timeline = document.getElementById('roadmapTimeline');
  if (!timeline) return;

  const colors = ['#3b82f6','#8b5cf6','#10b981','#f59e0b','#ef4444','#06b6d4','#ec4899','#84cc16'];

  timeline.innerHTML = weeks.map((w, i) => `
    <div class="rm-item animate-on-scroll">
      <div class="rm-dot" style="background:${colors[i % colors.length]}">
        <span>${i + 1}</span>
      </div>
      <div class="rm-connector" style="${i < weeks.length - 1 ? 'background:' + colors[i % colors.length] + '44' : 'display:none'}"></div>
      <div class="rm-card glass-card">
        <div class="rm-week" style="color:${colors[i % colors.length]}">${w.week}</div>
        <div class="rm-topic">${w.topic}</div>
        ${w.tasks && w.tasks.length
          ? `<ul class="rm-tasks">${w.tasks.map(task => `<li><i class="fas fa-check rm-check" style="color:${colors[i % colors.length]}"></i>${task}</li>`).join('')}</ul>`
          : ''}
      </div>
    </div>`).join('');

  setTimeout(observeScrollElements, 200);
}

/* ==========================================================
   RESTART
========================================================== */

function restartInterview() {
  stopTimer();
  stopRecording();
  App.interviewProfile    = null;
  App.questions           = [];
  App.currentQuestion     = 0;
  App.answers             = [];
  App.sessionScores       = [];
  App.voiceScores         = [];
  App.resumeFile          = null;
  App.resumeSkillSummary  = '';
  App.answerMode          = 'text';
  App.timerDuration       = 0;

  // Reset voice UI
  setAnswerMode('text');
  const vt = document.getElementById('voiceTranscript');
  if (vt) vt.value = '';
  hideElement('voiceTranscriptBox');
  hideElement('voiceScorecardCard');
  _setVoiceStatus('idle', 'Press Start Recording to begin');

  document.getElementById('interviewForm')?.reset();
  const label = document.getElementById('fileLabel');
  if (label) label.textContent = 'Drop your PDF or DOCX here, or click to browse';
  const zone = document.getElementById('fileDropZone');
  if (zone) { zone.style.borderColor = ''; zone.style.background = ''; }

  // Reset new report sections
  ['readinessSection','weakSection','suggestionsSection','roadmapSection'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  if (_topicBarChart)   { _topicBarChart.destroy();   _topicBarChart   = null; }
  if (_skillRadarChart) { _skillRadarChart.destroy();  _skillRadarChart = null; }

  showPage('live-interview');
}

/* ==========================================================
   DOWNLOAD REPORT
========================================================== */

async function downloadReport() {
  if (!App.answers.length) { showToast('No report data to download yet.', 'error'); return; }
  const p     = App.interviewProfile || {};
  const score = calculateAverageScore();

  // Resolve name/email from auth user if missing from profile
  const fullName = p.fullName || (typeof Auth !== 'undefined' && Auth?.user?.full_name) || 'Candidate';
  const email    = p.email    || (typeof Auth !== 'undefined' && Auth?.user?.email)     || '';
  const profile  = { ...p, fullName, email };

  showToast('Generating PDF report…', 'info', 'Download');

  // Try backend PDF generation first
  try {
    await _downloadBackendPDF(profile, score);
    return;
  } catch (err) {
    console.warn('Backend PDF failed, falling back to HTML:', err);
  }

  // Fallback: HTML report (open in browser → Ctrl+P to save as PDF)
  try {
    _downloadHTMLReport(profile, score, score * 10);
  } catch (e) {
    showToast('Report download failed.', 'error');
  }
}

/**
 * POST report data to /api/download-report-pdf and trigger browser download.
 */
async function _downloadBackendPDF(profile, score) {
  const base = window.SAARTHI_CONFIG?.API_BASE || '';
  const payload = {
    profile,
    answers:     App.answers,
    voiceScores: App.voiceScores || [],
    reportData:  App._lastReportData || { overallScore: score },
    date:        new Date().toLocaleString(),
  };

  const ctrl = new AbortController();
  const tid  = setTimeout(() => ctrl.abort(), 60000);

  let res;
  try {
    res = await fetch(base + '/api/download-report-pdf', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
      signal:  ctrl.signal,
      credentials: 'include',
    });
  } finally {
    clearTimeout(tid);
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }

  const blob     = await res.blob();
  const url      = URL.createObjectURL(blob);
  const filename = `Saarthi_AI_Interview_Report_${(profile.fullName || 'Candidate').replace(/\s+/g, '_')}.pdf`;
  const a        = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('PDF downloaded successfully!', 'success', 'Report Downloaded');
}

/* ==========================================================
   HTML REPORT GENERATOR (for PDF-quality download)
========================================================== */

function _downloadHTMLReport(p, score, pct) {
  const date    = new Date().toLocaleString();
  const readyLabel = pct >= 70 ? 'Interview Ready ✅' : pct >= 50 ? 'Almost Ready 📈' : 'Needs Practice 📚';
  const readyColor = pct >= 70 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444';
  const scoreColor = pct >= 70 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444';

  const qaRows = App.answers.map((a, i) => {
    const s = a.evaluation?.score ?? '—';
    const sc = s >= 8 ? '#10b981' : s >= 6 ? '#f59e0b' : '#ef4444';
    const verdict = a.evaluation?.verdict || '';
    return `<tr>
      <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#374151;font-weight:600;">Q${i+1}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#374151;">${a.question || ''}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-style:italic;">${(a.answer || '').slice(0,200)}${a.answer?.length > 200 ? '…' : ''}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;font-weight:700;color:${sc};text-align:center;">${s}/10</td>
      <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;text-align:center;"><span style="font-size:.75rem;color:${sc};font-weight:600;">${verdict}</span></td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Saarthi AI — Interview Report</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',sans-serif;background:#f9fafb;color:#1f2937;line-height:1.6}
  .wrap{max-width:860px;margin:0 auto;padding:32px 24px}
  .header{background:linear-gradient(135deg,#1d4ed8,#7c3aed);color:#fff;border-radius:16px;padding:32px 36px;margin-bottom:28px}
  .header h1{font-size:1.6rem;font-weight:800;margin-bottom:4px}
  .header p{opacity:.8;font-size:.9rem}
  .meta-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 24px;margin-top:16px}
  .meta-item{font-size:.85rem}.meta-item strong{opacity:.7}
  .score-box{text-align:center;background:#fff;border-radius:12px;padding:24px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin-bottom:20px}
  .score-num{font-size:3rem;font-weight:900;color:${scoreColor}}
  .score-sub{font-size:.9rem;color:#6b7280;margin-top:4px}
  .readiness-badge{display:inline-block;background:${readyColor}22;color:${readyColor};border:1px solid ${readyColor}44;border-radius:999px;padding:6px 18px;font-weight:700;font-size:.9rem;margin-top:10px}
  .section{background:#fff;border-radius:12px;padding:22px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin-bottom:20px}
  .section h2{font-size:1rem;font-weight:700;color:#374151;border-bottom:2px solid #e5e7eb;padding-bottom:10px;margin-bottom:14px}
  table{width:100%;border-collapse:collapse}
  th{background:#f3f4f6;padding:10px 14px;text-align:left;font-size:.8rem;text-transform:uppercase;color:#6b7280;letter-spacing:.05em}
  .footer{text-align:center;font-size:.75rem;color:#9ca3af;margin-top:28px;padding-top:16px;border-top:1px solid #e5e7eb}
  @media print{body{background:#fff}.wrap{padding:0}}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <h1>🧠 Saarthi AI — Interview Performance Report</h1>
    <p>Generated on ${date} · Powered by Saarthi AI</p>
    <div class="meta-grid">
      <div class="meta-item"><strong>Candidate:</strong> ${p.fullName || 'N/A'}</div>
      <div class="meta-item"><strong>Email:</strong> ${p.email || 'N/A'}</div>
      <div class="meta-item"><strong>Role:</strong> ${p.jobRole || 'N/A'}</div>
      <div class="meta-item"><strong>Company:</strong> ${p.targetCompany || 'N/A'}</div>
      <div class="meta-item"><strong>Type:</strong> ${p.interviewType || 'N/A'}</div>
      <div class="meta-item"><strong>Difficulty:</strong> ${p.difficulty || 'N/A'}</div>
    </div>
  </div>

  <div class="score-box">
    <div class="score-num">${pct}%</div>
    <div class="score-sub">Overall Score · ${score}/10</div>
    <div class="readiness-badge">${readyLabel}</div>
  </div>

  <div class="section">
    <h2>📝 Question &amp; Answer Summary</h2>
    <table>
      <thead><tr>
        <th>#</th><th>Question</th><th>Answer (excerpt)</th><th>Score</th><th>Verdict</th>
      </tr></thead>
      <tbody>${qaRows}</tbody>
    </table>
  </div>

  <p class="footer">© ${new Date().getFullYear()} Saarthi AI · watsonx.ai · Open in browser and use Ctrl+P to save as PDF</p>
</div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href:     url,
    download: `saarthi-report-${(p.fullName || 'candidate').replace(/\s+/g, '-')}.html`,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('HTML report downloaded! Open it in a browser and Ctrl+P to save as PDF.', 'success', 'Report Downloaded');
}

/* ==========================================================
   VOICE INTERVIEW MODE ENGINE
========================================================== */

let _recognition = null;   // SpeechRecognition instance
let _isRecording = false;  // recording state guard

/**
 * Switch between text and voice answer modes.
 */
function setAnswerMode(mode) {
  App.answerMode = mode;

  const textPanel  = document.getElementById('textAnswerPanel');
  const voicePanel = document.getElementById('voiceAnswerPanel');
  const textBtn    = document.getElementById('modeTextBtn');
  const voiceBtn   = document.getElementById('modeVoiceBtn');

  if (mode === 'voice') {
    textPanel.style.display  = 'none';
    voicePanel.style.display = '';
    textBtn.classList.remove('active');
    voiceBtn.classList.add('active');
    _initSpeechRecognition();
  } else {
    textPanel.style.display  = '';
    voicePanel.style.display = 'none';
    textBtn.classList.add('active');
    voiceBtn.classList.remove('active');
    stopRecording();
  }
}

/**
 * Initialise the Web Speech API engine.
 * Shows unsupported notice if the browser doesn't support it.
 */
function _initSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const notSupported      = document.getElementById('voiceNotSupported');

  if (!SpeechRecognition) {
    if (notSupported) notSupported.style.display = '';
    document.getElementById('voiceControls').style.display = 'none';
    return;
  }
  if (notSupported) notSupported.style.display = 'none';
}

/**
 * Start microphone recording via Web Speech API.
 */
function startRecording() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) { showToast('Speech recognition not supported. Use Chrome or Edge.', 'error'); return; }
  if (_isRecording) return;

  _recognition = new SpeechRecognition();
  _recognition.continuous      = true;
  _recognition.interimResults  = true;
  _recognition.lang             = 'en-US';

  let finalTranscript = (document.getElementById('voiceTranscript')?.value || '').trim();
  if (finalTranscript) finalTranscript += ' ';

  _recognition.onstart = () => {
    _isRecording = true;
    const startBtn = document.getElementById('startRecordBtn');
    const stopBtn  = document.getElementById('stopRecordBtn');
    const tBox     = document.getElementById('voiceTranscriptBox');
    if (startBtn) startBtn.style.display = 'none';
    if (stopBtn)  stopBtn.style.display  = '';
    if (tBox)     tBox.style.display     = '';
    _setVoiceStatus('recording', 'Recording… speak clearly');
    showToast('Recording started — speak your answer', 'info');
  };

  _recognition.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;   // [0] = best alternative
      if (e.results[i].isFinal) finalTranscript += t + ' ';
      else interim = t;
    }
    const ta = document.getElementById('voiceTranscript');
    if (ta) {
      ta.value = (finalTranscript + interim).trimStart();
      _updateVoiceWordCount();
    }
  };

  _recognition.onerror = (e) => {
    if (e.error === 'not-allowed') {
      showToast('Microphone permission denied. Please allow microphone access.', 'error');
    } else if (e.error !== 'no-speech') {
      showToast(`Voice error: ${e.error}`, 'error');
    }
    stopRecording();
  };

  _recognition.onend = () => {
    if (_isRecording) {
      // Auto-restart for continuous recording
      try { _recognition.start(); } catch (_) { stopRecording(); }
    }
  };

  try {
    _recognition.start();
  } catch (err) {
    showToast('Could not start microphone: ' + err.message, 'error');
  }
}

/**
 * Stop the microphone recording.
 */
function stopRecording() {
  _isRecording = false;
  if (_recognition) {
    try { _recognition.stop(); } catch (_) {}
    _recognition = null;
  }
  const startBtn = document.getElementById('startRecordBtn');
  const stopBtn  = document.getElementById('stopRecordBtn');
  if (startBtn) startBtn.style.display = '';
  if (stopBtn)  stopBtn.style.display  = 'none';
  const transcript = document.getElementById('voiceTranscript')?.value?.trim();
  if (transcript) {
    _setVoiceStatus('ready', 'Recording stopped — review and submit your answer');
  } else {
    _setVoiceStatus('idle', 'Press Start Recording to begin');
  }
}

/**
 * Clear the voice transcript textarea.
 */
function clearVoiceTranscript() {
  const ta = document.getElementById('voiceTranscript');
  if (ta) { ta.value = ''; _updateVoiceWordCount(); }
  _setVoiceStatus('idle', 'Press Start Recording to begin');
}

/** Update word count display for voice transcript. */
function _updateVoiceWordCount() {
  const ta  = document.getElementById('voiceTranscript');
  const wc  = document.getElementById('voiceWordCount');
  if (!ta || !wc) return;
  const n = ta.value.trim().split(/\s+/).filter(Boolean).length;
  wc.textContent = `${n} word${n !== 1 ? 's' : ''}`;
}

/** Set voice status indicator. */
function _setVoiceStatus(state, text) {
  const dot  = document.getElementById('voiceStatusDot');
  const span = document.getElementById('voiceStatusText');
  if (dot)  { dot.className = `voice-status-dot ${state === 'recording' ? 'recording' : state === 'ready' ? 'ready' : ''}`; }
  if (span) span.textContent = text;
}

/**
 * Submit voice answer: evaluate content + analyze voice confidence.
 */
async function submitVoiceAnswer() {
  if (_isRecording) stopRecording();
  stopTimer();   // stop countdown on voice submission

  const transcript = document.getElementById('voiceTranscript')?.value?.trim();
  if (!transcript || transcript.length < 20) {
    showToast('Please record or type at least 20 characters before submitting.', 'error');
    return;
  }
  if (App.isEvaluating) return;
  App.isEvaluating = true;

  document.getElementById('submitVoiceBtn').disabled = true;
  document.getElementById('startRecordBtn').disabled = true;
  showElement('loadingCard');
  hideElement('voiceScorecardCard');

  const q = App.questions[App.currentQuestion];

  try {
    // Run content evaluation AND voice analysis in parallel
    const [evalData, voiceResp] = await Promise.all([
      aiEvaluateAnswer({
        question:      q.text,
        questionType:  q.type,
        answer:        transcript,
        jobRole:       App.interviewProfile.jobRole,
        targetCompany: App.interviewProfile.targetCompany,
      }),
      Demo.isActive()
        ? _demoVoiceScore(transcript)
        : API.analyzeVoice({
            transcript,
            question:      q.text,
            questionType:  q.type,
            jobRole:       App.interviewProfile.jobRole,
            targetCompany: App.interviewProfile.targetCompany,
          }),
    ]);

    App.answers.push({ question: q.text, answer: transcript, evaluation: evalData, isVoice: true });
    App.sessionScores.push(evalData.score || 7);

    const voiceScore = voiceResp.voiceScore || voiceResp;
    App.voiceScores.push({ questionIndex: App.currentQuestion, voiceScore });

    renderEvaluation(evalData);
    renderVoiceScorecard(voiceScore);

  } catch (err) {
    console.error('submitVoiceAnswer error:', err);
    showToast(`Voice evaluation failed: ${err.message}`, 'error');
    document.getElementById('submitVoiceBtn').disabled = false;
    document.getElementById('startRecordBtn').disabled = false;
  } finally {
    hideElement('loadingCard');
    App.isEvaluating = false;
  }
}

/** Demo fallback for voice score when IBM credentials not set. */
function _demoVoiceScore(transcript) {
  const words        = transcript.split(/\s+/).filter(Boolean).length;
  const fillerRx     = /\b(um|uh|er|ah|like|you know|basically|literally|actually)\b/gi;
  const fillerCount  = (transcript.match(fillerRx) || []).length;
  const base         = Math.max(60, 90 - fillerCount * 8);
  return Promise.resolve({
    voiceScore: {
      confidence:       base,
      fluency:          Math.max(55, base - 5),
      communication:    Math.max(55, base - 3),
      speakingSpeed:    words < 30 ? 'Too Slow' : words > 120 ? 'Too Fast' : 'Optimal',
      pronunciation:    Math.min(100, base + 2),
      grammar:          Math.max(60, base - 2),
      clarity:          Math.max(60, base - 4),
      professionalTone: Math.max(55, base - 6),
      fillerWords:      Math.max(0, 100 - fillerCount * 8),
      overallVoiceScore: base,
      suggestions: [
        'Eliminate filler words (um, uh, like) — pause silently instead.',
        'Maintain a steady pace: aim for 130–160 words per minute.',
        'Structure answers: Point → Reason → Example.',
        'Use professional vocabulary matched to your target role.',
        'Practice recording yourself to build vocal confidence.',
      ],
    },
  });
}

/**
 * Render the Voice Confidence Scorecard panel.
 */
function renderVoiceScorecard(vs) {
  const card = document.getElementById('voiceScorecardCard');
  if (!card) return;

  const overall = vs.overallVoiceScore || 0;
  const badge   = document.getElementById('voiceOverallBadge');
  badge.textContent  = `${overall}%`;
  badge.style.color  = overall >= 80 ? '#10b981' : overall >= 60 ? '#f59e0b' : '#ef4444';

  // Numeric metrics
  const numericMetrics = [
    { key: 'confidence',       label: 'Confidence' },
    { key: 'fluency',          label: 'Fluency' },
    { key: 'communication',    label: 'Communication' },
    { key: 'clarity',          label: 'Clarity' },
    { key: 'grammar',          label: 'Grammar' },
    { key: 'professionalTone', label: 'Professional Tone' },
    { key: 'pronunciation',    label: 'Pronunciation' },
    { key: 'fillerWords',      label: 'Filler Word Control' },
  ];

  const tagClass = (v) => v >= 80 ? 'good' : v >= 60 ? 'ok' : 'low';
  const barColor = (v) => v >= 80 ? '#10b981' : v >= 60 ? '#f59e0b' : '#ef4444';

  const grid = document.getElementById('voiceMetricsGrid');
  grid.innerHTML = numericMetrics.map(m => {
    const val = vs[m.key] ?? 0;
    const tag = tagClass(val);
    return `
      <div class="voice-metric-card">
        <div class="vm-label">${m.label}</div>
        <div class="vm-value" style="color:${barColor(val)}">${val}%</div>
        <div class="vm-bar">
          <div class="vm-bar-fill" style="width:0%;background:${barColor(val)}" data-target="${val}%"></div>
        </div>
        <div class="vm-tag ${tag}">${tag === 'good' ? 'Excellent' : tag === 'ok' ? 'Good' : 'Needs Work'}</div>
      </div>`;
  }).join('');

  // Speaking speed card
  const speed = vs.speakingSpeed || 'Optimal';
  const speedTag = speed === 'Optimal' ? 'good' : 'ok';
  grid.innerHTML += `
    <div class="voice-metric-card">
      <div class="vm-label">Speaking Speed</div>
      <div class="vm-value" style="font-size:1.1rem;color:${speed === 'Optimal' ? '#10b981' : '#f59e0b'}">${speed}</div>
      <div class="vm-bar"><div class="vm-bar-fill" style="width:${speed === 'Optimal' ? '85' : '50'}%;background:${speed === 'Optimal' ? '#10b981' : '#f59e0b'}" data-target="${speed === 'Optimal' ? '85' : '50'}%"></div></div>
      <div class="vm-tag ${speedTag}">${speed === 'Optimal' ? 'On Target' : 'Adjust Pace'}</div>
    </div>`;

  // Suggestions
  const sugg = vs.suggestions || [];
  document.getElementById('voiceSuggestions').innerHTML = formatBullets(sugg);

  card.style.display = '';
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // Animate bars after DOM paint
  setTimeout(() => {
    card.querySelectorAll('.vm-bar-fill').forEach(el => { el.style.width = el.dataset.target; });
  }, 200);
}

/* ==========================================================
   CONTACT FORM
========================================================== */

function submitContact(e) {
  e.preventDefault();
  showToast("Thanks! Reach Shubham at shubhamghodekar5775@gmail.com 🚀", 'success');
  e.target.reset();
}

/* ==========================================================
   PAGE NAVIGATION
========================================================== */

function showPage(pageId) {
  // Redirect old 'interview' page references to 'live-interview'
  if (pageId === 'interview') pageId = 'live-interview';

  // Guard: redirect to login if auth required
  const authRequired = ['dashboard','history','leaderboard','live-interview','coding-interview'];
  if (authRequired.includes(pageId) && !Auth.user) {
    pageId = 'login';
  }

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

  // Page-specific loaders
  if (pageId === 'dashboard')        { renderDashboard(); }
  if (pageId === 'history')          { loadHistory(); }
  if (pageId === 'leaderboard')      { loadLeaderboard(); }
  if (pageId === 'live-interview')   { window._liPageInit?.(); }
  if (pageId === 'coding-interview') { initCodingInterviewPage(); }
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
    'Ace Technical Interviews with Saarthi AI',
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
   TOAST — rich notification system
========================================================== */

const _toastQueue = [];
let _toastRunning = false;

function showToast(msg, type = 'info', title = '') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const icons = {
    success: 'fa-check-circle',
    error:   'fa-times-circle',
    warning: 'fa-exclamation-triangle',
    info:    'fa-info-circle',
  };
  const defaultTitles = { success:'Success', error:'Error', warning:'Warning', info:'Info' };
  const toastTitle = title || defaultTitles[type] || 'Info';
  const icon = icons[type] || 'fa-info-circle';

  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', 'alert');
  el.innerHTML = `
    <i class="fas ${icon} toast-icon" aria-hidden="true"></i>
    <div class="toast-body">
      <div class="toast-title">${toastTitle}</div>
      <div class="toast-msg">${msg}</div>
    </div>
    <button class="toast-close" aria-label="Dismiss notification" onclick="this.closest('.toast').remove()">
      <i class="fas fa-times" aria-hidden="true"></i>
    </button>`;

  container.prepend(el);
  // Trigger animation
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));

  const duration = type === 'error' ? 6000 : 4200;
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 450);
  }, duration);
}

/* ==========================================================
   CONFIRMATION DIALOG — replaces browser confirm()
========================================================== */

function showConfirm({ title = 'Confirm', message = 'Are you sure?', confirmText = 'Confirm', cancelText = 'Cancel', icon = '⚠️', danger = false } = {}) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.innerHTML = `
      <div class="confirm-card" role="document">
        <div class="confirm-icon" aria-hidden="true">${icon}</div>
        <div class="confirm-title">${title}</div>
        <div class="confirm-msg">${message}</div>
        <div class="confirm-actions">
          <button class="btn btn-ghost btn-sm" id="confirmCancel">${cancelText}</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm" id="confirmOk">${confirmText}</button>
        </div>
      </div>`;

    document.body.appendChild(overlay);

    const close = (result) => {
      overlay.remove();
      resolve(result);
    };

    overlay.querySelector('#confirmOk').addEventListener('click', () => close(true));
    overlay.querySelector('#confirmCancel').addEventListener('click', () => close(false));
    overlay.addEventListener('click', e => { if (e.target === overlay) close(false); });

    // Trap focus
    overlay.querySelector('#confirmOk').focus();

    // ESC to close
    const onKey = e => { if (e.key === 'Escape') { close(false); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
  });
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

/* ==========================================================
   PAGE LOADER — hide after init
========================================================== */

function hidePageLoader() {
  const loader = document.getElementById('pageLoader');
  if (loader) {
    setTimeout(() => loader.classList.add('hidden'), 900);
  }
}

/* ==========================================================
   HAMBURGER — update aria-expanded
========================================================== */

function toggleMenu() {
  const navG   = document.getElementById('navLinksGuest');
  const navA   = document.getElementById('navLinksAuth');
  const burger = document.getElementById('hamburger');
  const isOpen = navG?.classList.contains('open') || navA?.classList.contains('open');
  navG?.classList.toggle('open');
  navA?.classList.toggle('open');
  burger?.classList.toggle('open');
  if (burger) burger.setAttribute('aria-expanded', String(!isOpen));
}

function closeMobileMenu() {
  document.getElementById('navLinksGuest')?.classList.remove('open');
  document.getElementById('navLinksAuth')?.classList.remove('open');
  const burger = document.getElementById('hamburger');
  burger?.classList.remove('open');
  if (burger) burger.setAttribute('aria-expanded', 'false');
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

  // Check session and update navbar accordingly
  authInit().finally(hidePageLoader);

  // Close mobile menu on outside click
  document.addEventListener('click', e => {
    const navG   = document.getElementById('navLinksGuest');
    const navA   = document.getElementById('navLinksAuth');
    const burger = document.getElementById('hamburger');
    const open   = navG?.classList.contains('open') || navA?.classList.contains('open');
    if (open && !navG?.contains(e.target) && !navA?.contains(e.target) && !burger?.contains(e.target)) {
      closeMobileMenu();
    }
  });

  // Keyboard navigation: Escape closes modals / menus
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeMobileMenu();
      closeEditProfile();
    }
  });

  setTimeout(observeScrollElements, 300);
});

/* ==========================================================
   FEATURE 5: CODING INTERVIEW ROUND
========================================================== */

const CodingInterview = {
  profile:          null,
  questions:        [],
  currentQ:         0,
  submissions:      [],   // [{question, code, language, output, evaluation}]
  currentEval:      null,
  currentOutput:    '',
  currentError:     '',
  currentCompile:   '',
  currentCompileErr: false,
  currentReturnCode: 0,
  javaNotInstalled:  false,
};

function initCodingInterviewPage() {
  // Reset to setup screen when navigating to the page
  // Use class toggling so CSS .coding-section rule (display:none) and
  // .coding-section.active-coding (display:block) are respected
  const setup   = document.getElementById('codingSetup');
  const session = document.getElementById('codingSession');
  const report  = document.getElementById('codingReport');
  if (setup)   { setup.classList.add('active-coding');    setup.style.display   = ''; }
  if (session) { session.classList.remove('active-coding'); session.style.display = 'none'; }
  if (report)  { report.classList.remove('active-coding');  report.style.display  = 'none'; }
  const evalResult  = document.getElementById('ciEvalResult');
  const loadingCard = document.getElementById('ciLoadingCard');
  const outputPanel = document.getElementById('ciOutputPanel');
  if (evalResult)  evalResult.style.display  = 'none';
  if (loadingCard) loadingCard.style.display  = 'none';
  if (outputPanel) outputPanel.style.display  = 'none';
}

async function startCodingInterview() {
  const jobRole    = document.getElementById('ciJobRole')?.value    || '';
  const company    = document.getElementById('ciCompany')?.value    || '';
  const experience = document.getElementById('ciExperience')?.value || '';
  const difficulty = document.getElementById('ciDifficulty')?.value || '';
  const language   = document.getElementById('ciLanguage')?.value   || 'Python';
  const count      = parseInt(document.getElementById('ciCount')?.value  || '3', 10);

  const missing = [];
  if (!jobRole)    missing.push('Job Role');
  if (!company)    missing.push('Target Company');
  if (!experience) missing.push('Experience Level');
  if (!difficulty) missing.push('Difficulty');
  if (missing.length) {
    showToast(`Please fill in: ${missing.join(', ')}`, 'error', 'Missing Fields');
    return;
  }

  CodingInterview.profile = { jobRole, targetCompany: company, experience, difficulty, language, count };
  CodingInterview.questions   = [];
  CodingInterview.currentQ    = 0;
  CodingInterview.submissions = [];
  CodingInterview.currentEval = null;

  // Show session, hide setup (use class toggling for .coding-section CSS rule)
  const _cs = document.getElementById('codingSetup');
  const _cse = document.getElementById('codingSession');
  if (_cs)  { _cs.classList.remove('active-coding');  _cs.style.display = 'none'; }
  if (_cse) { _cse.classList.add('active-coding'); _cse.style.display = ''; }
  document.getElementById('ciLoadingCard').style.display = '';
  document.getElementById('ciLoadingText').textContent   = 'Generating coding questions…';

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/generate-coding-questions', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ jobRole, experience, targetCompany: company, difficulty, language, count }),
    });
    const data = await resp.json();
    if (data.success && data.questions?.length) {
      CodingInterview.questions = data.questions;
    } else {
      throw new Error(data.error || 'No questions returned');
    }
  } catch (err) {
    showToast('Failed to generate questions. Using demo problems.', 'warning', 'Coding');
    CodingInterview.questions = _ciDemoQuestions(language, count);
  }

  document.getElementById('ciLoadingCard').style.display = 'none';
  document.getElementById('ciLangBadge').textContent     = language;
  _ciLoadQuestion(0);
}

// Duplicate-request guard variables — declared here so _ciLoadQuestion can reference them
let _ciRunning    = false;
let _ciSubmitting = false;

function _ciDemoQuestions(lang, count) {
  const q = [
    { id:1, title:'Two Sum', description:'Given an array of integers nums and an integer target, return indices of the two numbers that add up to target.', examples:[{input:'nums = [2,7,11,15], target = 9', output:'[0,1]', explanation:'nums[0] + nums[1] = 9'}], constraints:['2 <= nums.length <= 10^4'], hints:['Use a hash map'], difficulty:'Easy', type:'Array', timeComplexity:'O(n)', spaceComplexity:'O(n)' },
    { id:2, title:'Valid Parentheses', description:'Given a string containing brackets, determine if the string is valid.', examples:[{input:'s="()[]{}"', output:'true', explanation:'All matched'}], constraints:['1 <= s.length <= 10^4'], hints:['Use a stack'], difficulty:'Easy', type:'Stack', timeComplexity:'O(n)', spaceComplexity:'O(n)' },
    { id:3, title:'Fibonacci Number', description:'Given n, return the nth Fibonacci number. F(0) = 0, F(1) = 1, F(n) = F(n-1) + F(n-2).', examples:[{input:'n = 5', output:'5', explanation:'0,1,1,2,3,5'}], constraints:['0 <= n <= 30'], hints:['Use dynamic programming or memoization'], difficulty:'Easy', type:'DP', timeComplexity:'O(n)', spaceComplexity:'O(1)' },
  ];
  return q.slice(0, count);
}

function _ciLoadQuestion(index) {
  const q = CodingInterview.questions[index];
  if (!q) return;

  CodingInterview.currentQ          = index;
  CodingInterview.currentEval       = null;
  CodingInterview.currentOutput     = '';
  CodingInterview.currentError      = '';
  CodingInterview.currentCompile    = '';
  CodingInterview.currentCompileErr  = false;
  CodingInterview.currentReturnCode  = 0;
  CodingInterview.javaNotInstalled   = false;
  // Reset duplicate-request guards for the new question
  _ciRunning    = false;
  _ciSubmitting = false;

  // Hide explain panel
  const explainPanel = document.getElementById('ciExplainPanel');
  if (explainPanel) explainPanel.style.display = 'none';

  // Update header
  document.getElementById('ciQCounter').textContent = `Q ${index + 1} / ${CodingInterview.questions.length}`;

  // Update problem
  document.getElementById('ciProbTitle').textContent = q.title || `Question ${index + 1}`;
  document.getElementById('ciDiffBadge').textContent = q.difficulty || 'Medium';
  document.getElementById('ciProbDesc').textContent  = q.description || '';

  // Examples
  const exEl = document.getElementById('ciProbExamples');
  if (exEl && q.examples?.length) {
    exEl.innerHTML = q.examples.slice(0,2).map(ex => `
      <div style="background:rgba(0,0,0,.2);border-radius:8px;padding:10px 14px;margin-top:8px;font-family:'JetBrains Mono',monospace;font-size:.82rem;">
        <div><strong style="color:#3b82f6;">Input:</strong> ${ex.input}</div>
        <div><strong style="color:#10b981;">Output:</strong> ${ex.output}</div>
        ${ex.explanation ? `<div style="color:var(--text-muted);margin-top:4px;">${ex.explanation}</div>` : ''}
      </div>`).join('');
  }

  // Constraints
  const conEl = document.getElementById('ciProbConstraints');
  if (conEl && q.constraints?.length) {
    conEl.innerHTML = `<div style="margin-top:10px;font-size:.82rem;color:var(--text-muted);"><strong>Constraints:</strong><ul style="margin:4px 0 0 18px;">${q.constraints.map(c => `<li>${c}</li>`).join('')}</ul></div>`;
  }

  // Hints
  const hintPanel = document.getElementById('ciHintPanel');
  if (hintPanel && q.hints?.length) {
    hintPanel.innerHTML = q.hints.map((h, i) => `<div>💡 Hint ${i+1}: ${h}</div>`).join('');
  }
  document.getElementById('ciHintToggleBtn').textContent = '💡 Show Hint';
  document.getElementById('ciHintPanel').style.display = 'none';

  // Clear editor and output
  const editor = document.getElementById('ciCodeEditor');
  if (editor) editor.value = _ciCodeStarter(CodingInterview.profile?.language || 'Python', q.title);
  document.getElementById('ciOutputPanel').style.display = 'none';
  document.getElementById('ciEvalResult').style.display  = 'none';
  document.getElementById('ciNextBtn').style.display     = 'none';
  document.getElementById('ciFinishCodingBtn').style.display = 'none';

  const submitBtn = document.getElementById('ciSubmitBtn');
  if (submitBtn) submitBtn.disabled = false;
}

function _ciCodeStarter(lang, title) {
  const safeName = (title || 'solution').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
  const starters = {
    'Python':     `def ${safeName}(nums, target):\n    # Write your solution here\n    pass\n\n# Test your solution\nprint(${safeName}([2, 7, 11, 15], 9))`,
    'Java':       `public class Solution {\n    public int[] ${safeName}(int[] nums, int target) {\n        // Write your solution here\n        return new int[]{};\n    }\n}`,
    'JavaScript': `function ${safeName}(nums, target) {\n    // Write your solution here\n}\n\nconsole.log(${safeName}([2, 7, 11, 15], 9));`,
    'C++':        `#include <vector>\nusing namespace std;\n\nclass Solution {\npublic:\n    vector<int> ${safeName}(vector<int>& nums, int target) {\n        // Write your solution here\n        return {};\n    }\n};`,
    'C':          `#include <stdio.h>\n\nvoid ${safeName}() {\n    // Write your solution here\n}\n\nint main() {\n    ${safeName}();\n    return 0;\n}`,
  };
  return starters[lang] || `// Write your ${lang} solution here\n`;
}

function toggleCodingHint() {
  const panel  = document.getElementById('ciHintPanel');
  const btn    = document.getElementById('ciHintToggleBtn');
  if (!panel) return;
  const showing = panel.style.display !== 'none';
  panel.style.display = showing ? 'none' : 'block';
  if (btn) btn.innerHTML = showing
    ? '<i class="fas fa-lightbulb"></i> Show Hint'
    : '<i class="fas fa-lightbulb"></i> Hide Hint';
}

async function runCode() {
  if (_ciRunning) { showToast('Already running…', 'info'); return; }
  const code      = document.getElementById('ciCodeEditor')?.value || '';
  const language  = CodingInterview.profile?.language || 'Python';
  const testInput = document.getElementById('ciTestInput')?.value  || '';

  if (!code.trim()) { showToast('Write some code first!', 'warning'); return; }

  _ciRunning = true;
  const runBtn = document.getElementById('ciRunBtn');
  if (runBtn) { runBtn.disabled = true; runBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Running…'; }

  document.getElementById('ciOutputPanel').style.display = '';
  document.getElementById('ciOutputText').textContent    = 'Compiling and running…';
  document.getElementById('ciOutputText').style.color    = 'var(--text-muted)';

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/execute-code', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ code, language, testInput }),
    });
    const data = await resp.json();

    // Store all execution data for later evaluation/explanation
    CodingInterview.currentOutput      = data.output        || '';
    CodingInterview.currentError       = data.error         || '';
    CodingInterview.currentCompile     = data.compileOutput || '';
    CodingInterview.currentCompileErr  = data.compileError  || false;
    CodingInterview.currentReturnCode  = data.returnCode    ?? 0;
    CodingInterview.javaNotInstalled   = data.javaNotInstalled || false;

    const outEl = document.getElementById('ciOutputText');

    if (data.compileError) {
      // Compilation error — show in red with compile output
      outEl.style.color = '#ef4444';
      outEl.textContent = data.error || 'Compilation failed';
    } else if (data.error && data.error.trim() && !data.error.startsWith('[')) {
      // Runtime error
      outEl.style.color = '#ef4444';
      outEl.textContent = `Runtime Error:\n${data.error}`;
    } else if (data.error && data.error.startsWith('[')) {
      // Execution unavailable (Java not installed / other language)
      outEl.style.color = '#f59e0b';
      outEl.textContent = data.error;
    } else if (data.output) {
      outEl.style.color = '#10b981';
      outEl.textContent = data.output;
    } else {
      outEl.style.color = 'var(--text-muted)';
      outEl.textContent = '(no output)';
    }

    if (data.executionTime > 0) {
      outEl.textContent += `\n\n[Execution time: ${data.executionTime}ms]`;
    }
  } catch (err) {
    const outEl = document.getElementById('ciOutputText');
    if (outEl) { outEl.style.color = '#ef4444'; outEl.textContent = `Request failed: ${err.message}`; }
  } finally {
    _ciRunning = false;
    if (runBtn) { runBtn.disabled = false; runBtn.innerHTML = '<i class="fas fa-play"></i> Run'; }
  }
}

async function submitCode() {
  if (_ciSubmitting) { showToast('Already evaluating…', 'info'); return; }

  const code     = document.getElementById('ciCodeEditor')?.value || '';
  const language = CodingInterview.profile?.language || 'Python';
  const q        = CodingInterview.questions[CodingInterview.currentQ];
  if (!code.trim()) { showToast('Write your solution before submitting!', 'warning'); return; }
  if (!q) return;

  _ciSubmitting = true;
  const submitBtn = document.getElementById('ciSubmitBtn');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Evaluating…'; }

  document.getElementById('ciLoadingCard').style.display  = '';
  document.getElementById('ciEvalResult').style.display   = 'none';
  document.getElementById('ciLoadingText').textContent    = 'AI is evaluating your code…';

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const qText = `${q.title}: ${q.description}`;
    const resp = await fetch(base + '/api/evaluate-code', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        question:        qText,
        code,
        language,
        output:          CodingInterview.currentOutput      || '',
        compileOutput:   CodingInterview.currentCompile     || '',
        compileError:    CodingInterview.currentCompileErr  || false,
        returnCode:      CodingInterview.currentReturnCode  ?? 0,
        javaNotInstalled: CodingInterview.javaNotInstalled  || false,
        jobRole:         CodingInterview.profile?.jobRole       || '',
        targetCompany:   CodingInterview.profile?.targetCompany || '',
        experience:      CodingInterview.profile?.experience    || '',
      }),
    });

    // Fix #2/#9: Do NOT give 0 marks on infrastructure failure (HTTP 502, 503, etc.)
    if (!resp.ok) {
      const statusCode = resp.status;
      // Infrastructure error (502, 503, 504, 500) — preserve code, allow retry
      if (statusCode >= 500) {
        const errMsg = statusCode === 502
          ? 'The evaluation server is temporarily unavailable (HTTP 502). Your code has been preserved. Please try submitting again in a moment.'
          : `Evaluation service error (HTTP ${statusCode}). Please retry.`;
        showToast(errMsg, 'error', 'Evaluation Unavailable');
        // Show a "retry" state — do NOT assign 0, do NOT save a 0-score submission
        document.getElementById('ciLoadingCard').style.display = 'none';
        const resultEl = document.getElementById('ciEvalResult');
        if (resultEl) {
          resultEl.style.display = '';
          const scoreEl = document.getElementById('ciEvalScore');
          const bodyEl  = document.getElementById('ciEvalBody');
          if (scoreEl) { scoreEl.textContent = '—'; scoreEl.style.color = '#f59e0b'; }
          if (bodyEl)  {
            bodyEl.innerHTML = `<div style="padding:12px;background:rgba(245,158,11,.08);border-left:3px solid #f59e0b;border-radius:6px;margin-bottom:12px;">
              <strong style="color:#f59e0b;">⚠ Evaluation Temporarily Unavailable</strong><br>
              <span style="font-size:.84rem;color:var(--text-muted);">${errMsg}<br><br>
              Your submitted code is preserved. Click <strong>Submit</strong> again to retry evaluation.</span>
            </div>`;
          }
        }
        return;  // Exit without saving a bad submission
      }
      throw new Error(`HTTP ${statusCode}`);
    }

    const evalData = await resp.json();
    CodingInterview.currentEval = evalData;

    // Save submission with full execution context
    CodingInterview.submissions.push({
      question:      q,
      code,
      language,
      output:        CodingInterview.currentOutput     || '',
      compileOutput: CodingInterview.currentCompile    || '',
      compileError:  CodingInterview.currentCompileErr || false,
      returnCode:    CodingInterview.currentReturnCode ?? 0,
      evaluation:    evalData,
    });

    _ciRenderEvalResult(evalData, q);

  } catch (err) {
    showToast(`Evaluation failed: ${err.message}. Your code is preserved — please retry.`, 'error', 'Coding');
  } finally {
    _ciSubmitting = false;
    document.getElementById('ciLoadingCard').style.display = 'none';
    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Submit'; }
  }
}

function _ciRenderEvalResult(ev, q) {
  const resultEl = document.getElementById('ciEvalResult');
  const scoreEl  = document.getElementById('ciEvalScore');
  const bodyEl   = document.getElementById('ciEvalBody');
  if (!resultEl) return;

  const score = ev.score ?? 0;
  const color = score >= 8 ? '#10b981' : score >= 6 ? '#f59e0b' : '#ef4444';
  if (scoreEl) { scoreEl.textContent = `${score}/10`; scoreEl.style.color = color; }

  if (bodyEl) {
    const itemRow = (label, val, c) => val ? `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--glass-border);"><span style="color:var(--text-muted);font-size:.83rem;">${label}</span><strong style="color:${c || 'var(--text-primary)'};font-size:.83rem;">${val}</strong></div>` : '';
    const listSection = (title, items, clr) => Array.isArray(items) && items.length ? `<div style="margin-top:10px;"><p style="font-weight:700;font-size:.84rem;color:${clr};margin-bottom:5px;">${title}</p><ul style="padding-left:18px;">${items.filter(Boolean).map(i => `<li style="font-size:.83rem;margin-bottom:3px;">${i}</li>`).join('')}</ul></div>` : '';

    // Show a note if AI was unavailable and a heuristic score was used
    const aiNote = ev.aiUnavailable
      ? `<div style="margin-bottom:10px;padding:9px 12px;background:rgba(245,158,11,.08);border-left:3px solid #f59e0b;border-radius:6px;font-size:.81rem;color:var(--text-muted);">
           ⚠ <strong style="color:#f59e0b;">AI evaluator was temporarily unavailable.</strong>
           This score is a provisional estimate based on your execution result.
           You can re-submit to get a full AI evaluation when the service recovers.
         </div>`
      : '';

    bodyEl.innerHTML = `
      ${aiNote}
      <div style="margin-bottom:12px;">
        ${itemRow('Verdict', ev.verdict, color)}
        ${itemRow('Correctness', ev.correctness != null ? ev.correctness + '%' : '', color)}
        ${itemRow('Time Complexity', ev.timeComplexity, '#3b82f6')}
        ${itemRow('Space Complexity', ev.spaceComplexity, '#8b5cf6')}
        ${itemRow('Code Quality', ev.codeQuality != null ? ev.codeQuality + '%' : '', '#10b981')}
        ${itemRow('Edge Cases', ev.edgeCases != null ? ev.edgeCases + '%' : '', ev.edgeCases >= 70 ? '#10b981' : '#f59e0b')}
      </div>
      ${listSection('✓ What Went Well', ev.whatWentWell, '#10b981')}
      ${listSection('✗ What Went Wrong', ev.whatWentWrong, '#ef4444')}
      ${listSection('⚠ Missing Edge Cases', ev.missingEdgeCases, '#f59e0b')}
      ${listSection('💡 Optimization Tips', ev.optimizationTips, '#3b82f6')}
      ${ev.improvedApproach ? `<div style="margin-top:10px;padding:10px;background:rgba(59,130,246,.08);border-left:3px solid #3b82f6;border-radius:6px;font-size:.83rem;"><strong>Better Approach:</strong> ${ev.improvedApproach}</div>` : ''}
      ${ev.interviewTip ? `<div style="margin-top:8px;font-size:.8rem;color:var(--text-muted);font-style:italic;">💬 Interview tip: ${ev.interviewTip}</div>` : ''}`;
  }

  resultEl.style.display = '';

  // Show navigation buttons
  const isLast = CodingInterview.currentQ >= CodingInterview.questions.length - 1;
  document.getElementById('ciNextBtn').style.display         = isLast ? 'none' : '';
  document.getElementById('ciFinishCodingBtn').style.display = isLast ? '' : 'none';
}

async function explainCodeMistake() {
  const q    = CodingInterview.questions[CodingInterview.currentQ];
  const code = document.getElementById('ciCodeEditor')?.value || '';
  const ev   = CodingInterview.currentEval;
  if (!ev) { showToast('Submit your code first to get an explanation.', 'info'); return; }

  const btn = document.getElementById('ciExplainBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Explaining…'; }

  // Show explanation panel in UI
  let explainPanel = document.getElementById('ciExplainPanel');
  if (explainPanel) {
    explainPanel.style.display = '';
    explainPanel.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-muted);"><i class="fas fa-spinner fa-spin"></i> Generating explanation…</div>';
  }

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/explain-code-mistake', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        question:      q ? `${q.title}: ${q.description}` : '',
        code,
        language:      CodingInterview.profile?.language  || 'Python',
        evaluation:    ev,
        // Send full execution context so AI can explain compile errors accurately
        compileOutput: CodingInterview.currentCompile     || '',
        compileError:  CodingInterview.currentCompileErr  || false,
        output:        CodingInterview.currentOutput      || '',
        returnCode:    CodingInterview.currentReturnCode  ?? 0,
      }),
    });
    const data = await resp.json();
    if (data.success && data.explanation) {
      // Show in UI panel
      if (explainPanel) {
        const score = ev.score ?? 0;
        const color = score >= 7 ? '#10b981' : score >= 5 ? '#f59e0b' : '#ef4444';
        explainPanel.innerHTML = `
          <div style="margin-bottom:12px;padding:12px;background:var(--card-bg);border-left:3px solid ${color};border-radius:6px;">
            <p style="font-weight:700;font-size:.85rem;color:${color};margin-bottom:8px;">
              ${score >= 7 ? '✓ Solution Analysis' : score >= 5 ? '⚠ Partial Solution Analysis' : '✗ Mistake Explanation'}
            </p>
            <p style="font-size:.85rem;line-height:1.7;color:var(--text-primary);">${data.explanation.replace(/\n/g, '<br>')}</p>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;">
            <button class="btn btn-primary btn-sm" onclick="_ciExplainUnderstood()" style="background:#10b981;border-color:#10b981;">
              <i class="fas fa-check"></i> YES, I Understand
            </button>
            <button class="btn btn-secondary btn-sm" onclick="_ciExplainAgain()">
              <i class="fas fa-redo"></i> NO, Explain Again
            </button>
          </div>`;
      }

      // Speak the explanation via TTS
      if ('speechSynthesis' in window) {
        const synth = window.speechSynthesis;
        synth.cancel();
        const utt = new SpeechSynthesisUtterance(data.explanation);
        utt.rate = 0.92;
        utt.pitch = 1.0;
        const voices = synth.getVoices();
        const v = voices.find(v => v.lang.startsWith('en') && (v.name.includes('Google') || v.name.includes('Natural'))) ||
                  voices.find(v => v.lang.startsWith('en'));
        if (v) utt.voice = v;
        // Speak "Did you understand?" at the end
        utt.onend = () => {
          const outro = new SpeechSynthesisUtterance('Did you understand? Click yes I understand, or no explain again.');
          outro.rate = 0.92;
          if (v) outro.voice = v;
          synth.speak(outro);
        };
        synth.speak(utt);
      }
    }
  } catch (err) {
    if (explainPanel) {
      explainPanel.innerHTML = `<p style="color:var(--danger);">Could not generate explanation: ${err.message}</p>`;
    }
    showToast('Could not load explanation.', 'warning');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-volume-up"></i> Explain My Mistakes'; }
  }
}

/** User clicked YES I Understand — continue to next question */
function _ciExplainUnderstood() {
  const panel = document.getElementById('ciExplainPanel');
  if (panel) {
    panel.innerHTML = '<div style="color:#10b981;padding:8px;"><i class="fas fa-check-circle"></i> Great! You understood the concept. Moving to the next question.</div>';
    setTimeout(() => { panel.style.display = 'none'; }, 2000);
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance('Great! Moving to the next question.');
    utt.rate = 0.95;
    window.speechSynthesis.speak(utt);
  }
  // Advance to next question
  setTimeout(() => {
    const next = CodingInterview.currentQ + 1;
    if (next < CodingInterview.questions.length) {
      _ciLoadQuestion(next);
    } else {
      finishCodingInterview();
    }
  }, 2500);
}

/** User clicked NO Explain Again — call explainCodeMistake again with a different framing */
function _ciExplainAgain() {
  const panel = document.getElementById('ciExplainPanel');
  if (panel) {
    panel.innerHTML = '<div style="text-align:center;padding:12px;color:var(--text-muted);"><i class="fas fa-spinner fa-spin"></i> Re-explaining in a simpler way…</div>';
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  explainCodeMistake();
}

function nextCodingQuestion() {
  const next = CodingInterview.currentQ + 1;
  if (next < CodingInterview.questions.length) {
    _ciLoadQuestion(next);
  }
}

async function finishCodingInterview() {
  const _cse = document.getElementById('codingSession');
  const _cr  = document.getElementById('codingReport');
  if (_cse) { _cse.classList.remove('active-coding'); _cse.style.display = 'none'; }
  if (_cr)  { _cr.classList.add('active-coding');     _cr.style.display  = ''; }
  const reportContent = document.getElementById('codingReportContent');
  if (reportContent) reportContent.innerHTML = '<div style="text-align:center;padding:40px;"><i class="fas fa-spinner fa-spin" style="font-size:2rem;color:#3b82f6;"></i><p style="margin-top:12px;color:var(--text-muted);">Generating your coding report…</p></div>';

  try {
    const scores   = CodingInterview.submissions.map(s => s.evaluation?.score || 5);
    const totalScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) : 0;
    const base = window.SAARTHI_CONFIG?.API_BASE || '';

    // Add a 30s timeout so we never get stuck on the loading screen
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 30000);
    let data = null;
    try {
      const resp = await fetch(base + '/api/generate-coding-report', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal:  controller.signal,
        body: JSON.stringify({
          profile:     CodingInterview.profile,
          submissions: CodingInterview.submissions,
          totalScore,
        }),
      });
      clearTimeout(tid);
      data = await resp.json();
    } catch (fetchErr) {
      clearTimeout(tid);
      console.warn('[CodingReport] API failed:', fetchErr.message);
    }

    if (data?.success && data.report) {
      _ciRenderReport(data.report);
    } else {
      // Deterministic fallback from actual submission scores
      const fallbackScore = scores.length ? Math.round(scores.reduce((a,b)=>a+b,0)/scores.length) : 5;
      _ciRenderReport({
        overallScore:      fallbackScore,
        codingProficiency: Math.round(fallbackScore * 10),
        problemSolving:    Math.round(fallbackScore * 10),
        codeQuality:       Math.round(fallbackScore * 9),
        strengths:         fallbackScore >= 7 ? ['Demonstrated problem-solving ability', 'Code logic is sound'] : ['Attempted all questions'],
        areasToImprove:    ['Review time and space complexity', 'Practice edge case handling'],
        recommendation:    fallbackScore >= 8 ? 'Hire' : fallbackScore >= 6 ? 'Consider' : 'Pass',
        summary:           `Overall coding performance: ${fallbackScore}/10 across ${scores.length} question(s).`,
        nextSteps:         ['Practice LeetCode problems daily', 'Review algorithm fundamentals', 'Study time complexity analysis'],
      });
    }
  } catch (err) {
    if (reportContent) reportContent.innerHTML = `<p style="color:var(--danger);">Failed to generate report: ${err.message}</p>`;
  }
}

function _ciRenderReport(report) {
  const el = document.getElementById('codingReportContent');
  if (!el) return;

  const score     = report.overallScore ?? 0;
  const color     = score >= 8 ? '#10b981' : score >= 6 ? '#f59e0b' : '#ef4444';
  const recColor  = { Hire:'#10b981', 'Strong Consider':'#3b82f6', Consider:'#f59e0b', Pass:'#ef4444' }[report.recommendation] || '#6b7280';

  const metricRow = (label, val, suffix='%') => val != null ? `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--glass-border);"><span style="color:var(--text-muted);">${label}</span><strong style="color:${val >= 70 ? '#10b981' : val >= 50 ? '#f59e0b' : '#ef4444'};">${val}${suffix}</strong></div>` : '';

  el.innerHTML = `
    <div style="text-align:center;margin-bottom:24px;">
      <div style="font-size:2.5rem;font-weight:900;color:${color};">${score}/10</div>
      <div style="font-size:.9rem;color:var(--text-muted);margin-top:4px;">Overall Coding Score</div>
      <div style="display:inline-block;margin-top:10px;padding:8px 22px;background:${recColor}22;color:${recColor};border:1.5px solid ${recColor}44;border-radius:999px;font-weight:700;">${report.recommendation || 'Assessed'}</div>
    </div>

    <div style="margin-bottom:20px;">
      ${metricRow('Coding Proficiency', report.codingProficiency)}
      ${metricRow('Problem Solving',    report.problemSolving)}
      ${metricRow('Code Quality',       report.codeQuality)}
    </div>

    ${report.summary ? `<p style="font-style:italic;color:var(--text-muted);margin-bottom:16px;padding:12px;background:var(--card-bg);border-radius:8px;">${report.summary}</p>` : ''}

    ${report.strengths?.length ? `<div style="margin-bottom:12px;"><p style="font-weight:700;color:#10b981;margin-bottom:6px;">✓ Strengths</p><ul style="padding-left:18px;">${report.strengths.map(s=>`<li style="margin-bottom:3px;font-size:.88rem;">${s}</li>`).join('')}</ul></div>` : ''}
    ${report.areasToImprove?.length ? `<div style="margin-bottom:12px;"><p style="font-weight:700;color:#ef4444;margin-bottom:6px;">✗ Areas to Improve</p><ul style="padding-left:18px;">${report.areasToImprove.map(a=>`<li style="margin-bottom:3px;font-size:.88rem;">${a}</li>`).join('')}</ul></div>` : ''}
    ${report.nextSteps?.length ? `<div style="margin-bottom:12px;"><p style="font-weight:700;color:#3b82f6;margin-bottom:6px;">📚 Next Steps</p><ul style="padding-left:18px;">${report.nextSteps.map(s=>`<li style="margin-bottom:3px;font-size:.88rem;">${s}</li>`).join('')}</ul></div>` : ''}

    <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--glass-border);">
      <p style="font-size:.8rem;font-weight:700;margin-bottom:10px;color:var(--text-muted);">📊 Question Breakdown</p>
      ${CodingInterview.submissions.map((sub, i) => {
        const ev = sub.evaluation || {};
        const sc = ev.score ?? 5;
        const c2 = sc >= 8 ? '#10b981' : sc >= 6 ? '#f59e0b' : '#ef4444';
        return `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--glass-border);font-size:.83rem;">
          <span>Q${i+1}: ${sub.question?.title || 'Question'}</span>
          <strong style="color:${c2};">${sc}/10 — ${ev.verdict || ''}</strong>
        </div>`;
      }).join('')}
    </div>`;
}

async function endCodingInterview() {
  if (CodingInterview.submissions.length === 0) {
    showPage('coding-interview');
    return;
  }
  const ok = await showConfirm({
    title: 'End Coding Round?',
    message: `You have submitted ${CodingInterview.submissions.length} of ${CodingInterview.questions.length} questions.`,
    confirmText: 'End & View Report',
    cancelText: 'Continue',
    icon: '🏳️',
  });
  if (ok) await finishCodingInterview();
}

async function downloadCodingReport() {
  const btn = document.getElementById('ciDownloadPDFBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Generating…'; }

  try {
    const profile      = CodingInterview.profile || {};
    const submissions  = CodingInterview.submissions || [];
    const scores       = submissions.map(s => s.evaluation?.score || 5);
    // avgScore10 is on the 1–10 scale (matches what _build_pdf_report expects)
    const avgScore10   = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 5;

    // Build answers array in the format the PDF endpoint expects
    const answers = submissions.map((sub, i) => ({
      question:   sub.question?.title || `Question ${i + 1}`,
      answer:     sub.code || '',
      evaluation: {
        score:   sub.evaluation?.score ?? 5,
        verdict: sub.evaluation?.verdict || '',
        feedback: sub.evaluation?.feedback || '',
      },
    }));

    const reportData = {
      overallScore: avgScore10,    // 1–10 scale — PDF builder multiplies by 10 for %
      dimensions:   [],
      strengths:    [],
      weaknesses:   [],
      recommendedSkills: [],
      roadmap:      [],
    };

    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/download-report-pdf', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        profile: {
          fullName:      Auth?.user?.full_name || 'Candidate',
          jobRole:       profile.jobRole       || '',
          targetCompany: profile.targetCompany || '',
          interviewType: 'Coding Round',
          experience:    profile.experience    || '',
          difficulty:    profile.difficulty    || '',
        },
        answers,
        reportData,
        date: new Date().toISOString(),
      }),
    });

    if (!resp.ok) throw new Error('PDF generation failed');

    const blob     = await resp.blob();
    const url      = URL.createObjectURL(blob);
    const a        = document.createElement('a');
    a.href         = url;
    a.download     = `Saarthi_AI_Coding_Report_${(Auth?.user?.full_name || 'Candidate').replace(/\s+/g, '_')}.pdf`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
    showToast('Coding report PDF downloaded!', 'success', 'Report Downloaded');
  } catch (err) {
    console.error('Coding PDF error:', err);
    showToast('PDF generation failed. Please try again.', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-file-pdf"></i> Download PDF'; }
  }
}


/* ==========================================================
   FEATURE 7: SCHEDULE INTERVIEW
========================================================== */

async function loadScheduledInterviews() {
  if (!Auth?.user) return;
  const listEl  = document.getElementById('scheduleList');
  const emptyEl = document.getElementById('scheduleEmpty');
  if (!listEl) return;

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/schedule-interview', {
      credentials: 'include',
    });
    const data = await resp.json();
    if (!data.success) throw new Error(data.error);

    const schedules = data.schedules || [];
    if (emptyEl) emptyEl.style.display = schedules.length ? 'none' : '';

    // Remove old schedule items (not the empty notice)
    listEl.querySelectorAll('.schedule-item').forEach(el => el.remove());

    const now = Date.now();
    schedules.forEach(s => {
      const schedDate = new Date(s.scheduled_at);
      const isPast    = schedDate.getTime() < now;
      const dateStr   = schedDate.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
      const typeIcon  = { Live:'fa-video', Coding:'fa-code', Mock:'fa-comments' }[s.interview_type] || 'fa-calendar';

      const item = document.createElement('div');
      item.className = `schedule-item glass-card${isPast ? ' past' : ''}`;
      item.innerHTML = `
        <div class="schedule-item-icon"><i class="fas ${typeIcon}" style="color:${isPast ? '#9ca3af' : '#3b82f6'};"></i></div>
        <div class="schedule-item-info">
          <div class="schedule-item-title">${s.title}</div>
          <div class="schedule-item-meta">
            <span><i class="fas fa-calendar"></i> ${dateStr}</span>
            ${s.target_company ? `<span><i class="fas fa-building"></i> ${s.target_company}</span>` : ''}
            ${s.job_role       ? `<span><i class="fas fa-briefcase"></i> ${s.job_role}</span>` : ''}
            <span class="schedule-type-badge ${s.interview_type.toLowerCase()}">${s.interview_type}</span>
          </div>
          ${s.notes ? `<div class="schedule-item-notes">${s.notes}</div>` : ''}
        </div>
        <div class="schedule-item-actions">
          ${!isPast ? `<button class="btn btn-primary btn-sm" onclick="startScheduledInterview('${s.interview_type}')"><i class="fas fa-play"></i> Start</button>` : '<span style="color:#9ca3af;font-size:.78rem;">Completed</span>'}
          <button class="btn btn-ghost btn-sm" onclick="deleteSchedule(${s.id})"><i class="fas fa-trash"></i></button>
        </div>`;
      listEl.appendChild(item);
    });
  } catch (err) {
    console.warn('Failed to load schedules:', err);
  }
}

async function submitSchedule(event) {
  event.preventDefault();
  if (!Auth?.user) { showPage('login'); return; }

  const title    = document.getElementById('schedTitle')?.value.trim()    || '';
  const type     = document.getElementById('schedType')?.value             || 'Live';
  const company  = document.getElementById('schedCompany')?.value          || '';
  const role     = document.getElementById('schedRole')?.value.trim()      || '';
  const dateTime = document.getElementById('schedDateTime')?.value         || '';
  const notes    = document.getElementById('schedNotes')?.value.trim()     || '';

  if (!title || !dateTime) {
    showToast('Please fill in Title and Date & Time.', 'error', 'Missing Fields');
    return;
  }

  const btn = document.getElementById('schedSubmitBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scheduling…'; }

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/schedule-interview', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ title, interviewType: type, targetCompany: company, jobRole: role, scheduledAt: dateTime, notes }),
    });
    const data = await resp.json();
    if (data.success) {
      showToast('Interview scheduled successfully!', 'success', 'Scheduled');
      document.getElementById('scheduleForm').reset();
      loadScheduledInterviews();
    } else {
      throw new Error(data.error || 'Schedule failed');
    }
  } catch (err) {
    showToast(`Failed: ${err.message}`, 'error', 'Schedule');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-calendar-check"></i> Schedule Interview'; }
  }
}

async function deleteSchedule(id) {
  const ok = await showConfirm({
    title: 'Delete Schedule?',
    message: 'This scheduled interview will be removed.',
    confirmText: 'Delete',
    cancelText:  'Cancel',
    icon: '🗑️',
  });
  if (!ok) return;

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + `/api/schedule-interview/${id}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = await resp.json();
    if (data.success) {
      showToast('Schedule deleted.', 'success');
      loadScheduledInterviews();
    } else {
      throw new Error(data.error);
    }
  } catch (err) {
    showToast(`Could not delete: ${err.message}`, 'error');
  }
}

function startScheduledInterview(type) {
  if (type === 'Coding') {
    showPage('coding-interview');
  } else {
    showPage('live-interview');
  }
}
