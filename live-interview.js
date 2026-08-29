/**
 * ============================================================
 *  SAARTHI AI — Live Interview Mode
 *  AI Face-to-Face Interview Platform
 *
 *  Features:
 *    • Camera + Microphone access
 *    • Text-to-Speech (AI speaks questions)
 *    • Speech-to-Text (user answers by voice — English only)
 *    • Intelligent end-of-speech detection (auto-submit on pause)
 *    • "Ask Again" trigger (voice command + button)
 *    • Live volume meter
 *    • Face-presence detection via canvas sampling
 *    • Real-time speech metrics
 *    • Deep mentor-style concept explanations (English only)
 *    • Comprehensive final report with camera + voice analysis
 *
 *  Zero conflicts with existing script.js / auth.js
 * ============================================================
 */

'use strict';

/* ==========================================================
   LIVE INTERVIEW STATE
========================================================== */
const LiveInterview = {
  /* Session */
  active:           false,
  profile:          null,    // {jobRole, experience, targetCompany, interviewType, difficulty, questionCount}
  questions:        [],      // [{text, type, hint}, …]
  currentQ:         0,
  answers:          [],      // [{question, answer, evalScore, voiceScore}, …]

  /* Unified config support */
  launchFromConfig: false,   // true when launched from unified interview config page

  /* Skip / IDK tracking */
  consecutiveSkips: 0,       // consecutive skipped/IDK questions counter

  /* ── RECOVERY COACH STATE (Feature 1) ── */
  recoveryCoach: {
    active:       false,     // currently in recovery session
    triggered:    false,     // has been triggered at least once this session
    lowScoreCount: 0,        // consecutive low-score (<5) answers
    weakConceptStreak: {},   // topic → consecutive-fail count
    confidenceDrop: 0,       // track morale drop signals
  },

  /* Media */
  stream:           null,    // MediaStream (camera + mic)
  cameraGranted:    false,
  micGranted:       false,

  /* Speech */
  recognition:      null,    // SpeechRecognition instance
  isListening:      false,
  synthesis:        window.speechSynthesis || null,
  currentUtterance: null,
  isSpeaking:       false,   // true while TTS is active — mic MUST NOT start
  _ttsSafetyTimer:  null,    // watchdog to force-resolve stuck TTS

  /* STT internal state — managed only inside liStartRecording() */
  _speechDetected:  false,   // true once onspeechstart fired for current utterance
  _eosDebounce:     null,    // debounce timer after speech-end event
  _recogRestarting: false,   // prevents double-start on .onend restart

  /* Metrics (live) */
  fillerCount:      0,
  wordCount:        0,
  sessionFillers:   0,
  sessionWords:     0,

  /* Camera analysis */
  camCheckInterval: null,
  faceMetrics: {
    framesChecked:   0,
    facePresentFrames: 0,
    lookingAwayFrames: 0,
    eyeContactScore:  0,
  },

  /* Audio analysis */
  audioCtx:         null,
  analyser:         null,
  volumeInterval:   null,

  /* Session clock */
  clockInterval:    null,
  sessionSeconds:   0,

  /* Silence timer — 10 s warn, 20 s auto-skip; NEVER fires < 20 s */
  silenceTimer:     null,
  silenceSeconds:   0,

  /* End-of-speech debounce — fires only after real speech, never on a fixed timer */
  eosTimer:         null,   // clearTimeout handle
  hasSpeechContent: false,  // true once user has spoken ≥ 1 word
  _speechActive:    false,  // true between onspeechstart and onspeechend
  _pendingEosArm:   false,  // onspeechend fired; waiting for final segment to arm EOS

  /* Persistent finalTranscript — survives recogniser restarts */
  _finalTranscript: '',     // accumulated final segments across restarts

  /* Interruptible TTS — user speech cancels AI speech immediately */
  _ttsInterruptResolve: null,   // stored resolve() of the current _liSpeak promise

  /* ── MENTOR MODE STATE ── */
  mentorMode:       false,   // true when AI is in mentor teaching mode
  mentorStep:       0,       // 0=idle 1=awaiting_confirm 2=awaiting_style 3=second_explain_done
  mentorQ:          null,    // question object being taught
  mentorEvalResp:   null,    // evalResp for current mentor session
  mentorWeakTopics: [],      // topics the user never understood → added to weak topics
  explanationCount: 0,       // how many times we've explained current question (max 2)
  _awaitingExplain: false,   // true when user asked "explain again" after an explanation

  /* Prevent duplicate submits */
  isEvaluating:     false,

  /* Accumulated voice scores */
  voiceScores: [],

  /* Report data */
  reportData: null,
};

/* ==========================================================
   INITIALIZATION
========================================================== */

function initLiveInterview() {
  LiveInterview.active           = false;
  LiveInterview.profile          = null;
  LiveInterview.questions        = [];
  LiveInterview.currentQ         = 0;
  LiveInterview.answers          = [];
  LiveInterview.fillerCount      = 0;
  LiveInterview.wordCount        = 0;
  LiveInterview.sessionFillers   = 0;
  LiveInterview.sessionWords     = 0;
  LiveInterview.faceMetrics      = { framesChecked:0, facePresentFrames:0, lookingAwayFrames:0, eyeContactScore:0 };
  LiveInterview.voiceScores      = [];
  LiveInterview.reportData       = null;
  LiveInterview.isEvaluating     = false;
  LiveInterview.isSpeaking       = false;
  LiveInterview.sessionSeconds   = 0;
  LiveInterview.consecutiveSkips = 0;
  LiveInterview.launchFromConfig = false;
  LiveInterview.hasSpeechContent = false;
  LiveInterview._speechActive    = false;
  LiveInterview._speechDetected  = false;
  LiveInterview._recogRestarting = false;
  LiveInterview.explanationCount       = 0;
  LiveInterview._awaitingExplain       = false;
  LiveInterview._ttsInterruptResolve   = null;
  LiveInterview._finalTranscript       = '';
  LiveInterview._pendingEosArm         = false;
  LiveInterview._finishing             = false;
  if (LiveInterview._ttsSafetyTimer) {
    clearTimeout(LiveInterview._ttsSafetyTimer);
    LiveInterview._ttsSafetyTimer = null;
  }
  LiveInterview.mentorMode             = false;
  LiveInterview.mentorStep             = 0;
  LiveInterview.mentorQ                = null;
  LiveInterview.mentorEvalResp         = null;
  LiveInterview.mentorWeakTopics       = [];
  LiveInterview.recoveryCoach          = { active:false, triggered:false, lowScoreCount:0, weakConceptStreak:{}, confidenceDrop:0 };
  LiveInterview._adaptiveInjections    = 0;
  _liClearSilenceTimer();
  _liClearEosTimer();

  // Reset all interactive buttons to initial hidden/disabled state
  _liSetSubmitBtn(false, 'Submit Answer');
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);

  // Reset permission state so re-entering the page re-requests
  LiveInterview.micGranted      = false;
  LiveInterview.cameraGranted   = false;
  LiveInterview._textOnlyMode   = false;

  // Show setup, hide arena & report
  _liShowSection('li-setup');
  document.getElementById('liArena')?.classList.remove('active');
  document.getElementById('liReportWrap')?.classList.remove('active');

  // Show own setup form only if NOT launched from unified config
  const setupForm = document.getElementById('liOwnSetupForm');
  if (setupForm) setupForm.style.display = LiveInterview.launchFromConfig ? 'none' : '';

  // Reset permission cards
  _liSetPermStatus('camera', 'waiting');
  _liSetPermStatus('mic', 'waiting');

  // Reset start button text
  const btn = document.getElementById('liStartSessionBtn');
  if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-video"></i> Start Live Interview'; }
}

/* ==========================================================
   PERMISSIONS
========================================================== */

async function liRequestPermissions() {
  const btn = document.getElementById('liStartSessionBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Requesting permissions…'; }

  // Guard: getUserMedia requires a secure context (https or localhost)
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const isHttp = location.protocol === 'http:' && !['localhost','127.0.0.1'].includes(location.hostname);
    const msg = isHttp
      ? 'Camera/mic require HTTPS. Please open the app over https:// or on localhost.'
      : 'Your browser does not support camera/microphone access. Try Chrome or Edge.';
    showToast(msg, 'error', 'Not Supported');
    _liSetPermStatus('camera', 'denied');
    _liSetPermStatus('mic', 'denied');
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-keyboard"></i> Type-Only Mode'; }
    // Allow text-only mode
    LiveInterview.micGranted   = false;
    LiveInterview.cameraGranted = false;
    LiveInterview._textOnlyMode = true;
    return;
  }

  let micOk = false;

  // Camera (optional — failure does NOT block the interview)
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    stream.getTracks().forEach(t => t.stop());
    LiveInterview.cameraGranted = true;
    _liSetPermStatus('camera', 'granted');
  } catch (err) {
    LiveInterview.cameraGranted = false;
    _liSetPermStatus('camera', 'denied');
    const reason = err.name === 'NotFoundError' ? 'No camera found.' : 'Camera blocked.';
    showToast(`${reason} Video analysis will be skipped.`, 'warning', 'Camera');
  }

  // Microphone (required for voice; we allow text-only fallback)
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    micOk = true;
    stream.getTracks().forEach(t => t.stop());
    LiveInterview.micGranted = true;
    LiveInterview._textOnlyMode = false;
    _liSetPermStatus('mic', 'granted');
  } catch (err) {
    LiveInterview.micGranted = false;
    _liSetPermStatus('mic', 'denied');

    // Give a helpful, specific error message
    let reason = 'Unknown error.';
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      reason = 'Permission was denied by the browser. Click the 🔒 icon in the address bar and allow Microphone, then try again.';
    } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      reason = 'No microphone found on this device. Connect a microphone or headset and try again.';
    } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      reason = 'Microphone is in use by another app. Close other apps using the mic and try again.';
    } else if (err.name === 'OverconstrainedError') {
      reason = 'Microphone does not meet requirements. Try a different device.';
    } else if (err.name === 'SecurityError') {
      reason = 'Microphone blocked by browser security policy. Use HTTPS or localhost.';
    }
    showToast(reason, 'error', 'Microphone Blocked');
  }

  if (btn) {
    btn.disabled = false;
    if (micOk) {
      btn.innerHTML = '<i class="fas fa-play-circle"></i> Begin Interview';
      showToast('Permissions ready! Click Begin Interview.', 'success', 'Ready');
    } else {
      // Allow text-only fallback
      LiveInterview._textOnlyMode = true;
      btn.innerHTML = '<i class="fas fa-keyboard"></i> Begin (Text-Only Mode)';
      showToast('No mic — you can still type your answers. Click Begin to continue.', 'warning', 'Text-Only Mode');
    }
  }
}

function _liSetPermStatus(type, status) {
  const card    = document.getElementById(`liPerm${type.charAt(0).toUpperCase() + type.slice(1)}`);
  const statEl  = document.getElementById(`liPerm${type.charAt(0).toUpperCase() + type.slice(1)}Status`);
  const iconEl  = document.getElementById(`liPerm${type.charAt(0).toUpperCase() + type.slice(1)}Icon`);
  if (!card) return;

  card.className = `li-perm-card ${status}`;
  if (statEl) {
    statEl.className = `li-perm-status ${status}`;
    statEl.textContent = { waiting: '⏳ Waiting', granted: '✓ Granted', denied: '✗ Denied' }[status] || status;
  }
  if (iconEl) {
    iconEl.className = status === 'granted' ? 'fas fa-check-circle' : status === 'denied' ? 'fas fa-times-circle' : iconEl.dataset.icon || 'fas fa-circle';
  }
}

/* ==========================================================
   START LIVE INTERVIEW
========================================================== */

async function liStartInterview() {
  // Auto-request permissions if not yet done — no separate step needed
  if (!LiveInterview.micGranted && !LiveInterview._textOnlyMode) {
    await liRequestPermissions();
    // After auto-request, if mic still not granted and not explicitly in text-only mode, abort
    if (!LiveInterview.micGranted && !LiveInterview._textOnlyMode) return;
  }

  // Gather profile — prefer unified config if launched from it
  let profile;
  if (LiveInterview.launchFromConfig && LiveInterview.profile) {
    profile = LiveInterview.profile;  // already set by _liLaunchWithConfig
  } else {
    // Validate required fields
    const jobRole       = document.getElementById('liJobRole')?.value       || '';
    const targetCompany = document.getElementById('liTargetCompany')?.value || '';
    const experience    = document.getElementById('liExperience')?.value    || '';
    const interviewType = document.getElementById('liInterviewType')?.value || '';
    const difficulty    = document.getElementById('liDifficulty')?.value    || '';

    const missing = [];
    if (!jobRole)       missing.push('Job Role');
    if (!targetCompany) missing.push('Target Company');
    if (!experience)    missing.push('Experience Level');
    if (!interviewType) missing.push('Interview Type');
    if (!difficulty)    missing.push('Difficulty');

    if (missing.length) {
      showToast(`Please fill in: ${missing.join(', ')}`, 'error', 'Missing Fields');
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-video"></i> Start Live Interview'; }
      return;
    }

    profile = {
      // Name and email come from the authenticated user — never ask again
      fullName:      (typeof Auth !== 'undefined' && Auth?.user?.full_name) || 'Candidate',
      email:         (typeof Auth !== 'undefined' && Auth?.user?.email)     || '',
      jobRole,
      experience,
      targetCompany,
      interviewType,
      difficulty,
      questionCount: parseInt(document.getElementById('liQuestionCount')?.value || '7', 10),
    };
  }

  LiveInterview.profile = profile;

  // Show arena, hide setup
  _liShowSection('li-arena');
  document.getElementById('liArena').classList.add('active');
  _liSetAIStatus('thinking', 'Preparing your interview…');
  _liShowThinking(true, 'Generating questions…');

  // Show text-only banner if no mic
  if (LiveInterview._textOnlyMode) {
    showToast('Text-Only Mode — type your answers in the answer box.', 'info', 'No Microphone');
  }

  try {
    // 1. Generate questions
    const questions = await _liGenerateQuestions(profile);

    LiveInterview.questions = questions.slice(0, profile.questionCount);
    LiveInterview.currentQ  = 0;
    LiveInterview.active    = true;

    // 2. Update UI counters
    _liUpdateQCounter();

    // 3. Start camera feed (skipped if not granted)
    await _liStartCamera();

    // 4. Start audio analyser (skipped if not granted)
    await _liStartAudioAnalyser();

    // 5. Start clock
    _liStartClock();

    // 6. Start camera monitoring (skipped if not granted)
    _liStartCameraMonitor();

    // 7. Present first question
    _liShowThinking(false);
    await _liPresentQuestion(0);

  } catch (err) {
    _liShowThinking(false);
    showToast(`Failed to start: ${err.message}`, 'error', 'Live Interview');
    _liSetAIStatus('idle', 'Setup failed. Please try again.');
  }
}

/* ==========================================================
   QUESTION GENERATION  (reuses existing API)
========================================================== */

async function _liGenerateQuestions(profile) {
  const base = window.SAARTHI_CONFIG?.API_BASE || '';

  // Use existing /api/generate-questions
  const resp = await fetch(base + '/api/generate-questions', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      jobRole:          profile.jobRole,
      experience:       profile.experience,
      targetCompany:    profile.targetCompany,
      interviewType:    profile.interviewType,
      difficulty:       profile.difficulty,
      resumeSkillSummary: LiveInterview.resumeSkillSummary || '',
    }),
  });
  const data = await resp.json();
  if (data.questions && data.questions.length) return data.questions;

  // fallback demo questions
  return _liDemoQuestions(profile);
}

function _liDemoQuestions(p) {
  const role = p.jobRole || 'Developer';
  const co   = p.targetCompany || 'the company';
  return [
    { text: `Tell me about yourself and why you are interested in the ${role} role at ${co}.`, type: 'HR', hint: 'Present → Past → Future (2 minutes).' },
    { text: `What are your strongest technical skills relevant to this ${role} position?`, type: 'Technical', hint: 'Be specific with examples.' },
    { text: 'Describe a challenging project you worked on. What was your approach?', type: 'Behavioral', hint: 'Use the STAR method.' },
    { text: `How do you stay updated with the latest trends in ${role} development?`, type: 'Technical', hint: 'Mention specific resources.' },
    { text: `Where do you see yourself in 5 years? How does ${co} fit into that plan?`, type: 'HR', hint: 'Show ambition and alignment.' },
    { text: 'Tell me about a time you disagreed with a team member. How was it resolved?', type: 'Behavioral', hint: 'Focus on constructive resolution.' },
    { text: 'What is your greatest weakness and how are you working to improve it?', type: 'HR', hint: 'Be honest but show self-awareness.' },
  ];
}

/* ==========================================================
   PRESENT A QUESTION
========================================================== */

async function _liPresentQuestion(index) {
  const q = LiveInterview.questions[index];
  if (!q) return;

  // Ensure microphone is fully stopped before we present the question
  liStopRecording();

  // Reset per-question speech + mentor state BEFORE anything else
  LiveInterview.hasSpeechContent  = false;
  LiveInterview._speechActive     = false;
  LiveInterview._speechDetected   = false;
  LiveInterview._finalTranscript  = '';   // reset for new question
  LiveInterview._pendingEosArm    = false;
  LiveInterview.explanationCount  = 0;
  LiveInterview._awaitingExplain  = false;
  _liClearEosTimer();
  _liClearSilenceTimer();
  _liSetAutoStatus('');

  // Reset transcript textarea
  const ta = document.getElementById('liTranscriptText');
  if (ta) { ta.value = ''; ta.disabled = false; }
  _liUpdateWordCount(0);

  // Update question text with highlight
  const qText = document.getElementById('liQuestionText');
  if (qText) {
    qText.textContent = q.text;
    qText.classList.add('highlight');
    setTimeout(() => qText.classList.remove('highlight'), 2000);
  }

  // Update type badge
  const qLabel = document.getElementById('liQTypeBadge');
  if (qLabel) qLabel.textContent = q.type || 'Question';

  // Update hint
  const hintEl = document.getElementById('liHintText');
  if (hintEl) { hintEl.textContent = q.hint || ''; hintEl.classList.remove('visible'); }

  // Update counter
  _liUpdateQCounter();

  // ── STEP 1: AI reads the question (mic is OFF during this entire phase) ──
  // Hide Submit button and mentor buttons while AI is speaking
  _liSetSubmitBtn(false, null);
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);

  _liSetAIStatus('speaking', 'Asking the question…');
  await _liSpeak(`Question ${index + 1}. ${q.text}`);

  // Safety: abort if interview was ended during TTS
  if (!LiveInterview.active) return;

  // ── STEP 2: TTS is done — NOW enable microphone and Submit button ──
  _liSetAIStatus('listening', '🎤 Listening… speak your answer');

  liStartRecording();
  _liStartSilenceTimer();

  // Enable the Submit Answer button — disabled until user has spoken (see onresult)
  _liSetSubmitBtn(false, 'Submit Answer');   // starts disabled; onresult enables it
}

/* ==========================================================
   TEXT-TO-SPEECH
========================================================== */

/* ==========================================================
   DEVANAGARI → LATIN TRANSLITERATOR
   Converts Devanagari script characters (produced by hi-IN ASR)
   into romanised Latin so the transcript is always displayable
   in English characters.  Technical English words embedded in
   the speech are left unchanged.
========================================================== */

/**
 * Map of Devanagari characters → their standard romanised equivalents.
 * Covers the full range of Marathi / Hindi Devanagari letters.
 */
const _DEVANAGARI_MAP = {
  // Vowels
  'अ':'a','आ':'aa','इ':'i','ई':'ee','उ':'u','ऊ':'oo','ए':'e','ऐ':'ai','ओ':'o','औ':'au',
  'अं':'an','अः':'ah','ऋ':'ri',
  // Consonants
  'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'ng',
  'च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'ny',
  'ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n',
  'त':'t','थ':'th','द':'d','ध':'dh','न':'n',
  'प':'p','फ':'ph','ब':'b','भ':'bh','म':'m',
  'य':'y','र':'r','ल':'l','व':'v','ळ':'l',
  'श':'sh','ष':'sh','स':'s','ह':'h',
  'क्ष':'ksh','ज्ञ':'gny','त्र':'tr',
  // Matras (vowel diacritics)
  'ा':'a','ि':'i','ी':'ee','ु':'u','ू':'oo','े':'e','ै':'ai','ो':'o','ौ':'au',
  'ं':'n','ः':'h','ँ':'n','़':'','ृ':'ri',
  // Halant (kills inherent vowel)
  '्':'',
  // Numerals
  '०':'0','१':'1','२':'2','३':'3','४':'4','५':'5','६':'6','७':'7','८':'8','९':'9',
  // Common ligatures / full forms
  'का':'ka','की':'kee','कि':'ki','कु':'ku','को':'ko','के':'ke',
  'मा':'ma','मी':'mee','मि':'mi','मु':'mu','मो':'mo','मे':'me',
  'ना':'na','नी':'nee','नि':'ni','नु':'nu','नो':'no','ने':'ne',
  'ला':'la','ली':'lee','लि':'li','लु':'lu','लो':'lo','ले':'le',
  'है':'hai','हैं':'hain','था':'tha','थे':'the','थी':'thee',
  'नहीं':'nahin','नाही':'nahi','माहित':'mahit','समजला':'samajla',
  'मला':'mala','आहे':'aahe','येत':'yet','कळत':'kalat',
};

/**
 * Convert any Devanagari characters in `text` to Latin equivalents.
 * Non-Devanagari characters (English, numbers, punctuation) pass through unchanged.
 * Multi-char ligatures are matched first (longest-match greedy).
 */
function _liToLatin(text) {
  if (!text) return text;
  // Fast path: if no Devanagari script characters, return as-is
  if (!/[\u0900-\u097F]/.test(text)) return text;

  let result = '';
  let i = 0;
  while (i < text.length) {
    // Try 3-char match first, then 2-char, then 1-char
    let matched = false;
    for (const len of [3, 2, 1]) {
      const chunk = text.slice(i, i + len);
      if (_DEVANAGARI_MAP[chunk] !== undefined) {
        result += _DEVANAGARI_MAP[chunk];
        i += len;
        matched = true;
        break;
      }
    }
    if (!matched) {
      // Pass through as-is (English chars, spaces, punctuation, etc.)
      result += text[i];
      i++;
    }
  }
  // Collapse any double spaces from empty halant mappings
  return result.replace(/\s{2,}/g, ' ').trim();
}

/* ==========================================================
   TEXT-TO-SPEECH
   • Interruptible: user speech immediately cancels AI speech.
   • Natural English pace (rate 0.88) — mentor-style delivery.
   • Prefers a high-quality English voice for clarity.
========================================================== */

function _liSpeak(text) {
  return new Promise(resolve => {
    const synth = LiveInterview.synthesis;
    if (!synth) { resolve(); return; }

    // Stop the mic BEFORE queuing TTS
    liStopRecording();

    // Cancel any in-progress TTS.
    // NOTE: Chrome bug — calling cancel() then speak() immediately can
    // cause onend to never fire. We use a small delay to avoid this.
    synth.cancel();

    LiveInterview._ttsInterruptResolve = resolve;
    LiveInterview.isSpeaking = true;

    const _done = (reason) => {
      if (!LiveInterview.isSpeaking) return;   // already resolved (idempotent)
      if (LiveInterview._ttsSafetyTimer) {
        clearTimeout(LiveInterview._ttsSafetyTimer);
        LiveInterview._ttsSafetyTimer = null;
      }
      LiveInterview.isSpeaking           = false;
      LiveInterview.currentUtterance     = null;
      LiveInterview._ttsInterruptResolve = null;
      _liStopSoundWave();
      resolve();
    };

    const _buildAndSpeak = () => {
      const utt = new SpeechSynthesisUtterance(text);
      // Feature 2: Natural medium conversational speed (0.95 = clear and natural, not robotic)
      utt.rate   = 0.95;
      utt.pitch  = 1.0;
      utt.volume = 1.0;

      // Voice selection: natural English preferred
      const voices = synth.getVoices();
      const chosen =
        voices.find(v => v.lang.startsWith('en') &&
          (v.name.includes('Google') || v.name.includes('Microsoft') || v.name.includes('Natural'))) ||
        voices.find(v => v.lang === 'en-US') ||
        voices.find(v => v.lang === 'en-GB') ||
        voices.find(v => v.lang.startsWith('en'));
      if (chosen) utt.voice = chosen;

      utt.onstart = () => { _liStartSoundWave(); };
      utt.onend   = () => _done('end');
      utt.onerror = () => _done('error');

      LiveInterview.currentUtterance = utt;

      // ── Safety watchdog ──
      // Estimate max speech duration: ~130 words/min × text length.
      // Add 8 s buffer. If TTS hasn't resolved by then, force resolve.
      // This prevents isSpeaking from getting permanently stuck.
      const wordCount  = text.trim().split(/\s+/).length;
      const estimatedMs = Math.max(8000, (wordCount / 130) * 60 * 1000 + 8000);
      LiveInterview._ttsSafetyTimer = setTimeout(() => {
        LiveInterview._ttsSafetyTimer = null;
        _done('watchdog');
      }, estimatedMs);

      synth.speak(utt);
    };

    // Voices may not be loaded yet on first call (async in Chrome).
    if (synth.getVoices().length > 0) {
      // Small delay after cancel() to avoid the Chrome onend-never-fires bug
      setTimeout(_buildAndSpeak, 80);
    } else {
      synth.onvoiceschanged = () => {
        synth.onvoiceschanged = null;
        setTimeout(_buildAndSpeak, 80);
      };
      // Fallback if onvoiceschanged never fires
      setTimeout(_buildAndSpeak, 400);
    }
  });
}

/* ==========================================================
   SPEECH-TO-TEXT (Recording)
========================================================== */

/* ==========================================================
   LANGUAGE HELPERS
   English-only interview.
   Non-English (Devanagari/Marathi/Hindi) detection is used
   to politely redirect the user — not to translate/process.
========================================================== */

// Detect any Devanagari script in the transcript
const _DEVANAGARI_RANGE = /[\u0900-\u097F]/;

// Common Marathi/Hindi romanised words that are unambiguous
const _MARATHI_ROMAN_WORDS = /\b(mhanje|aahe|hote|karte|kela|nahi|naahi|samajla|samajat|majhya|bolto|bolte|sanga|sangte|prashan|tyachi|aplya|shevati|mahit|ajun|khup|mala|uttar|kalat)\b/i;

/**
 * Returns true if the text appears to be non-English
 * (Devanagari script OR unambiguous Marathi romanised words).
 */
function _liIsNonEnglish(text) {
  return _DEVANAGARI_RANGE.test(text) || _MARATHI_ROMAN_WORDS.test(text);
}

// Keep _liIsMarathi as an alias so no other code breaks
function _liIsMarathi(text) { return _liIsNonEnglish(text); }
function _liIsMarathiIDK(text) { return false; }  // not used in English-only mode

/**
 * Detect "explain again / I still didn't understand" — triggers second mentor pass.
 */
function _liIsExplainAgainRequest(text) {
  const t = text.trim().toLowerCase();
  return /\b(explain\s+(again|once\s+more|it\s+again)|can\s+you\s+explain|please\s+explain|i\s+(still\s+)?(didn.?t|don.?t)\s+understand|once\s+more\s+please)\b/i.test(t);
}

/* ==========================================================
   END-OF-SPEECH (EOS) TIMER
   ─────────────────────────────────────────────────────────
   Design:
   • Arms only when hasSpeechContent=true AND _speechActive=false.
   • ANY new speech (onspeechstart OR interim onresult) cancels it.
   • Fires liSubmitAnswer() after _EOS_PAUSE_MS of real silence.
   • Threshold is 1 word, not 4 — so short answers also auto-submit.

   Two-tier reset:
     onspeechstart  → _liClearEosTimer()          (user resumed talking)
     onresult(any)  → _liResetEosIfSpeaking()     (interim text = still talking)
     onspeechend    → _liArmEosTimer()            (user paused/stopped)
     onend(restart) → preserves timer — do NOT clear on restart
========================================================== */

// Auto-submit is DISABLED — answer submission is manual via "Submit Answer" button only.
// These functions are kept as no-ops so all call sites remain valid without changes.

function _liArmEosTimer()        { /* auto-submit disabled — user clicks Submit Answer */ }
function _liClearCountdownInterval() { /* no-op */ }

/**
 * Cancel the EOS timer (kept as a no-op since auto-submit is disabled,
 * but called from multiple places so must remain defined).
 */
function _liCancelEosTimer() {
  if (LiveInterview.eosTimer) {
    clearTimeout(LiveInterview.eosTimer);
    LiveInterview.eosTimer = null;
  }
  LiveInterview._pendingEosArm = false;
}

function _liClearEosTimer() {
  _liCancelEosTimer();
}

/** Update the small status line inside the answer panel */
function _liSetAutoStatus(text) {
  const el = document.getElementById('liAutoStatus');
  if (el) {
    el.textContent = text;
    el.style.opacity = text ? '1' : '0';
  }
}

/* ==========================================================
   SPEECH-TO-TEXT (Recording)
   Continuous STT with intelligent Voice-Activity-Detection.

   Flow:
     onspeechstart  → user started speaking, cancel EOS debounce
     onresult       → accumulate transcript, reset silence timer
     onspeechend    → user paused/stopped; arm EOS debounce
     onend          → browser closed session; restart unless evaluating

   The microphone NEVER starts while isSpeaking (TTS) is true.
   There is NO fixed 3-second (or any fixed) answer timer.
========================================================== */

function liStartRecording() {
  // Hard guard: never start mic while AI is speaking
  if (LiveInterview.isSpeaking)    return;
  if (LiveInterview.isListening)   return;
  if (LiveInterview.isEvaluating)  return;
  // In text-only mode or no STT support — user types manually
  if (LiveInterview._textOnlyMode) return;
  if (!('SpeechRecognition' in window) && !('webkitSpeechRecognition' in window)) return;

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recog = new SR();
  recog.continuous     = true;
  recog.interimResults = true;
  recog.lang           = 'en-US';

  LiveInterview.recognition      = recog;
  LiveInterview.isListening      = true;
  LiveInterview._recogRestarting = false;
  LiveInterview.fillerCount      = 0;
  LiveInterview.wordCount        = 0;

  // ── finalTranscript is stored on LiveInterview so it survives
  //    recogniser restarts (the browser closes the session after ~7s
  //    of silence and onend fires; we restart but must keep prior text).
  if (!LiveInterview._finalTranscript) LiveInterview._finalTranscript = '';

  /* ── onstart ── */
  recog.onstart = () => {
    if (LiveInterview.isSpeaking) {
      LiveInterview.isListening = false;
      try { recog.stop(); } catch {}
      return;
    }
    _liSetRecIndicator(true);
    _liSetVolumeBar(true);
    const micBtn = document.getElementById('liMicBtn');
    if (micBtn) micBtn.classList.add('recording');
    _liSetAIStatus('listening', '🎤 Listening… speak clearly');
    LiveInterview.silenceSeconds = 0;
  };

  /* ── onspeechstart — user started vocalising ── */
  recog.onspeechstart = () => {
    LiveInterview._speechActive   = true;
    LiveInterview._speechDetected = true;

    // ── TTS INTERRUPT: user speech has priority over AI speech ──
    if (LiveInterview.isSpeaking && LiveInterview._ttsInterruptResolve) {
      LiveInterview.synthesis?.cancel();
      LiveInterview.isSpeaking           = false;
      LiveInterview.currentUtterance     = null;
      _liStopSoundWave();
      const res = LiveInterview._ttsInterruptResolve;
      LiveInterview._ttsInterruptResolve = null;
      res();
    }

    // ── User is speaking → cancel EOS countdown immediately ──
    _liCancelEosTimer();
    _liSetAutoStatus('');
    LiveInterview.silenceSeconds = 0;
    _liSetAIStatus('listening', '🎤 Speaking…');
  };

  /* ── onspeechend — VAD detected end of vocalisation ── */
  recog.onspeechend = () => {
    LiveInterview._speechActive = false;
    // The browser's VAD fired — speech stopped.
    // hasSpeechContent may be false here if the final onresult segment
    // hasn't arrived yet (Chrome delivers final ~200ms after onspeechend).
    // We set a flag so the subsequent onresult final can arm immediately.
    LiveInterview._pendingEosArm = true;
    // Auto-submit disabled — just update status
    if (LiveInterview.hasSpeechContent && !LiveInterview.isEvaluating &&
        !LiveInterview.mentorMode) {
      _liSetAIStatus('listening', '🎤 Ready — click Submit Answer when done');
    }
  };

  /* ── onresult ── */
  recog.onresult = (e) => {
    if (LiveInterview.isSpeaking) return;   // TTS active — ignore stray results

    LiveInterview.silenceSeconds = 0;       // any result = user activity

    let interim = '';

    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;

      if (e.results[i].isFinal) {
        LiveInterview._finalTranscript += t + ' ';

        // Filler word counting
        const fillerRx = /\b(um+|uh+|er+|ah+|like|you know|basically|literally|actually)\b/gi;
        const found = (t.match(fillerRx) || []).length;
        LiveInterview.fillerCount    += found;
        LiveInterview.sessionFillers += found;
      } else {
        interim = t;
        // Interim text = user is still mid-sentence → cancel any pending submit.
        if (interim.trim().length > 0) {
          LiveInterview._pendingEosArm = false;
          _liCancelEosTimer();
          _liSetAutoStatus('');
        }
      }
    }

    // Update the visible transcript textarea
    const ta = document.getElementById('liTranscriptText');
    if (ta) {
      const combined = (LiveInterview._finalTranscript + interim).trimStart();
      ta.value = combined;
      const wc = combined.trim().split(/\s+/).filter(Boolean).length;
      LiveInterview.wordCount = wc;
      _liUpdateWordCount(wc);

      // Any spoken word activates auto-submit eligibility.
      if (wc >= 1 && !LiveInterview.hasSpeechContent) {
        LiveInterview.hasSpeechContent = true;
      }

      // Enable the Submit Answer button once the user has spoken ≥ 3 words
      if (!LiveInterview.mentorMode && !LiveInterview.isEvaluating) {
        const wc = (LiveInterview._finalTranscript || '').trim().split(/\s+/).filter(Boolean).length;
        _liSetSubmitBtn(wc >= 3, 'Submit Answer');
      }

      // EOS auto-arm is disabled — no-op call kept for code stability
      if (LiveInterview.hasSpeechContent &&
          !LiveInterview._speechActive &&
          LiveInterview._pendingEosArm &&
          !LiveInterview.isEvaluating &&
          !LiveInterview.mentorMode &&
          !LiveInterview.eosTimer) {
        LiveInterview._pendingEosArm = false;
        // Auto-submit disabled — just clear the pending flag; user uses Submit button
      }
    }

    // ── Work only with finalTranscript for command detection ──
    const ft          = LiveInterview._finalTranscript;
    const lowerFinal  = ft.toLowerCase();

    if (!ft.trim()) return;   // nothing finalized yet — nothing to route

    // ── Non-English redirect ──
    if (_liIsNonEnglish(ft) && ft.trim().split(/\s+/).length >= 3) {
      const reminder = "Please answer in English so I can accurately evaluate your interview. Let me repeat the question.";
      LiveInterview._finalTranscript = '';
      const taLang = document.getElementById('liTranscriptText');
      if (taLang) taLang.value = '';
      _liClearEosTimer();
      liStopRecording();
      _liSetAIStatus('speaking', reminder);
      _liSpeak(reminder).then(() => {
        if (LiveInterview.active && !LiveInterview.isEvaluating) liAskAgain();
      });
      return;
    }

    // ── MENTOR MODE: block normal submission; YES/NO/style handled by buttons ──
    if (LiveInterview.mentorMode) {
      return;   // transcript accumulates but confirmation is button-driven
    }

    // ── Normal interview mode ──

    // Explain-again voice trigger
    if (LiveInterview._awaitingExplain && _liIsExplainAgainRequest(lowerFinal)) {
      LiveInterview._finalTranscript = '';
      const ta3 = document.getElementById('liTranscriptText');
      if (ta3) ta3.value = '';
      _liClearEosTimer();
      liStopRecording();
      _liHandleExplainAgain();
      return;
    }

    // Mentor trigger mid-answer
    if (_MENTOR_TRIGGER.test(lowerFinal) && ft.trim().split(/\s+/).length >= 3) {
      LiveInterview._finalTranscript = '';
      const taMT = document.getElementById('liTranscriptText');
      if (taMT) taMT.value = '';
      _liClearEosTimer();
      liStopRecording();
      const q = LiveInterview.questions[LiveInterview.currentQ];
      if (q) _liHandleSkipOrIDK(q, '[User requested explanation]');
      return;
    }

    // Ask-again voice trigger
    if (/can you repeat|please ask again|ask again|repeat the question|say that again/i.test(lowerFinal)) {
      LiveInterview._finalTranscript = '';
      const ta2 = document.getElementById('liTranscriptText');
      if (ta2) ta2.value = '';
      _liClearEosTimer();
      liStopRecording();
      liAskAgain();
      return;
    }

    // Instant-skip keywords
    const skipNow = /^(skip|next|pass|i don.?t know|i don.?t remember|no answer)$/i.test(ft.trim());
    if (skipNow) {
      _liClearEosTimer();
      liStopRecording();
      liSubmitAnswer();
      return;
    }
  };

  /* ── onerror ── */
  recog.onerror = (e) => {
    if (e.error === 'no-speech') return;   // benign — silence timer handles it
    if (e.error !== 'aborted') {
      showToast(`Mic error: ${e.error}`, 'warning', 'Recording');
    }
    LiveInterview.isListening = false;
    _liSetRecIndicator(false);
    _liSetVolumeBar(false);
    const micBtn = document.getElementById('liMicBtn');
    if (micBtn) micBtn.classList.remove('recording');
  };

  /* ── onend — browser closed the recognition session ──
     Chrome closes continuous recognition after ~7 s of silence.
     We restart it to keep the mic "always on" during the question.
     IMPORTANT: do NOT clear _finalTranscript or hasSpeechContent on
     restart — the user may have spoken already and the EOS timer may
     be running; restarting must not lose that state.
  ── */
  recog.onend = () => {
    if (!LiveInterview.isListening)     return;
    if (LiveInterview.isEvaluating)     return;
    if (LiveInterview.isSpeaking)       return;
    if (!LiveInterview.active)          return;
    if (LiveInterview._recogRestarting) return;
    // If EOS timer is already armed, do NOT restart — let it fire
    if (LiveInterview.eosTimer)         return;

    LiveInterview._recogRestarting = true;
    setTimeout(() => {
      LiveInterview._recogRestarting = false;
      if (LiveInterview.isListening && !LiveInterview.isEvaluating &&
          !LiveInterview.isSpeaking && LiveInterview.active &&
          !LiveInterview.eosTimer) {
        try { recog.start(); } catch { liStopRecording(); }
      }
    }, 150);
  };

  try {
    recog.start();
  } catch {
    LiveInterview.isListening = false;
  }
}

/**
 * Helper: clear transcript + EOS state, stop recogniser, then call handler.
 * Used by mentor mode dispatches to avoid duplicating 4 lines everywhere.
 */
function _liMentorDispatch(handler) {
  LiveInterview._finalTranscript = '';
  const ta = document.getElementById('liTranscriptText');
  if (ta) ta.value = '';
  _liClearEosTimer();
  liStopRecording();
  handler();
}

function liStopRecording() {
  LiveInterview.isListening      = false;
  LiveInterview._speechActive    = false;
  LiveInterview._recogRestarting = false;
  _liClearEosTimer();
  if (LiveInterview.recognition) {
    try { LiveInterview.recognition.abort(); } catch {}   // abort is safer than stop()
    LiveInterview.recognition = null;
  }
  _liSetRecIndicator(false);
  _liSetVolumeBar(false);
  const micBtn = document.getElementById('liMicBtn');
  if (micBtn) micBtn.classList.remove('recording');
}

/* ==========================================================
   ASK AGAIN
========================================================== */

async function liAskAgain() {
  if (!LiveInterview.active) return;

  // Reset speech state — mic will start fresh after TTS completes
  liStopRecording();
  _liClearEosTimer();
  _liClearSilenceTimer();
  LiveInterview.hasSpeechContent  = false;
  LiveInterview._speechActive     = false;
  LiveInterview._speechDetected   = false;
  LiveInterview._finalTranscript  = '';   // fresh transcript for the repeat answer

  const q = LiveInterview.questions[LiveInterview.currentQ];
  if (!q) return;

  // Clear transcript so we get a fresh answer after the repeat
  const ta = document.getElementById('liTranscriptText');
  if (ta) ta.value = '';
  _liUpdateWordCount(0);
  _liSetAutoStatus('');

  // ── TTS FIRST — mic only opens after this await returns ──
  _liSetAIStatus('speaking', 'Repeating the question…');
  await _liSpeak(`Of course. ${q.text}`);

  if (!LiveInterview.active) return;   // session may have ended during TTS

  // ── Mic opens here, after TTS is fully done ──
  _liSetAIStatus('listening', '🎤 Listening… speak your answer');
  liStartRecording();
  _liStartSilenceTimer();
}

/* ==========================================================
   SUBMIT ANSWER
========================================================== */

/* ==========================================================
   SKIP / IDK / IRRELEVANT DETECTION HELPERS
========================================================== */

// ── Exact-match IDK / skip triggers (whole utterance) ──
const _IDK_PATTERNS = /^(i\s+don'?t?\s+know|i\s+don'?t?\s+remember|i\s+have\s+no\s+idea|no\s+idea|idk|skip|pass|no\s+answer|no\s*,?\s*sir\.?|no\s*ma'?am\.?|not\s+sure|i\s+am\s+not\s+sure|i'?m\s+not\s+sure|i\s+cannot\s+answer|i\s+can'?t\s+answer|no\.?|nope\.?)$/i;

// ── Mentor-trigger phrases (anywhere in the utterance) ──
// These switch the AI from interviewer to mentor mode immediately.
const _MENTOR_TRIGGER = /\b(can\s+you\s+explain|please\s+explain|explain\s+(this|it|again|once\s+more)|i\s+don'?t?\s+understand|i\s+didn'?t?\s+understand|this\s+is\s+my\s+weak\s+(topic|area|concept)|this\s+(concept|topic)\s+is\s+(weak|new|difficult|hard)\s+(for|to)\s+me|i\s+need\s+(help|more|clarification|an\s+explanation)|can\s+you\s+teach\s+me|teach\s+me|help\s+me\s+understand|i'?m\s+(confused|not\s+sure|unsure|lost)|i\s+(forgot|don'?t?\s+remember|can'?t?\s+recall)|what\s+(is|does|are)\s+|how\s+does\s+|why\s+(is|does|do|are)\s+)\b/i;

// ── Yes (understood) confirmation phrases ──
const _MENTOR_YES = /^(yes|yes\s+sir|yes\s+ma'?am|yep|yeah|got\s+it|i\s+got\s+it|understood|i\s+understand|i\s+understood|clear|it'?s\s+clear|now\s+i\s+understand|now\s+i\s+get\s+it|makes\s+sense|perfect|great|okay|ok|sure|i\s+see|i\s+see\s+now|crystal\s+clear|absolutely|definitely)$/i;

// ── No (not clear) confirmation phrases ──
const _MENTOR_NO = /^(no|not\s+clear|not\s+yet|not\s+really|explain\s+again|please\s+(simplify|explain\s+again|repeat)|i\s+still\s+don'?t?\s+(understand|get\s+it)|i'?m\s+still\s+(confused|not\s+sure)|can\s+you\s+simplify|once\s+more|one\s+more\s+time|i\s+didn'?t?\s+get\s+that)$/i;

// ── Style option selection phrases ──
const _MENTOR_STYLE_MAP = {
  '1': 'example',   '2': 'definition', '3': 'steps',
  '4': 'code',      '5': 'analogy',    '6': 'practical',
  'real.world example': 'example',
  'simple definition': 'definition',
  'step.by.step': 'steps',
  'programming.*(code|example)': 'code',
  'visual|analogy|imagination': 'analogy',
  'everyday|practical example': 'practical',
};

function _liIsSkipAnswer(text) {
  const t = text.trim();
  return _IDK_PATTERNS.test(t) || t.length < 10;
}

/**
 * Returns the style key if the user's text matches a menu option, else null.
 */
function _liParseMentorStyle(text) {
  const t = text.trim().toLowerCase();
  for (const [pattern, style] of Object.entries(_MENTOR_STYLE_MAP)) {
    if (new RegExp(pattern, 'i').test(t)) return style;
  }
  return null;
}

// Detect meaningless repeating noise patterns (test, hello, mic check, etc.)
const _REPEAT_PATTERNS = /^(test|testing|hello|hi|hey|mic\s*check|check|can\s+you\s+hear|is\s+this\s+on|one\s+two|one\s+two\s+three|blah|la+|ha+|na+|ok+|okay+|yes+|no+)[\s.,!]*$/i;

function _liIsIrrelevantAnswer(text, questionText) {
  const t = text.trim().toLowerCase();
  const words = t.split(/\s+/).filter(Boolean);

  // Repeating meaningless content
  if (_REPEAT_PATTERNS.test(t)) return true;

  // Very short — already handled as skip
  if (words.length < 5) return false;

  // Contains any technical or meaningful words — likely not irrelevant
  const meaningfulWords = words.filter(w => w.length > 4);
  if (meaningfulWords.length >= 3) return false;

  // Mostly single chars or numbers — gibberish
  const gibberish = words.filter(w => w.length <= 2).length / words.length;
  if (gibberish > 0.6) return true;

  return false;
}

/** Enable/disable the Submit Answer button and update its label */
function _liSetSubmitBtn(enabled, label) {
  const btn = document.getElementById('liSubmitAnswerBtn');
  if (!btn) return;
  btn.disabled = !enabled;
  if (label !== undefined) {
    btn.innerHTML = label !== null
      ? `<i class="fas fa-paper-plane"></i> ${label}`
      : btn.innerHTML;
  }
  btn.classList.toggle('loading', !enabled && label === 'Evaluating…');
}

/** Enable/disable the YES/NO mentor confirmation buttons */
function _liSetMentorButtons(visible, enableYes, enableNo) {
  const wrap = document.getElementById('liMentorConfirmBtns');
  if (wrap) wrap.style.display = visible ? 'flex' : 'none';
  const yesBtn = document.getElementById('liMentorYesBtn');
  const noBtn  = document.getElementById('liMentorNoBtn');
  if (yesBtn) yesBtn.disabled = !enableYes;
  if (noBtn)  noBtn.disabled  = !enableNo;
}

/** Enable/disable the style-selection buttons for second explanation */
function _liSetStyleButtons(visible) {
  const wrap = document.getElementById('liMentorStyleBtns');
  if (wrap) wrap.style.display = visible ? 'flex' : 'none';
}

async function liSubmitAnswer() {
  // Strict guard — prevent duplicate API calls / double-submit
  if (LiveInterview.isEvaluating) return;
  if (!LiveInterview.active)      return;
  if (LiveInterview.isSpeaking)   return;   // do not submit while TTS is playing

  // Lock immediately + update button UI
  LiveInterview.isEvaluating = true;
  _liSetSubmitBtn(false, 'Evaluating…');

  _liClearSilenceTimer();
  _liClearEosTimer();
  liStopRecording();

  // Use the accumulated finalTranscript as source of truth.
  // The textarea value is the display mirror; _finalTranscript is the state.
  const rawAnswer = (LiveInterview._finalTranscript || '').trim()
    || document.getElementById('liTranscriptText')?.value?.trim()
    || '';
  const answer = rawAnswer;

  // Clear the state buffer now that we've consumed it
  LiveInterview._finalTranscript = '';

  const q = LiveInterview.questions[LiveInterview.currentQ];

  // ── Detect silence / no answer ──
  if (!answer || answer.length < 3) {
    LiveInterview.isEvaluating = false;   // release lock so skip handler can set it
    showToast('No answer detected — marking as skipped.', 'warning', 'No Answer');
    await _liHandleSkipOrIDK(q, '[No answer — silence detected]');
    return;
  }

  // ── Detect "I don't know" / skip responses ──
  if (_liIsSkipAnswer(answer)) {
    LiveInterview.isEvaluating = false;
    await _liHandleSkipOrIDK(q, answer);
    return;
  }

  // ── Detect irrelevant / gibberish responses ──
  if (_liIsIrrelevantAnswer(answer, q.text)) {
    LiveInterview.isEvaluating = false;
    await _liHandleIrrelevantAnswer(q, answer);
    return;
  }

  // ── Normal evaluation path ── (isEvaluating already true from guard above)
  LiveInterview.consecutiveSkips = 0;
  LiveInterview.sessionWords += (answer.split(/\s+/).filter(Boolean).length);

  _liSetAIStatus('thinking', 'Evaluating your answer…');
  _liShowThinking(true, 'Saarthi AI is evaluating…');

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const [evalResp, voiceResp] = await Promise.all([
      fetch(base + '/api/evaluate-answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          question:      q.text,
          questionType:  q.type,
          answer,
          jobRole:       LiveInterview.profile.jobRole,
          targetCompany: LiveInterview.profile.targetCompany,
          // Feature 13: pass full profile so Llama can evaluate with context
          experience:    LiveInterview.profile.experience    || 'Fresher',
          interviewType: LiveInterview.profile.interviewType || 'Mixed',
          difficulty:    LiveInterview.profile.difficulty    || 'Medium',
        }),
      }).then(r => r.json()).catch(() => _liDemoEval()),

      fetch(base + '/api/analyze-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          transcript:    answer,
          question:      q.text,
          questionType:  q.type,
          jobRole:       LiveInterview.profile.jobRole,
          targetCompany: LiveInterview.profile.targetCompany,
        }),
      }).then(r => r.json()).catch(() => _liDemoVoice(answer)),
    ]);

    const score      = evalResp.score      ?? 7;
    const voiceScore = voiceResp.voiceScore ?? voiceResp;

    LiveInterview.answers.push({
      question:   q.text,
      answer,
      evalScore:  score,
      voiceScore,
      evaluation: evalResp,
      skipped:    false,
    });
    LiveInterview.voiceScores.push({ questionIndex: LiveInterview.currentQ, voiceScore });

    // Show mini score toast
    _liShowEvalToast(score);
    _liShowThinking(false);

    // ── Advance question counter BEFORE entering feedback/mentor flow ──
    LiveInterview.currentQ++;
    LiveInterview.isEvaluating = false;

    // ── Feature 1: Update Recovery Coach tracking BEFORE delivering feedback ──
    _liUpdateRecoveryCoach(score, q, evalResp);

    // ── Deliver feedback (+ enter Mentor Mode if needed) ──
    await _liDeliverFeedback(q, answer, score, evalResp, /*isMarathi=*/false, /*isSkip=*/false);

    // For correct answers (score ≥ 8), _liDeliverFeedback returns without entering
    // mentor mode, so we advance here.  For incorrect/partial, mentor mode will
    // call _liMentorExitToInterview → _liPresentQuestion itself.
    if (score >= 8) {
      // ── Feature 2: Adaptive Depth — inject a deeper follow-up on strong answers ──
      await _liMaybeInjectAdaptiveQuestion(q, score);
      if (LiveInterview.currentQ < LiveInterview.questions.length) {
        await _liPresentQuestion(LiveInterview.currentQ);
      } else {
        await _liFinishInterview();
      }
    }

  } catch (err) {
    _liShowThinking(false);
    LiveInterview.isEvaluating = false;
    _liSetSubmitBtn(true, 'Submit Answer');   // re-enable so user can retry
    showToast(`Evaluation error: ${err.message}`, 'error', 'Evaluation');
    // Re-open mic so user can try again
    if (LiveInterview.active && !LiveInterview.isSpeaking) {
      _liSetAIStatus('listening', '🎤 Please try again…');
      liStartRecording();
      _liStartSilenceTimer();
    }
  }
}

/* ==========================================================
   HONEST FEEDBACK DELIVERY
   After every evaluated answer:
     8–10  → Correct   → honest praise → next question
     6–7   → Partial   → what was missing → enter Mentor Mode
     0–5   → Incorrect → professional correction → Mentor Mode
     Skip  → No answer → open with "that's okay" → Mentor Mode
   Never false praise. Never "check the docs."
========================================================== */

/**
 * Central function called after every answer is evaluated.
 * For incorrect/partial/skip answers, ENTERS mentor mode —
 * meaning the AI teaches the concept and then asks for confirmation.
 */
async function _liDeliverFeedback(q, answer, score, evalResp, isMarathi, isSkip) {
  if (isSkip) {
    // ── Skip / IDK — go straight to mentor teaching mode ──
    await _liEnterMentorMode(q, evalResp, /*openSpeech=*/
      `That is alright. Not knowing every answer is completely normal. Let me teach you this concept right now.`
    );
    return;
  }

  if (score >= 8) {
    // ── Correct answer — genuine praise, NO mentor mode ──
    const praises = [
      `That is a correct and well-structured answer. Excellent work.`,
      `Very good. Your answer clearly demonstrates strong understanding of this concept.`,
      `Correct. That was an impressive answer. Well done.`,
    ];
    const speech = praises[Math.floor(Math.random() * praises.length)];
    _liSetAIStatus('speaking', speech);
    await _liSpeak(speech);
    return;
  }

  if (score >= 6) {
    // ── Partially correct → state the gap → enter Mentor Mode ──
    // Prefer new structured field what_was_missing, fall back to missingPoints
    const missingRaw = evalResp.what_was_missing
      ? (Array.isArray(evalResp.what_was_missing)
          ? evalResp.what_was_missing[0]
          : String(evalResp.what_was_missing))
      : evalResp.missingPoints
        ? String(evalResp.missingPoints).split('\n')[0].replace(/^[•\-\*]\s*/, '')
        : '';
    const missing = (missingRaw || '').slice(0, 130);

    const evalSpeech = missing
      ? `That is a good attempt. However, your answer is incomplete. The key point you missed is — ${missing}.`
      : `That is a good attempt, but a few important details are missing.`;
    await _liEnterMentorMode(q, evalResp, evalSpeech);
    return;
  }

  // ── Incorrect answer (score 0–5) → professional correction → Mentor Mode ──
  // Use what_was_wrong if available for a more specific opening
  const wrongRaw = evalResp.what_was_wrong
    ? (Array.isArray(evalResp.what_was_wrong)
        ? evalResp.what_was_wrong[0]
        : String(evalResp.what_was_wrong))
    : '';
  const evalSpeech = wrongRaw
    ? `That answer is not quite right. ${wrongRaw.slice(0, 120)}. Let me explain this concept clearly.`
    : `That answer is not quite right. Let me explain this concept clearly so it becomes easy for you to answer in any interview.`;
  await _liEnterMentorMode(q, evalResp, evalSpeech);
}

/* ==========================================================
   MENTOR MODE — FULL TEACHING FLOW
   ─────────────────────────────────────────────────────────
   Step 0  → _liEnterMentorMode : speaks evalSpeech + full
             concept explanation → asks "Did you understand?"
             sets mentorStep = 1
   Step 1  → onresult routes:
             YES → _liMentorHandleYes  (praise + continue)
             NO  → _liMentorHandleNo   (offer 6 style options)
   Step 2  → onresult routes style number/name
             → _liMentorSecondExplain(style)
             → asks final "Is the concept clear?"
             sets mentorStep = 3
   Step 3  → onresult routes:
             YES → _liMentorHandleYes
             NO  → _liMentorFinalSummary (30-45s) + weak topic
   After any YES or final summary → _liMentorExitToInterview
========================================================== */

/**
 * Build the full first-pass mentor speech:
 *   1. eval feedback (passed in)
 *   2. What was correct / incorrect
 *   3. The ideal interview answer
 *   4. Why this concept matters
 *   5. Real-world analogy
 *   6. Interview tip
 *   7. "Did you understand?" confirmation request
 */
function _liMentorExplanation(q, evalResp, isSecond) {
  // Use new structured fields where available, fall back to legacy fields
  const ideal = evalResp?.improved_sample_answer
    ? String(evalResp.improved_sample_answer).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
    : evalResp?.idealAnswer
      ? String(evalResp.idealAnswer).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
      : '';

  const conceptExplanation = evalResp?.concept_explanation
    ? String(evalResp.concept_explanation).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
    : '';

  // Extract missing points — prefer new structured arrays
  const missingArr = evalResp?.what_was_missing
    ? (Array.isArray(evalResp.what_was_missing)
        ? evalResp.what_was_missing
        : [String(evalResp.what_was_missing)])
    : evalResp?.missingPoints
      ? String(evalResp.missingPoints).split('\n').map(l => l.replace(/^[•\-\*\d.]+\s*/, '').trim()).filter(Boolean)
      : [];
  const missing = missingArr.slice(0, 3).join('. ').trim();

  // Extract how-to-improve tip
  const howToImprove = evalResp?.how_to_improve
    ? (Array.isArray(evalResp.how_to_improve)
        ? evalResp.how_to_improve[0]
        : String(evalResp.how_to_improve))
    : '';

  const hint  = q?.hint  ? String(q.hint).slice(0, 150) : '';
  const qText = q?.text  ? String(q.text).slice(0, 200) : 'this concept';

  if (isSecond) {
    // Shorter, simpler restatement used by style-based second explanations only
    const core = conceptExplanation || ideal;
    const shortCore = core.slice(0, 200);
    return shortCore
      ? `Let me give you a simpler explanation. ${shortCore} Remember — ${hint || 'this concept is essential for technical interviews'}. Is the concept clear now?`
      : `Please focus on this key idea — ${hint || 'this concept is core to the topic'}. Is the concept clear now?`;
  }

  // Full first-pass explanation
  const parts = [];

  // Step 1 — what was missing or wrong (from structured fields)
  if (missing) {
    parts.push(`The important points that were missing are — ${missing}.`);
  }

  // Step 2 — concept explanation (preferred over ideal answer for clarity)
  if (conceptExplanation) {
    parts.push(`Let me explain this concept. ${conceptExplanation.slice(0, 280)}.`);
  } else if (ideal) {
    // Step 2b — improved sample answer / what should have been said
    parts.push(`The correct answer to this question is — ${ideal.slice(0, 280)}.`);
  }

  // Step 3 — how to improve communication / structure
  if (howToImprove) {
    parts.push(`Here is how you can answer better — ${String(howToImprove).slice(0, 150)}.`);
  }

  // Step 4 — why this concept matters
  if (hint) {
    parts.push(`This concept is very important in interviews because — ${hint}.`);
  } else {
    parts.push(`This is a commonly tested concept in technical interviews and understanding it well can significantly boost your score.`);
  }

  // Step 5 — interview tip
  parts.push(`If this question comes up in a real interview, start by stating the definition clearly, then give one real-world example, and finally mention any trade-offs or limitations if applicable.`);

  // Step 6 — understanding check
  parts.push(`Did you understand this concept? Please say yes if it is clear, or no if you would like me to explain it in a different way.`);

  return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Enter Mentor Mode:
 *  1. Speaks the evalSpeech (feedback on the answer)
 *  2. Speaks the full concept explanation
 *  3. Sets mentorStep = 1 and opens the mic for confirmation
 */
async function _liEnterMentorMode(q, evalResp, openSpeech) {
  LiveInterview.mentorMode     = true;
  LiveInterview.mentorStep     = 1;
  LiveInterview.mentorQ        = q;
  LiveInterview.mentorEvalResp = evalResp;
  LiveInterview.isEvaluating   = true;

  // Hide answer submission controls during mentor mode
  _liSetSubmitBtn(false, null);
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);

  // Use concept_understood from Llama to decide depth of explanation.
  const conceptUnderstood = evalResp?.concept_understood === true;
  const needsExplanation  = evalResp?.needs_concept_explanation !== false;
  const commFeedback      = evalResp?.communication_feedback
    ? String(evalResp.communication_feedback).trim() : '';

  let explanation;
  if (conceptUnderstood && !needsExplanation && commFeedback) {
    explanation = `${commFeedback.slice(0, 200)} Here is how a strong interview answer sounds. ${(evalResp?.improved_sample_answer || evalResp?.idealAnswer || '').slice(0, 250)} Did you understand how to structure this better?`;
  } else {
    explanation = _liMentorExplanation(q, evalResp, /*isSecond=*/false);
  }

  const fullSpeech = `${openSpeech} ${explanation}`.replace(/\s{2,}/g, ' ').trim();

  _liSetAIStatus('speaking', 'Mentor Mode — teaching the concept…');
  await _liSpeak(fullSpeech);

  if (!LiveInterview.active) return;

  LiveInterview.isEvaluating = false;

  // Show YES / NO buttons — user must click explicitly (no voice/silence auto-trigger)
  _liSetAIStatus('', '');
  _liSetMentorButtons(true, true, true);
  _liSetAIStatus('listening', '👇 Click YES if clear, or NO for a different explanation');
}

/**
 * User clicked YES — they understood.
 * Called by button: onclick="liMentorClickYes()"
 */
async function liMentorClickYes() {
  if (!LiveInterview.active)    return;
  if (LiveInterview.isEvaluating) return;
  _liMentorHandleYes();
}

/**
 * User clicked NO — they did not understand.
 * Called by button: onclick="liMentorClickNo()"
 */
async function liMentorClickNo() {
  if (!LiveInterview.active)    return;
  if (LiveInterview.isEvaluating) return;
  _liMentorHandleNo();
}

/**
 * User said YES — they understood.
 * Praise them, exit mentor mode, continue interview.
 */
async function _liMentorHandleYes() {
  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = true;
  _liClearSilenceTimer();
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);

  const speech = `Excellent! I am glad the concept is clear now. Let us continue with the interview.`;
  _liSetAIStatus('speaking', speech);
  await _liSpeak(speech);

  _liMentorExitToInterview();
}

/**
 * User said NO — they did not understand.
 * Show 6 style buttons instead of speaking a menu.
 */
async function _liMentorHandleNo() {
  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = true;
  _liClearSilenceTimer();
  _liSetMentorButtons(false, false, false);

  LiveInterview.mentorStep = 2;

  const speech = `No problem at all. Please choose how you would like me to explain it.`;
  _liSetAIStatus('speaking', 'Mentor Mode — choose explanation style…');
  await _liSpeak(speech);

  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = false;

  // Show style buttons — user picks by clicking
  _liSetStyleButtons(true);
  _liSetAIStatus('listening', '👇 Choose an explanation style below');
}

/**
 * User selected a style (1–6 or by name).
 * Give a second explanation using a completely different approach.
 * Called by button: onclick="liMentorClickStyle('example')" etc.
 */

/** Public entry point for style button clicks */
async function liMentorClickStyle(style) {
  if (!LiveInterview.active)      return;
  if (LiveInterview.isEvaluating) return;
  _liSetStyleButtons(false);
  await _liMentorSecondExplain(style);
}

async function _liMentorSecondExplain(style) {
  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = true;
  _liClearSilenceTimer();
  _liSetStyleButtons(false);

  LiveInterview.mentorStep = 3;
  const q        = LiveInterview.mentorQ;
  const evalResp = LiveInterview.mentorEvalResp || {};
  const ideal    = evalResp?.idealAnswer
    ? String(evalResp.idealAnswer).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
    : '';
  const hint  = q?.hint ? String(q.hint).slice(0, 150) : '';
  const qText = q?.text ? String(q.text).slice(0, 200) : 'this concept';

  let speech = '';

  switch (style) {
    case 'example':
      speech = `Let me explain with a real-world example. ${
        ideal
          ? `Imagine you are working at a company. ${ideal.slice(0, 200)} This is exactly how ${qText.slice(0, 60)} works in practice.`
          : `Think of this concept like a real-world scenario you encounter every day. ${hint || 'It is about organising information in a predictable way.'}`
      }`;
      break;
    case 'definition':
      speech = `Let me give you a clean, simple definition. ${
        ideal
          ? `${qText.slice(0, 80)} means — ${ideal.slice(0, 200)}`
          : `${hint || 'This concept involves a core principle of software design that makes code more predictable and maintainable.'}`
      } That is the simplest way to understand it.`;
      break;
    case 'steps':
      speech = `Let me walk you through it step by step. ${
        ideal
          ? `Step one — understand what ${qText.slice(0, 50)} means. ${ideal.slice(0, 100)} Step two — understand why it is needed. ${hint || 'It helps solve a common problem in software.'} Step three — practice applying it with a small example.`
          : `Step one — read the definition. Step two — find a real-world use case. Step three — write a small code example. Step four — explain it back in your own words.`
      }`;
      break;
    case 'code':
      speech = `Let me explain this with a code perspective. ${
        ideal
          ? `When you implement ${qText.slice(0, 50)}, the key principle is — ${ideal.slice(0, 180)} In code, this typically looks like defining the structure first, then applying the behaviour.`
          : `When writing code for this concept, focus on clarity and single responsibility. ${hint || 'Each function or class should do one thing and do it well.'}`
      }`;
      break;
    case 'analogy':
      speech = `Let me use an everyday analogy to make this crystal clear. ${
        ideal
          ? `Think of ${qText.slice(0, 50)} like a restaurant menu. The menu defines what is available, but how each dish is prepared is an internal detail. ${ideal.slice(0, 150)}`
          : `Think of it like a TV remote control. You press a button and something happens, but you do not need to know how the TV works internally. ${hint || 'That is the core idea.'}`
      }`;
      break;
    case 'practical':
      speech = `Let me give you a practical, everyday example. ${
        ideal
          ? `Imagine you are using a mobile app. ${ideal.slice(0, 180)} This is how ${qText.slice(0, 60)} is applied in real applications every day.`
          : `In your daily life, you use this concept without knowing it. ${hint || 'It is about simplifying complexity.'}`
      }`;
      break;
    default:
      speech = _liMentorExplanation(q, evalResp, /*isSecond=*/true);
  }

  speech += ` Is the concept clear now?`;

  _liSetAIStatus('speaking', 'Mentor Mode — second explanation…');
  await _liSpeak(speech);

  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = false;

  // Show YES/NO buttons again — no auto-trigger
  _liSetMentorButtons(true, true, true);
  _liSetAIStatus('listening', '👇 Click YES if clear, or NO for a final summary');
}

/**
 * After two explanations and user still says NO (clicks NO at step 3).
 * Give a short final summary, add to weak topics, continue.
 */
async function _liMentorFinalSummary() {
  if (!LiveInterview.active) return;
  LiveInterview.isEvaluating = true;
  _liClearSilenceTimer();
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);

  const q        = LiveInterview.mentorQ;
  const evalResp = LiveInterview.mentorEvalResp || {};
  const ideal    = evalResp?.idealAnswer
    ? String(evalResp.idealAnswer).replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
    : '';

  if (q && !LiveInterview.mentorWeakTopics.includes(q.text)) {
    LiveInterview.mentorWeakTopics.push(q.text);
  }

  const summary = ideal
    ? `No problem at all. Here is a quick summary. ${ideal.slice(0, 180)} I have added this topic to your Weak Topics Dashboard so you can revise it after the interview.`
    : `No problem. I have added this topic to your Weak Topics Dashboard. Keep going — you are doing great.`;

  _liSetAIStatus('speaking', 'Mentor Mode — final summary…');
  await _liSpeak(summary);

  _liMentorExitToInterview();
}

/**
 * Exit mentor mode and continue the interview.
 * Advances to the next question.
 */
async function _liMentorExitToInterview() {
  LiveInterview.mentorMode     = false;
  LiveInterview.mentorStep     = 0;
  LiveInterview.mentorQ        = null;
  LiveInterview.mentorEvalResp = null;
  LiveInterview.isEvaluating   = false;
  _liSetMentorButtons(false, false, false);
  _liSetStyleButtons(false);
  _liClearSilenceTimer();
  liStopRecording();

  if (LiveInterview.currentQ < LiveInterview.questions.length) {
    await _liPresentQuestion(LiveInterview.currentQ);
  } else {
    await _liFinishInterview();
  }
}

/* ==========================================================
   SKIP / IDK HANDLER
========================================================== */

async function _liHandleSkipOrIDK(q, answer) {
  LiveInterview.isEvaluating = true;
  LiveInterview.consecutiveSkips++;

  // Fetch the ideal answer from API so the mentor can explain it
  let evalResp = { score: 0, idealAnswer: '', missingPoints: '', learningTips: '' };
  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const r = await fetch(base + '/api/evaluate-answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        question:     q.text,
        questionType: q.type,
        answer:       '[No answer provided]',
        jobRole:      LiveInterview.profile?.jobRole || '',
        targetCompany: LiveInterview.profile?.targetCompany || '',
      }),
    });
    if (r.ok) evalResp = await r.json();
  } catch { /* keep empty evalResp — mentor will still give a generic explanation */ }

  // Record as 0-score skipped answer
  LiveInterview.answers.push({
    question:   q.text,
    answer:     answer,
    evalScore:  0,
    voiceScore: null,
    evaluation: { ...evalResp, score: 0 },
    skipped:    true,
  });

  _liShowEvalToast(0);

  // Opening acknowledgement — natural, professional
  let openLine;
  if (LiveInterview.consecutiveSkips >= 3) {
    openLine = `It seems you are finding several questions challenging. That is completely okay. Let me explain each concept so you can learn from this session.`;
  } else {
    openLine = `That is alright. Not knowing every answer is completely normal. Let me teach you this concept right now.`;
  }

  // Advance BEFORE entering mentor (mentor exit uses currentQ to present next Q)
  LiveInterview.currentQ++;
  LiveInterview.isEvaluating = false;

  // Enter full mentor mode with the opening line
  await _liEnterMentorMode(q, evalResp, openLine);
}

/* ==========================================================
   IRRELEVANT ANSWER HANDLER
========================================================== */

async function _liHandleIrrelevantAnswer(q, answer) {
  LiveInterview.isEvaluating = true;

  LiveInterview.answers.push({
    question:   q.text,
    answer:     answer,
    evalScore:  0,
    voiceScore: null,
    evaluation: { score: 0, idealAnswer: '', missingPoints: 'The response was not related to the question asked.', learningTips: '' },
    skipped:    false,
    irrelevant: true,
  });

  _liShowEvalToast(0);

  // Advance before mentor mode
  LiveInterview.currentQ++;
  LiveInterview.isEvaluating = false;

  // Enter mentor mode — the AI will explain the correct concept
  const openAck = `That response does not appear to answer the question. Let me walk you through what the correct answer looks like.`;
  await _liEnterMentorMode(q, { score: 0, idealAnswer: '', missingPoints: 'The response was off-topic.', learningTips: '' }, openAck);
}

/* ==========================================================
   EXPLAIN AGAIN HANDLER
   Legacy handler — now superseded by Mentor Mode.
   If triggered via voice while NOT in mentor mode, delegate
   to _liMentorHandleNo to offer the style selection menu.
========================================================== */

async function _liHandleExplainAgain() {
  if (!LiveInterview.active) return;
  if (LiveInterview.isEvaluating) return;
  if (LiveInterview.isSpeaking) return;
  // If mentor mode is active, delegate to the no-handler (offer style menu)
  if (LiveInterview.mentorMode) {
    _liMentorHandleNo();
    return;
  }
  // Not in mentor mode — nothing to explain again; open mic for current question
  _liSetAIStatus('listening', '🎤 Listening…');
  liStartRecording();
  _liStartSilenceTimer();
}


/* ==========================================================
   FEATURE 2: ADAPTIVE DEPTH
   Injects a harder follow-up question when the candidate
   answers very well (score ≥ 9) on a Technical question,
   OR injects a fundamental question when they score ≤ 3.
   Only fires if there are more questions remaining AND
   the follow-up injection quota hasn't been exceeded.
========================================================== */

/** Max number of adaptive follow-up questions per session. */
const _LI_MAX_ADAPTIVE_INJECTIONS = 2;

/**
 * After a strong or very weak answer, optionally inject an
 * adaptive follow-up question into the question queue.
 * Non-blocking — only injects if conditions are met.
 */
async function _liMaybeInjectAdaptiveQuestion(answeredQ, score) {
  const p = LiveInterview.profile || {};

  // Only inject for Technical questions (not HR/Behavioral)
  if ((answeredQ.type || '').toLowerCase() !== 'technical') return;

  // Track injection count to avoid over-injecting
  if (!LiveInterview._adaptiveInjections) LiveInterview._adaptiveInjections = 0;
  if (LiveInterview._adaptiveInjections >= _LI_MAX_ADAPTIVE_INJECTIONS) return;

  // Only inject deeper question on very strong answers (≥9)
  if (score < 9) return;

  // Only if there are at least 2 more questions left (don't disrupt last question)
  const remaining = LiveInterview.questions.length - LiveInterview.currentQ;
  if (remaining < 2) return;

  // Build a deeper follow-up question locally (no Llama call for speed)
  const topic = answeredQ.text.slice(0, 80);
  const followUp = {
    text: `Excellent answer. Let me go deeper — can you walk me through a real-world scenario where you've applied this concept? What trade-offs or edge cases did you encounter with ${topic.slice(0, 50).split(' ').slice(0, 5).join(' ')}?`,
    type: 'Technical',
    hint: 'Describe a real scenario with concrete trade-offs and lessons learned.',
    _adaptive: true,
  };

  // Insert the follow-up immediately after the current position
  LiveInterview.questions.splice(LiveInterview.currentQ, 0, followUp);
  LiveInterview._adaptiveInjections++;

  log.debug?.('[ADAPTIVE] Injected deeper follow-up after score', score, 'for:', answeredQ.text.slice(0, 40));
}


/* ==========================================================
   FEATURE 1: RECOVERY COACH
   Triggered when candidate gets low scores, repeatedly fails
   same concept, or shows confidence signals.
   Data-driven — uses actual performance data, NOT generic motivation.
========================================================== */

function _liUpdateRecoveryCoach(score, q, evalResp) {
  const rc = LiveInterview.recoveryCoach;

  // Track low-score streak
  if (score < 5) {
    rc.lowScoreCount++;
    rc.confidenceDrop++;
  } else {
    rc.lowScoreCount = Math.max(0, rc.lowScoreCount - 1);
    if (score >= 8) rc.confidenceDrop = Math.max(0, rc.confidenceDrop - 1);
  }

  // Track topic-specific failures
  const qType = q?.type || 'General';
  if (score < 5) {
    rc.weakConceptStreak[qType] = (rc.weakConceptStreak[qType] || 0) + 1;
  } else {
    rc.weakConceptStreak[qType] = 0;
  }

  // Trigger Recovery Coach conditions:
  // - 3+ consecutive low scores, OR
  // - Same concept failed 2+ times, OR
  // - 4+ confidence drops overall
  const topicStreak = Math.max(...Object.values(rc.weakConceptStreak), 0);
  const shouldTrigger = !rc.active && (
    rc.lowScoreCount >= 3 ||
    topicStreak >= 2 ||
    rc.confidenceDrop >= 4
  );

  if (shouldTrigger) {
    rc.active = true;
    rc.triggered = true;
    // Fire async so it doesn't block the feedback flow
    setTimeout(() => _liActivateRecoveryCoach(q, evalResp), 100);
  }
}

async function _liActivateRecoveryCoach(lastQ, lastEvalResp) {
  const rc = LiveInterview.recoveryCoach;
  const p  = LiveInterview.profile || {};

  // Build data-driven diagnosis from actual performance
  const answers       = LiveInterview.answers || [];
  const avgScore      = answers.length > 0
    ? (answers.reduce((s, a) => s + (a.evalScore || 0), 0) / answers.length).toFixed(1)
    : 0;
  const skipped       = answers.filter(a => a.skipped).length;
  const lowScoreQs    = answers.filter(a => (a.evalScore || 0) < 5);
  const weakTypes     = Object.entries(rc.weakConceptStreak)
    .filter(([_, v]) => v >= 2)
    .map(([k]) => k);
  const mentorTopics  = LiveInterview.mentorWeakTopics || [];
  const questionsLeft = (LiveInterview.questions || []).length - LiveInterview.currentQ;

  // Only trigger if there are questions remaining
  if (!LiveInterview.active || questionsLeft <= 0) {
    rc.active = false;
    return;
  }

  // Show recovery coach UI panel
  _liShowRecoveryCoachPanel(avgScore, skipped, weakTypes, mentorTopics, questionsLeft);

  // Build personalised recovery speech
  const issue = rc.lowScoreCount >= 3
    ? `You have answered ${rc.lowScoreCount} consecutive questions with low scores`
    : weakTypes.length > 0
      ? `You have been struggling with ${weakTypes.join(' and ')} questions`
      : `Your confidence appears to be dropping`;

  const specific = lowScoreQs.length > 0
    ? `Particularly with "${lowScoreQs[lowScoreQs.length - 1]?.question?.slice(0, 80) || 'recent questions'}", which scored ${lowScoreQs[lowScoreQs.length - 1]?.evalScore || 0} out of 10`
    : '';

  const recovery = questionsLeft <= 2
    ? `You are almost at the finish line — only ${questionsLeft} question${questionsLeft > 1 ? 's' : ''} left. Give it everything you have.`
    : `Let us reset and approach the remaining ${questionsLeft} questions differently. Focus on structure: define the concept, give one example, mention trade-offs.`;

  const mentorNote = mentorTopics.length > 0
    ? ` Remember — ${mentorTopics[0]} was flagged as a weak area. Make sure to mention what you know about it confidently rather than staying silent.`
    : '';

  const speech = [
    `I want to pause and give you some coaching. ${issue}.`,
    specific ? `${specific}.` : '',
    `Your current average score is ${avgScore} out of 10. ${skipped > 0 ? `You have also skipped ${skipped} question${skipped > 1 ? 's' : ''}.` : ''}`,
    `${recovery}${mentorNote}`,
    `Remember — in a real interview, a structured answer is better than a long rambling one. Take a breath. You can do this. Let us continue.`,
  ].filter(Boolean).join(' ');

  _liSetAIStatus('speaking', '🔵 Recovery Coach — personalised guidance…');
  await _liSpeak(speech);

  rc.active = false;
  // Auto-hide recovery panel after speech
  setTimeout(() => _liHideRecoveryCoachPanel(), 8000);
}

function _liShowRecoveryCoachPanel(avgScore, skipped, weakTypes, mentorTopics, questionsLeft) {
  let panel = document.getElementById('liRecoveryCoachPanel');
  if (!panel) return;
  panel.style.display = 'block';
  panel.innerHTML = `
    <div class="li-recovery-header">
      <i class="fas fa-heart-pulse" style="color:#ef4444;"></i>
      <strong>Recovery Coach — Personalised Intervention</strong>
      <button onclick="_liHideRecoveryCoachPanel()" style="margin-left:auto;background:none;border:none;cursor:pointer;color:var(--text-muted);font-size:1rem;">✕</button>
    </div>
    <div class="li-recovery-body">
      <div class="li-recovery-stat"><span>Avg Score</span><strong style="color:${parseFloat(avgScore) >= 6 ? '#10b981' : '#ef4444'}">${avgScore}/10</strong></div>
      <div class="li-recovery-stat"><span>Skipped</span><strong style="color:${skipped > 1 ? '#ef4444' : '#f59e0b'}">${skipped}</strong></div>
      <div class="li-recovery-stat"><span>Left</span><strong style="color:#3b82f6">${questionsLeft}</strong></div>
      ${weakTypes.length > 0 ? `<div class="li-recovery-tip"><i class="fas fa-exclamation-triangle" style="color:#f59e0b;"></i> Struggling with: <strong>${weakTypes.join(', ')}</strong></div>` : ''}
      ${mentorTopics.length > 0 ? `<div class="li-recovery-tip"><i class="fas fa-bookmark" style="color:#8b5cf6;"></i> Weak topics: <strong>${mentorTopics.slice(0,2).join(', ')}</strong></div>` : ''}
      <div class="li-recovery-tip" style="color:#3b82f6;"><i class="fas fa-lightbulb"></i> <strong>Tip:</strong> Define → Explain → Example → Trade-offs</div>
    </div>`;
}

function _liHideRecoveryCoachPanel() {
  const panel = document.getElementById('liRecoveryCoachPanel');
  if (panel) panel.style.display = 'none';
}


/* ==========================================================
   FINISH INTERVIEW
========================================================== */

async function _liFinishInterview() {
  // Guard: prevent double-finish (e.g. called from both mentor exit and question loop)
  if (LiveInterview._finishing) return;
  LiveInterview._finishing = true;

  LiveInterview.active = false;
  _liClearSilenceTimer();
  _liClearEosTimer();
  _liStopClock();
  _liStopCameraMonitor();
  liStopRecording();
  // Cancel any in-flight TTS and reset state before the closing message
  if (LiveInterview.synthesis) LiveInterview.synthesis.cancel();
  LiveInterview.isSpeaking = false;

  // ── FIX: Stop ALL media (camera + audio) immediately ─────────────────────
  _liReleaseAllMedia();

  _liSetAIStatus('thinking', 'Generating your report…');
  _liShowThinking(true, 'Generating final report…');

  // Build camera analysis (before any awaits)
  const fm = LiveInterview.faceMetrics;
  const eyeContactPct = fm.framesChecked > 0
    ? Math.round((fm.facePresentFrames / fm.framesChecked) * 100)
    : 70;

  // Build avg voice scores
  let avgVoice = _liAverageVoiceScores();

  // Compute overall from REAL answer data
  const answers = LiveInterview.answers || [];
  const validScores = answers.map(a => typeof a.evalScore === 'number' ? a.evalScore : 0);
  const avgEval = validScores.length > 0
    ? Math.round(validScores.reduce((s, v) => s + v, 0) / validScores.length)
    : 7;

  // Build the answers payload with correct questionType from the questions array
  const qMap = {};
  (LiveInterview.questions || []).forEach(q => { if (q.text) qMap[q.text] = q.type || 'Technical'; });

  const answersPayload = answers.map(a => ({
    question:     a.question     || '',
    answer:       a.answer       || '',
    score:        typeof a.evalScore === 'number' ? a.evalScore : 0,
    questionType: a.questionType || qMap[a.question] || 'Technical',
  }));

  // ── FIX 1: Fetch report immediately — skip closing TTS to avoid watchdog delay ──
  // The TTS safety watchdog adds up to 18s of forced wait after speech ends.
  // Skipping TTS here is the correct fix — the UI already shows the loading spinner.
  const base = window.SAARTHI_CONFIG?.API_BASE || '';
  const reportController = new AbortController();
  const reportTimeoutId  = setTimeout(() => reportController.abort(), 45000);

  let reportData = null;
  try {
    const reportResp = await fetch(base + '/api/generate-report', {
      method:      'POST',
      headers:     { 'Content-Type': 'application/json' },
      credentials: 'include',
      signal:      reportController.signal,
      body: JSON.stringify({
        profile:          LiveInterview.profile || {},
        averageScore:     avgEval,
        mentorWeakTopics: LiveInterview.mentorWeakTopics || [],
        answers:          answersPayload,
      }),
    });
    clearTimeout(reportTimeoutId);

    if (!reportResp.ok) {
      throw new Error(`Report API returned HTTP ${reportResp.status}`);
    }

    reportData = await reportResp.json();

    if (!reportData || typeof reportData !== 'object') {
      throw new Error('Invalid report response');
    }
    if (!reportData.success) {
      throw new Error(reportData.error || 'Report generation failed');
    }

  } catch (fetchErr) {
    clearTimeout(reportTimeoutId);
    console.error('[Report] API fetch failed, using deterministic fallback:', fetchErr.message);
    // Generate a REAL deterministic fallback from actual interview data
    reportData = _liBuildDeterministicReport(avgEval, answersPayload, LiveInterview.profile);
  }

  LiveInterview.reportData = reportData;
  LiveInterview._finishing  = false;
  _liShowThinking(false);
  _liRenderReport(avgEval, eyeContactPct, avgVoice);
  document.getElementById('liArena').classList.remove('active');
  _liShowSection('li-report');
  document.getElementById('liReportWrap').classList.add('active');

  // Feature 4: Trigger Interviewer Review async after report is shown
  setTimeout(() => _liLoadInterviewerReview(avgEval), 1500);
  // Auto-save to history after report renders
  setTimeout(() => _liAutoSaveHistory(avgEval, eyeContactPct, avgVoice), 2000);
}

/**
 * Build a deterministic fallback report from REAL interview data.
 * Used when the Llama API call fails or times out.
 * NEVER uses random/demo scores — always uses the real evalScore values.
 */
function _liBuildDeterministicReport(avgEval, answers, profile) {
  const jobRole = (profile || {}).jobRole || 'Developer';
  const company = (profile || {}).targetCompany || 'the company';

  // Separate by question type
  const techAnswers  = answers.filter(a => (a.questionType || '').toLowerCase() === 'technical');
  const hrAnswers    = answers.filter(a => (a.questionType || '').toLowerCase() === 'hr');
  const behavAnswers = answers.filter(a => (a.questionType || '').toLowerCase() === 'behavioral');

  const _avg = arr => arr.length > 0
    ? Math.round(arr.reduce((s, a) => s + (a.score || 0), 0) / arr.length)
    : avgEval;

  const techDim = Math.max(1, Math.min(10, _avg(techAnswers.length > 0 ? techAnswers : answers)));
  const commDim = Math.max(1, Math.min(10, _avg(hrAnswers.length > 0 ? hrAnswers : answers)));
  const confDim = Math.max(1, Math.min(10, Math.round(avgEval * 0.9)));
  const probDim = Math.max(1, Math.min(10, techDim));

  // Generate strengths/weaknesses from real performance
  const strengths  = [];
  const weaknesses = [];

  if (techDim >= 7)  strengths.push(`Strong technical knowledge for ${jobRole}`);
  if (techDim >= 8)  strengths.push('Clear technical explanations with structured depth');
  if (commDim >= 7)  strengths.push('Good communication and professional demeanour');
  if (avgEval >= 7)  strengths.push('Consistent performance across question types');
  if (strengths.length === 0) strengths.push('Demonstrated willingness to engage with all questions');

  if (techDim < 6)   weaknesses.push(`Technical depth for ${jobRole} needs further development`);
  if (techDim < 7)   weaknesses.push('Code examples were missing in several answers');
  if (commDim < 6)   weaknesses.push('Communication clarity and structure needs improvement');
  if (avgEval < 7)   weaknesses.push('Behavioral answers lacked specific metrics or examples');
  if (weaknesses.length === 0) weaknesses.push('Minor gaps in edge-case handling and optimization discussion');

  // Count skipped/low-score questions
  const skipped  = answers.filter(a => a.score === 0).length;
  if (skipped > 0) weaknesses.push(`${skipped} question(s) were skipped or unanswered`);

  return {
    success:    true,
    overallScore: Math.max(1, Math.min(10, avgEval)),
    dimensions: {
      technical:      techDim,
      communication:  commDim,
      confidence:     confDim,
      problemSolving: probDim,
    },
    strengths:  strengths.slice(0, 4),
    weaknesses: weaknesses.slice(0, 4),
    recommendedSkills: [
      `Advanced ${jobRole} concepts and best practices`,
      'Data structures and algorithm optimisation',
      'System design and scalability patterns',
      'Behavioural interview frameworks (STAR method)',
    ],
    roadmap: [
      `Week 1–2: Review core ${jobRole} fundamentals and fill identified gaps`,
      `Week 3–4: Practice system design for ${company}-scale applications`,
      'Week 5–6: Mock interviews focusing on weak question types',
      'Week 7–8: Polish communication — practice timed, structured answers aloud',
    ],
    resources: [
      { name: 'IBM Developer',         icon: 'fa-cloud',    url: 'https://developer.ibm.com' },
      { name: 'LeetCode',              icon: 'fa-code',     url: 'https://leetcode.com' },
      { name: 'System Design Primer',  icon: 'fa-book',     url: 'https://github.com/donnemartin/system-design-primer' },
      { name: 'Pramp Mock Interviews', icon: 'fa-users',    url: 'https://www.pramp.com' },
    ],
    _fallback: true,   // flag so we know this came from the fallback path
  };
}

/**
 * Auto-save interview to history after the report renders.
 * Only saves if the user is authenticated.
 */
async function _liAutoSaveHistory(avgEval, eyeContactPct, avgVoice) {
  try {
    if (typeof Auth === 'undefined' || !Auth?.user) return;
    const rd      = LiveInterview.reportData || {};
    // overall is 0-100 percent; convert to canonical 0-10 scale for storage
    const overallPct   = Math.round((avgEval * 10 + eyeContactPct + (avgVoice.overallVoiceScore || 70)) / 3);
    const overallScore10 = Math.max(0, Math.min(10, Math.round(overallPct / 10)));
    const base    = window.SAARTHI_CONFIG?.API_BASE || '';
    await fetch(base + '/api/interviews/save', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        interviewType:    'Live Interview',
        jobRole:          LiveInterview.profile?.jobRole       || '',
        targetCompany:    LiveInterview.profile?.targetCompany || '',
        experience:       LiveInterview.profile?.experience    || '',
        difficulty:       LiveInterview.profile?.difficulty    || '',
        overallScore:     overallScore10,
        questionsAnswered: LiveInterview.answers.length,
        totalQuestions:   LiveInterview.questions.length,
        sessionDuration:  LiveInterview.sessionSeconds,
        eyeContactScore:  eyeContactPct,
        voiceScore:       avgVoice.overallVoiceScore || 70,
        reportData:       rd,
        date:             new Date().toISOString(),
      }),
    });
  } catch (err) {
    console.warn('[AutoSave] History save failed (non-critical):', err.message);
  }
}

/* ==========================================================
   REPORT RENDERING
========================================================== */

function _liRenderReport(avgEval, eyeContactPct, avgVoice) {
  const rd = LiveInterview.reportData || {};
  const fm = LiveInterview.faceMetrics;

  // Overall readiness
  const overall   = Math.round((avgEval * 10 + eyeContactPct + (avgVoice.overallVoiceScore || 70)) / 3);
  const techScore = (rd.dimensions?.technical || avgEval) * 10;
  const commScore = avgVoice.communication || 70;
  const confScore = Math.round((avgVoice.confidence || 70) * 0.6 + eyeContactPct * 0.4);
  const eyeScore  = eyeContactPct;
  const voiceQuality = Math.round(
    ((avgVoice.fluency || 70) + (avgVoice.grammar || 70) + (avgVoice.clarity || 70)) / 3
  );
  const bodyScore = Math.min(100, Math.round(eyeContactPct * 0.7 + (100 - LiveInterview.sessionFillers * 5) * 0.3));

  // Set score rings
  _liSetScoreRing('liScoreOverall',      overall,      _liScoreColor(overall));
  _liSetScoreRing('liScoreTechnical',    techScore,    '#3b82f6');
  _liSetScoreRing('liScoreCommunication',commScore,    '#8b5cf6');
  _liSetScoreRing('liScoreConfidence',   confScore,    '#10b981');
  _liSetScoreRing('liScoreEyeContact',   eyeScore,     '#f59e0b');
  _liSetScoreRing('liScoreVoiceQuality', voiceQuality, '#06b6d4');
  _liSetScoreRing('liScoreBodyLanguage', bodyScore,    '#ec4899');

  // Readiness banner
  const bannerEl = document.getElementById('liReadinessBanner');
  const readiness = _liReadinessLabel(overall);
  if (bannerEl) {
    bannerEl.className = `li-readiness-banner ${readiness.cls}`;
    bannerEl.innerHTML = `
      <div class="li-readiness-icon">${readiness.emoji}</div>
      <div class="li-readiness-info">
        <div class="li-readiness-label" style="color:${readiness.color}">${readiness.label}</div>
        <div class="li-readiness-desc">${readiness.desc}</div>
      </div>
      <div class="li-readiness-score" style="color:${readiness.color}">${overall}%</div>`;
  }

  // Camera stats
  const camFrames = fm.framesChecked || 1;
  document.getElementById('liStatEyeContact')?.setAttribute('data-val', eyeContactPct + '%');
  document.getElementById('liStatFaceVisible')?.setAttribute('data-val',
    Math.round((fm.facePresentFrames / camFrames) * 100) + '%');
  document.getElementById('liStatLookingAway')?.setAttribute('data-val',
    Math.round((fm.lookingAwayFrames / camFrames) * 100) + '%');

  const camStats = document.getElementById('liCamStatsList');
  if (camStats) {
    camStats.innerHTML = `
      <div class="li-cam-stat"><span class="li-cam-stat-label">Eye Contact</span><span class="li-cam-stat-value" style="color:${_liScoreColor(eyeScore)}">${eyeScore}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Face Visible</span><span class="li-cam-stat-value" style="color:${_liScoreColor(Math.round(fm.facePresentFrames/camFrames*100))}">${Math.round(fm.facePresentFrames/camFrames*100)}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Looking Away</span><span class="li-cam-stat-value" style="color:${fm.lookingAwayFrames/camFrames > .3 ? '#ef4444' : '#10b981'}">${Math.round(fm.lookingAwayFrames/camFrames*100)}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Body Language</span><span class="li-cam-stat-value" style="color:${_liScoreColor(bodyScore)}">${bodyScore}%</span></div>`;
  }

  // Voice stats
  const voiceStats = document.getElementById('liVoiceStatsList');
  if (voiceStats) {
    voiceStats.innerHTML = `
      <div class="li-cam-stat"><span class="li-cam-stat-label">Confidence</span><span class="li-cam-stat-value" style="color:${_liScoreColor(avgVoice.confidence||0)}">${avgVoice.confidence||0}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Fluency</span><span class="li-cam-stat-value" style="color:${_liScoreColor(avgVoice.fluency||0)}">${avgVoice.fluency||0}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Grammar</span><span class="li-cam-stat-value" style="color:${_liScoreColor(avgVoice.grammar||0)}">${avgVoice.grammar||0}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Professional Tone</span><span class="li-cam-stat-value" style="color:${_liScoreColor(avgVoice.professionalTone||0)}">${avgVoice.professionalTone||0}%</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Filler Words</span><span class="li-cam-stat-value">${LiveInterview.sessionFillers} detected</span></div>
      <div class="li-cam-stat"><span class="li-cam-stat-label">Total Words</span><span class="li-cam-stat-value">${LiveInterview.sessionWords}</span></div>`;
  }

  // Strengths & weaknesses from report
  const strList = document.getElementById('liStrengthsList');
  const wkList  = document.getElementById('liWeaknessesList');
  if (strList) strList.innerHTML = (rd.strengths || ['Good overall performance']).map(s => `<li>${s}</li>`).join('');
  if (wkList)  wkList.innerHTML  = (rd.weaknesses || ['Continue practising']).map(w => `<li>${w}</li>`).join('');

  // Session info
  const mins = Math.floor(LiveInterview.sessionSeconds / 60);
  const secs = LiveInterview.sessionSeconds % 60;
  const sessionEl = document.getElementById('liSessionDuration');
  if (sessionEl) sessionEl.textContent = `${mins}m ${secs}s`;
  const qAnswered = document.getElementById('liQuestionsAnswered');
  if (qAnswered) qAnswered.textContent = LiveInterview.answers.length + ' / ' + LiveInterview.questions.length;
  const fillersEl = document.getElementById('liSessionFillers');
  if (fillersEl) fillersEl.textContent = LiveInterview.sessionFillers;
  const wordsEl = document.getElementById('liSessionWords');
  if (wordsEl) wordsEl.textContent = LiveInterview.sessionWords;

  // Trigger ring animations
  setTimeout(() => {
    document.querySelectorAll('.li-score-ring-fill').forEach(el => {
      const target = el.dataset.target;
      if (target) el.style.strokeDashoffset = target;
    });
  }, 200);
}

function _liSetScoreRing(id, score, color) {
  const container = document.getElementById(id);
  if (!container) return;
  const fill    = container.querySelector('.li-score-ring-fill');
  const numEl   = container.querySelector('.li-score-num');
  const circ    = 188; // 2 * π * 30 (r=30)
  const offset  = circ - (Math.min(100, Math.max(0, score)) / 100) * circ;
  if (fill) {
    fill.style.stroke = color;
    fill.dataset.target = offset;
    fill.style.strokeDashoffset = circ; // start from 0
  }
  if (numEl) {
    numEl.textContent = score + '%';
    numEl.style.color = color;
  }
}

function _liReadinessLabel(score) {
  if (score >= 85) return { label: 'Excellent Candidate', cls: 'excellent', emoji: '🌟', color: '#10b981', desc: 'You are highly prepared and ready to ace real interviews.' };
  if (score >= 70) return { label: 'Interview Ready', cls: 'good',      emoji: '✅', color: '#3b82f6', desc: 'Strong performance overall. Polish a few areas for perfection.' };
  if (score >= 55) return { label: 'Almost Ready',   cls: 'average',   emoji: '📈', color: '#f59e0b', desc: 'Good foundations. Focus on the weak areas highlighted below.' };
  return                  { label: 'Needs Practice', cls: 'needswork', emoji: '📚', color: '#ef4444', desc: 'Keep practising. Follow the roadmap to improve quickly.' };
}

function _liScoreColor(s) {
  return s >= 75 ? '#10b981' : s >= 55 ? '#f59e0b' : '#ef4444';
}

/* ==========================================================
   DOWNLOAD LIVE REPORT
========================================================== */

async function liDownloadReport() {
  const rd  = LiveInterview.reportData || {};
  const p   = LiveInterview.profile    || {};
  const fm  = LiveInterview.faceMetrics;
  const avg = LiveInterview.answers.length > 0
    ? Math.round(LiveInterview.answers.reduce((s, a) => s + (a.evalScore || 0), 0) / LiveInterview.answers.length)
    : 0;
  const eyePct = fm.framesChecked > 0 ? Math.round(fm.facePresentFrames / fm.framesChecked * 100) : 70;
  const av     = _liAverageVoiceScores();
  const overall = Math.round((avg * 10 + eyePct + (av.overallVoiceScore || 70)) / 3);
  const mins   = Math.floor(LiveInterview.sessionSeconds / 60);
  const secs   = LiveInterview.sessionSeconds % 60;
  const date   = new Date().toLocaleString();
  const name   = (typeof Auth !== 'undefined' && Auth?.user?.full_name) || 'Candidate';

  const techPct  = (rd.dimensions?.technical  || avg) * 10;
  const commPct  = av.communication || 70;
  const confPct  = av.confidence || 70;
  const voiceQ   = Math.round(((av.fluency||70)+(av.grammar||70)+(av.clarity||70))/3);
  const skipped  = LiveInterview.answers.filter(a => a.skipped).length;

  const readyLabel = overall >= 75 ? 'Excellent Candidate 🌟' : overall >= 60 ? 'Interview Ready ✅' : overall >= 45 ? 'Almost Ready 📈' : 'Needs Practice 📚';
  const readyColor = overall >= 75 ? '#10b981' : overall >= 60 ? '#3b82f6' : overall >= 45 ? '#f59e0b' : '#ef4444';

  const scoreRow = (label, value, color) =>
    `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f3f4f6;">
      <span style="color:#6b7280;font-size:.85rem;">${label}</span>
      <span style="font-weight:700;color:${color};">${value}</span>
    </div>`;

  const qaRows = LiveInterview.answers.map((a, i) => {
    const s = a.evalScore ?? 0;
    const sc = s >= 8 ? '#10b981' : s >= 5 ? '#f59e0b' : '#ef4444';
    const tag = a.skipped ? '<span style="color:#9ca3af;font-size:.75rem;">Skipped</span>' :
                a.irrelevant ? '<span style="color:#ef4444;font-size:.75rem;">Invalid</span>' :
                `<span style="color:${sc};font-weight:700;">${s}/10</span>`;
    return `<tr>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;font-weight:600;color:#374151;">Q${i+1}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;color:#374151;">${a.question || ''}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;color:#6b7280;font-style:italic;">${(a.answer || '').slice(0,150)}${(a.answer||'').length > 150 ? '…' : ''}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;text-align:center;">${tag}</td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<title>Saarthi AI — Live Interview Report</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',sans-serif;background:#f9fafb;color:#1f2937;line-height:1.6}
  .wrap{max-width:900px;margin:0 auto;padding:32px 24px}
  .header{background:linear-gradient(135deg,#b91c1c,#7c3aed);color:#fff;border-radius:16px;padding:32px 36px;margin-bottom:24px}
  .header h1{font-size:1.6rem;font-weight:800}
  .header p{opacity:.8;font-size:.85rem;margin-top:4px}
  .meta-grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px 24px;margin-top:16px;font-size:.82rem}
  .meta-item strong{opacity:.7}
  .scores-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:20px}
  .score-card{background:#fff;border-radius:12px;padding:18px 14px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.06)}
  .score-num{font-size:1.8rem;font-weight:900}
  .score-lbl{font-size:.75rem;color:#6b7280;margin-top:2px;text-transform:uppercase;letter-spacing:.04em}
  .readiness{text-align:center;background:#fff;border-radius:12px;padding:20px;box-shadow:0 2px 8px rgba(0,0,0,.06);margin-bottom:20px}
  .readiness-badge{display:inline-block;background:${readyColor}22;color:${readyColor};border:1px solid ${readyColor}44;border-radius:999px;padding:8px 22px;font-weight:700;font-size:1rem;margin-top:8px}
  .section{background:#fff;border-radius:12px;padding:22px;box-shadow:0 2px 8px rgba(0,0,0,.06);margin-bottom:20px}
  .section h2{font-size:.95rem;font-weight:700;color:#374151;border-bottom:2px solid #e5e7eb;padding-bottom:10px;margin-bottom:14px}
  table{width:100%;border-collapse:collapse}
  th{background:#f3f4f6;padding:10px 14px;text-align:left;font-size:.78rem;text-transform:uppercase;color:#6b7280;letter-spacing:.04em}
  ul{padding-left:20px}.ul-s li{color:#10b981;margin:4px 0}.ul-w li{color:#ef4444;margin:4px 0}
  .footer{text-align:center;font-size:.75rem;color:#9ca3af;margin-top:28px;padding-top:16px;border-top:1px solid #e5e7eb}
  @media print{body{background:#fff}.wrap{padding:0}}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <h1>🎥 Saarthi AI — Live Interview Report</h1>
    <p>Generated ${date} · Powered by Saarthi AI</p>
    <div class="meta-grid">
      <div class="meta-item"><strong>Candidate:</strong> ${name}</div>
      <div class="meta-item"><strong>Role:</strong> ${p.jobRole || 'N/A'}</div>
      <div class="meta-item"><strong>Company:</strong> ${p.targetCompany || 'N/A'}</div>
      <div class="meta-item"><strong>Type:</strong> ${p.interviewType || 'N/A'}</div>
      <div class="meta-item"><strong>Difficulty:</strong> ${p.difficulty || 'N/A'}</div>
      <div class="meta-item"><strong>Duration:</strong> ${mins}m ${secs}s</div>
    </div>
  </div>

  <div class="readiness">
    <div style="font-size:2rem;font-weight:900;color:${readyColor};">${overall}%</div>
    <div style="font-size:.85rem;color:#6b7280;margin-top:4px;">Career Readiness Score</div>
    <div class="readiness-badge">${readyLabel}</div>
  </div>

  <div class="scores-grid">
    <div class="score-card"><div class="score-num" style="color:#3b82f6;">${techPct}%</div><div class="score-lbl">Technical</div></div>
    <div class="score-card"><div class="score-num" style="color:#8b5cf6;">${commPct}%</div><div class="score-lbl">Communication</div></div>
    <div class="score-card"><div class="score-num" style="color:#10b981;">${confPct}%</div><div class="score-lbl">Confidence</div></div>
    <div class="score-card"><div class="score-num" style="color:#f59e0b;">${eyePct}%</div><div class="score-lbl">Eye Contact</div></div>
    <div class="score-card"><div class="score-num" style="color:#06b6d4;">${voiceQ}%</div><div class="score-lbl">Voice Quality</div></div>
    <div class="score-card"><div class="score-num" style="color:#ec4899;">${LiveInterview.sessionFillers}</div><div class="score-lbl">Filler Words</div></div>
  </div>

  <div class="section">
    <h2>📊 Session Stats</h2>
    ${scoreRow('Questions Answered', `${LiveInterview.answers.length} / ${LiveInterview.questions.length}`, '#374151')}
    ${scoreRow('Questions Skipped', skipped, skipped > 2 ? '#ef4444' : '#f59e0b')}
    ${scoreRow('Total Words Spoken', LiveInterview.sessionWords, '#374151')}
    ${scoreRow('Avg Technical Score', `${avg}/10`, avg >= 7 ? '#10b981' : avg >= 5 ? '#f59e0b' : '#ef4444')}
  </div>

  <div class="section">
    <h2>📝 Question &amp; Answer Breakdown</h2>
    <table>
      <thead><tr><th>#</th><th>Question</th><th>Answer (excerpt)</th><th>Score</th></tr></thead>
      <tbody>${qaRows}</tbody>
    </table>
  </div>

  ${(rd.strengths?.length || rd.weaknesses?.length) ? `
  <div class="section">
    <h2>🔍 Key Findings</h2>
    ${rd.strengths?.length ? `<p style="font-weight:600;color:#10b981;margin-bottom:6px;">✓ Strengths</p><ul class="ul-s">${(rd.strengths||[]).map(s=>`<li>${s}</li>`).join('')}</ul>` : ''}
    ${rd.weaknesses?.length ? `<p style="font-weight:600;color:#ef4444;margin:12px 0 6px;">✗ Areas to Improve</p><ul class="ul-w">${(rd.weaknesses||[]).map(w=>`<li>${w}</li>`).join('')}</ul>` : ''}
  </div>` : ''}

  <p class="footer">© ${new Date().getFullYear()} Saarthi AI · watsonx.ai · Open in browser &amp; Ctrl+P to save as PDF</p>
</div>
</body>
</html>`;

  // Try backend PDF first
  showToast('Generating PDF report…', 'info', 'Download');
  try {
    const base    = window.SAARTHI_CONFIG?.API_BASE || '';
    const payload = {
      profile:    { fullName: name, jobRole: p.jobRole || '', targetCompany: p.targetCompany || '',
                    interviewType: p.interviewType || '', experience: p.experience || '',
                    difficulty: p.difficulty || '' },
      answers:    LiveInterview.answers.map(a => ({
        question:   a.question,
        answer:     a.answer,
        evaluation: { score: a.evalScore || 0, verdict: a.skipped ? 'Skipped' : '' },
      })),
      voiceScores: [],
      reportData: {
        overallScore:   Math.round(overall / 10),
        dimensions:     rd.dimensions || { technical: Math.round(avg), communication: Math.round(commPct/10),
                                           confidence: Math.round(confPct/10), problemSolving: Math.round(avg) },
        strengths:      rd.strengths  || [],
        weaknesses:     rd.weaknesses || [],
        recommendedSkills: rd.recommendedSkills || [],
        roadmap:        rd.roadmap    || [],
      },
      date: date,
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

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob     = await res.blob();
    const url      = URL.createObjectURL(blob);
    const filename = `Saarthi_AI_Live_Interview_Report_${new Date().toISOString().slice(0,10)}.pdf`;
    const a        = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('PDF downloaded successfully!', 'success', 'Report Downloaded');
    return;
  } catch (err) {
    console.warn('Live interview backend PDF failed, falling back to HTML:', err);
  }

  // Fallback: HTML
  const blob = new Blob([html], { type: 'text/html' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href:     url,
    download: `saarthi-live-report-${new Date().toISOString().slice(0,10)}.html`,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('HTML report downloaded! Open it in a browser and Ctrl+P to save as PDF.', 'success', 'Report Downloaded');
}

/* ==========================================================
   CAMERA  (start feed + face monitoring)
========================================================== */

async function _liStartCamera() {
  if (!LiveInterview.cameraGranted) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    LiveInterview.stream = stream;
    const video = document.getElementById('liCameraFeed');
    if (video) {
      video.srcObject = stream;
      await video.play();
    }
    document.getElementById('liCameraOffOverlay')?.style.setProperty('display', 'none');
  } catch {
    document.getElementById('liCameraOffOverlay')?.style.removeProperty('display');
  }
}

/* ==========================================================
   FEATURE 4: AI INTERVIEWER REVIEW — Async loader
========================================================== */

async function _liLoadInterviewerReview(avgEval) {
  const reviewSection = document.getElementById('liInterviewerReviewSection');
  if (!reviewSection) return;

  const loadingEl = document.getElementById('liReviewLoading');
  const contentEl = document.getElementById('liReviewContent');
  if (loadingEl) loadingEl.style.display = 'block';
  if (contentEl) contentEl.style.display = 'none';
  reviewSection.style.display = 'block';

  try {
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const resp = await fetch(base + '/api/generate-interviewer-review', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        profile:      LiveInterview.profile,
        averageScore: avgEval,
        answers:      LiveInterview.answers.map(a => ({
          question: a.question,
          answer:   a.answer,
          score:    a.evalScore || 0,
        })),
        reportData: LiveInterview.reportData || {},
      }),
    });
    const data = await resp.json();
    if (data.success && data.review) {
      _liRenderInterviewerReview(data.review);
    }
  } catch (err) {
    console.warn('Interviewer review failed:', err);
    if (loadingEl) loadingEl.style.display = 'none';
  }
}

function _liRenderInterviewerReview(review) {
  const loadingEl = document.getElementById('liReviewLoading');
  const contentEl = document.getElementById('liReviewContent');
  if (loadingEl) loadingEl.style.display = 'none';
  if (!contentEl) return;

  const verdictColor = {
    'Hire': '#10b981',
    'Maybe / Further Interview': '#f59e0b',
    'Pass': '#ef4444',
  }[review.overallVerdict] || '#6b7280';

  const sectionRow = (icon, label, value) => value ? `
    <div class="li-review-row">
      <div class="li-review-row-label"><i class="${icon}"></i> ${label}</div>
      <div class="li-review-row-value">${value}</div>
    </div>` : '';

  const listRow = (icon, label, items) => Array.isArray(items) && items.filter(Boolean).length ? `
    <div class="li-review-row">
      <div class="li-review-row-label"><i class="${icon}"></i> ${label}</div>
      <div class="li-review-row-value"><ul class="li-review-list">${items.filter(Boolean).map(i => `<li>${i}</li>`).join('')}</ul></div>
    </div>` : '';

  contentEl.innerHTML = `
    <div class="li-review-verdict" style="border-color:${verdictColor};background:${verdictColor}18;">
      <div class="li-review-verdict-label" style="color:${verdictColor}">
        ${review.overallVerdict === 'Hire' ? '✅' : review.overallVerdict === 'Pass' ? '❌' : '⚖️'}
        ${review.overallVerdict || 'Undecided'}
      </div>
      <div class="li-review-verdict-score" style="color:${verdictColor}">${review.interviewerScore || '—'}/10</div>
      <p class="li-review-verdict-exp">${review.verdictExplanation || ''}</p>
    </div>

    <div class="li-review-sections">
      ${sectionRow('fas fa-star-half-alt', 'First Impression', review.firstImpression)}
      ${sectionRow('fas fa-code', 'Technical Depth', review.technicalDepth)}
      ${sectionRow('fas fa-comments', 'Communication Style', review.communicationStyle)}
      ${sectionRow('fas fa-bolt', 'Confidence Level', review.confidenceLevel)}
      ${sectionRow('fas fa-puzzle-piece', 'Problem-Solving', review.problemSolvingApproach)}
      ${sectionRow('fas fa-file-alt', 'Resume Credibility', review.resumeCredibility)}
      ${sectionRow('fas fa-briefcase', 'Role Alignment', review.roleAlignment)}
      ${sectionRow('fas fa-building', 'Company Fit', review.companyFit)}
      ${sectionRow('fas fa-flag', 'Hiring Concerns', review.hiringConcerns)}
      ${sectionRow('fas fa-brain', 'What I\'d Remember', review.memorablePoints)}
      ${listRow('fas fa-exclamation-triangle', 'Red Flags', review.redFlags)}
      ${listRow('fas fa-check-circle', 'Positive Signals', review.positiveSignals)}
    </div>`;

  contentEl.style.display = 'block';
}


function _liStartCameraMonitor() {
  if (!LiveInterview.cameraGranted) return;
  const video  = document.getElementById('liCameraFeed');
  const canvas = document.getElementById('liCamCanvas');
  if (!video || !canvas) return;

  const ctx = canvas.getContext('2d');
  LiveInterview.faceMetrics = { framesChecked: 0, facePresentFrames: 0, lookingAwayFrames: 0, eyeContactScore: 0 };

  let _consecutiveNoFace  = 0;

  LiveInterview.camCheckInterval = setInterval(() => {
    if (!LiveInterview.active) return;
    try {
      canvas.width  = video.videoWidth  || 320;
      canvas.height = video.videoHeight || 240;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const frame      = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const skinResult = _liDetectSkinRegion(frame, canvas.width, canvas.height);

      LiveInterview.faceMetrics.framesChecked++;

      if (skinResult.hasFace) {
        _consecutiveNoFace = 0;
        LiveInterview.faceMetrics.facePresentFrames++;

        if (skinResult.centreRatio >= 0.25) {
          LiveInterview.faceMetrics.eyeContactScore++;
          _liUpdateCamMetric('eyeContact', 'green', 'Eye Contact ✓');
        } else if (skinResult.centreRatio >= 0.10) {
          _liUpdateCamMetric('eyeContact', 'yellow', 'Looking Slightly Away');
          LiveInterview.faceMetrics.lookingAwayFrames++;
        } else {
          LiveInterview.faceMetrics.lookingAwayFrames++;
          _liUpdateCamMetric('eyeContact', 'yellow', 'Looking Away');
        }
        _liUpdateCamMetric('faceVisible', 'green', 'Face Detected ✓');
      } else {
        _consecutiveNoFace++;
        _liUpdateCamMetric('faceVisible', 'red', 'Face Not Visible');
        _liUpdateCamMetric('eyeContact', 'red', 'No Eye Contact');
      }

    } catch { /* canvas taint / video not ready */ }
  }, 1500);
}

/**
 * Skin-tone region detector.
 * Used for face-presence and eye-contact feedback.
 */
function _liDetectSkinRegion(imageData, width, height) {
  const data       = imageData.data;
  let skinPixels   = 0;
  let centrePixels = 0;

  const step  = 6;
  const total = Math.floor((width * height) / step);

  const centreX1 = width  * 0.15;
  const centreX2 = width  * 0.85;
  const centreY1 = height * 0.05;
  const centreY2 = height * 0.80;

  for (let i = 0; i < data.length; i += 4 * step) {
    const r = data[i], g = data[i+1], b = data[i+2];

    const isSkin = r > 60 && g > 30 && b > 10
      && r > g && r > b
      && (r - g) > 8
      && (r - b) > 8;

    if (isSkin) {
      skinPixels++;
      const pixelIndex = (i / 4);
      const px = (pixelIndex % width);
      const py = Math.floor(pixelIndex / width);
      if (px >= centreX1 && px <= centreX2 && py >= centreY1 && py <= centreY2) {
        centrePixels++;
      }
    }
  }

  const skinRatio   = skinPixels / total;
  const centreRatio = skinPixels > 0 ? centrePixels / skinPixels : 0;

  return {
    hasFace:    skinRatio > 0.02,
    isCentred:  centreRatio > 0.25,
    centreRatio,
    skinRatio,
  };
}

function _liStopCameraMonitor() {
  if (LiveInterview.camCheckInterval) {
    clearInterval(LiveInterview.camCheckInterval);
    LiveInterview.camCheckInterval = null;
  }
}

/**
 * FIX 2 — Release ALL media (camera + audio analyser stream) completely.
 * Idempotent: safe to call multiple times.
 * After this call the camera indicator light on the laptop will turn OFF.
 */
function _liReleaseAllMedia() {
  // 1. Stop and null the main camera+mic stream
  if (LiveInterview.stream) {
    LiveInterview.stream.getTracks().forEach(t => {
      try { t.stop(); } catch (_) {}
    });
    LiveInterview.stream = null;
  }

  // 2. Null the video element's srcObject so the browser fully releases the camera
  const video = document.getElementById('liCameraFeed');
  if (video && video.srcObject) {
    video.srcObject = null;
  }

  // 3. Stop the hidden audio-analyser stream (created separately in _liStartAudioAnalyser)
  if (LiveInterview.audioStream) {
    LiveInterview.audioStream.getTracks().forEach(t => {
      try { t.stop(); } catch (_) {}
    });
    LiveInterview.audioStream = null;
  }

  // 4. Clear the volume-meter interval
  if (LiveInterview.volumeInterval) {
    clearInterval(LiveInterview.volumeInterval);
    LiveInterview.volumeInterval = null;
  }

  // 5. Close the AudioContext so the browser fully releases the audio device
  if (LiveInterview.audioCtx) {
    try { LiveInterview.audioCtx.close(); } catch (_) {}
    LiveInterview.audioCtx = null;
    LiveInterview.analyser  = null;
  }
}

function _liUpdateCamMetric(id, color, text) {
  const el = document.getElementById('liCamMetric_' + id);
  if (!el) return;
  const dot = el.querySelector('.li-cam-metric-dot');
  const span = el.querySelector('span');
  if (dot) { dot.className = `li-cam-metric-dot ${color}`; }
  if (span) span.textContent = text;
}

/* ==========================================================
   AUDIO ANALYSER (volume meter)
========================================================== */

async function _liStartAudioAnalyser() {
  if (!LiveInterview.micGranted) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    LiveInterview.audioStream = stream;   // FIX 2: store so _liReleaseAllMedia can stop it
    LiveInterview.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source  = LiveInterview.audioCtx.createMediaStreamSource(stream);
    LiveInterview.analyser = LiveInterview.audioCtx.createAnalyser();
    LiveInterview.analyser.fftSize              = 512;
    LiveInterview.analyser.smoothingTimeConstant = 0.7;
    source.connect(LiveInterview.analyser);

    const buf = new Uint8Array(LiveInterview.analyser.frequencyBinCount);
    LiveInterview.volumeInterval = setInterval(() => {
      LiveInterview.analyser.getByteFrequencyData(buf);
      // Voice-range frequencies for better speech sensitivity
      const voiceRange = buf.slice(2, 50);
      const avg = voiceRange.reduce((s, v) => s + v, 0) / voiceRange.length;
      _liUpdateVolumeMeter(avg * 1.4);
    }, 80);
  } catch { /* audio context not available */ }
}

function _liUpdateVolumeMeter(level) {
  const segs = document.querySelectorAll('.li-vol-seg');
  const filled = Math.round((level / 200) * segs.length);
  segs.forEach((seg, i) => {
    if (i < filled) {
      seg.classList.add('on');
      seg.classList.toggle('high', i >= segs.length * 0.65);
      seg.classList.toggle('peak', i >= segs.length * 0.85);
    } else {
      seg.classList.remove('on', 'high', 'peak');
    }
  });
}

/* ==========================================================
   CLOCK
========================================================== */

function _liStartClock() {
  LiveInterview.sessionSeconds = 0;
  LiveInterview.clockInterval = setInterval(() => {
    LiveInterview.sessionSeconds++;
    const m = String(Math.floor(LiveInterview.sessionSeconds / 60)).padStart(2, '0');
    const s = String(LiveInterview.sessionSeconds % 60).padStart(2, '0');
    const el = document.getElementById('liClock');
    if (el) el.textContent = `${m}:${s}`;
  }, 1000);
}

function _liStopClock() {
  if (LiveInterview.clockInterval) {
    clearInterval(LiveInterview.clockInterval);
    LiveInterview.clockInterval = null;
  }
}

/* ==========================================================
   UI HELPERS
========================================================== */

function _liShowSection(id) {
  const sections = ['li-setup', 'li-arena', 'li-report'];
  sections.forEach(s => {
    const el = document.getElementById(s === 'li-setup' ? 'liSetupSection' : s === 'li-arena' ? 'liArena' : 'liReportWrap');
    if (!el) return;
    if (s === id) {
      el.style.display = '';
    } else {
      if (s === 'li-setup')  el.style.display = 'none';
      if (s === 'li-report') el.classList.remove('active');
    }
  });
}

function _liSetAIStatus(state, text) {
  const avatar = document.getElementById('liAiAvatar');
  const statusText = document.getElementById('liAiStatusText');
  if (avatar)     { avatar.className = `li-ai-avatar ${state}`; }
  if (statusText) { statusText.textContent = text; }
}

function _liStartSoundWave() {
  document.getElementById('liSoundWave')?.classList.add('active');
}
function _liStopSoundWave() {
  document.getElementById('liSoundWave')?.classList.remove('active');
}

function _liSetRecIndicator(on) {
  const el = document.getElementById('liRecIndicator');
  if (el) el.classList.toggle('active', on);
}

function _liSetVolumeBar(on) {
  const el = document.getElementById('liVolumeBar');
  if (el) el.classList.toggle('active', on);
}

function _liUpdateQCounter() {
  const el = document.getElementById('liQCounter');
  if (!el) return;
  el.innerHTML = `<strong>${LiveInterview.currentQ + 1}</strong> / ${LiveInterview.questions.length}`;
}

function _liUpdateWordCount(n) {
  const el = document.getElementById('liWordCount');
  if (el) el.textContent = `${n} word${n !== 1 ? 's' : ''}`;
}

function _liShowThinking(on, text = 'Processing…') {
  const el = document.getElementById('liThinkingOverlay');
  if (!el) return;
  el.classList.toggle('visible', on);
  const t = el.querySelector('.li-think-text');
  if (t) t.textContent = text;
}

function _liShowEvalToast(score) {
  const el = document.getElementById('liEvalToast');
  if (!el) return;
  const scoreEl = el.querySelector('.li-eval-score');
  const color   = score >= 8 ? '#10b981' : score >= 6 ? '#f59e0b' : '#ef4444';
  if (scoreEl) { scoreEl.textContent = `${score}/10`; scoreEl.style.color = color; }
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2000);
}

function liToggleHint() {
  const hint = document.getElementById('liHintText');
  if (hint) hint.classList.toggle('visible');
}

function liMicToggle() {
  if (LiveInterview.isListening) {
    liStopRecording();   // also clears EOS timer
    _liClearSilenceTimer();
    _liSetAIStatus('idle', 'Microphone paused');
  } else {
    // Never toggle mic on while AI is speaking
    if (LiveInterview.isSpeaking) {
      showToast('Please wait for the AI to finish speaking.', 'info', 'Please wait');
      return;
    }
    LiveInterview.hasSpeechContent = false;
    LiveInterview._speechActive    = false;
    liStartRecording();
    _liSetAIStatus('listening', '🎤 Listening…');
    _liStartSilenceTimer();
  }
}

async function liEndInterviewEarly() {
  if (!LiveInterview.active && LiveInterview.answers.length === 0) {
    initLiveInterview();
    return;
  }
  const ok = await showConfirm({
    title: 'End Interview Early?',
    message: `You have answered ${LiveInterview.answers.length} of ${LiveInterview.questions.length} questions. Finish now to see your report.`,
    confirmText: 'End & View Report',
    cancelText:  'Continue',
    icon: '🏳️',
  });
  if (ok) await _liFinishInterview();
}

/* ==========================================================
   AVERAGE VOICE SCORES
========================================================== */

function _liAverageVoiceScores() {
  const vs = LiveInterview.voiceScores.map(x => x.voiceScore).filter(Boolean);
  if (!vs.length) return { confidence:70, fluency:70, communication:70, grammar:70, clarity:70, professionalTone:70, fillerWords:85, pronunciation:70, overallVoiceScore:70 };
  const avg = key => Math.round(vs.reduce((s, v) => s + (v[key] || 0), 0) / vs.length);
  return {
    confidence:       avg('confidence'),
    fluency:          avg('fluency'),
    communication:    avg('communication'),
    grammar:          avg('grammar'),
    clarity:          avg('clarity'),
    professionalTone: avg('professionalTone'),
    fillerWords:      avg('fillerWords'),
    pronunciation:    avg('pronunciation'),
    overallVoiceScore:avg('overallVoiceScore'),
  };
}

/* ==========================================================
   DEMO FALLBACKS (file mode / API down)
========================================================== */

function _liDemoEval() {
  const score = [6, 7, 8, 9][Math.floor(Math.random() * 4)];
  return {
    score,
    verdict:                  score >= 8 ? 'Correct' : 'Partially Correct',
    concept_understood:       score >= 7,
    needs_concept_explanation: score < 7,
    idealAnswer:              'A strong answer clearly defines the concept with structured depth and a real example.',
    improved_sample_answer:   'A strong answer clearly defines the concept with structured depth and a real example.',
    concept_explanation:      score < 7 ? 'This concept is a core software engineering principle. Focus on defining it first, then giving a real-world example.' : '',
    missingPoints:            '• More specific examples needed\n• Consider adding complexity analysis',
    what_was_missing:         ['More specific examples needed', 'Consider adding complexity analysis'],
    what_was_wrong:           [],
    what_you_should_have_said: 'Define the concept clearly, explain why it matters, and give a practical example.',
    how_to_improve:           ['Structure your answer: define → explain → example → trade-offs', 'Practice speaking answers aloud before the interview'],
    communication_feedback:   '',
    learningTips:             '📚 Practice structured answers. Use STAR / define-explain-example format.',
  };
}

function _liDemoVoice(transcript) {
  const wc    = transcript.split(/\s+/).filter(Boolean).length;
  const base  = Math.max(62, 92 - LiveInterview.fillerCount * 7);
  return {
    voiceScore: {
      confidence:       base,
      fluency:          Math.max(55, base - 5),
      communication:    Math.max(55, base - 3),
      speakingSpeed:    wc < 30 ? 'Too Slow' : wc > 120 ? 'Too Fast' : 'Optimal',
      pronunciation:    Math.min(100, base + 2),
      grammar:          Math.max(60, base - 2),
      clarity:          Math.max(60, base - 4),
      professionalTone: Math.max(55, base - 6),
      fillerWords:      Math.max(0, 100 - LiveInterview.fillerCount * 7),
      overallVoiceScore: base,
      suggestions: ['Eliminate filler words.', 'Speak at 130–160 wpm.', 'Structure your answer clearly.'],
    },
  };
}

function _liDemoReport(avgScore) {
  const s = avgScore || 7;
  return {
    overallScore: s,
    dimensions: { technical: s, communication: s, confidence: s, problemSolving: s },
    strengths:  ['Solid technical communication', 'Clear answer structure'],
    weaknesses: ['More code examples needed', 'Reduce filler words'],
    recommendedSkills: ['System design', 'DSA', 'STAR method'],
    roadmap: ['Week 1–2: DSA', 'Week 3–4: System Design', 'Week 5–6: Mock Interviews'],
    resources: [],
  };
}

/* ==========================================================
   SILENCE TIMER
   • 10 s total silence → AI politely prompts "I'm waiting…"
   • 20 s total silence → AI says it will mark as unanswered, skips
   The silence counter RESETS whenever the user speaks.
   The timer only runs while the mic is open (liStartRecording called it).
========================================================== */

function _liStartSilenceTimer() {
  _liClearSilenceTimer();
  LiveInterview.silenceSeconds = 0;
  LiveInterview.silenceTimer = setInterval(() => {
    // Pause the counter while the user is actively speaking or TTS is going
    if (LiveInterview._speechActive || LiveInterview.isSpeaking || LiveInterview.isEvaluating) return;

    LiveInterview.silenceSeconds++;

    // In mentor mode: silence does NOT auto-trigger Yes/No.
    // The user must explicitly click YES/NO buttons.
    if (LiveInterview.mentorMode) return;

    // Normal interview silence — gentle reminder at 10 s.
    // No automatic skip: the user controls submission via the Submit Answer button.
    if (LiveInterview.silenceSeconds === 10) {
      _liSetAIStatus('listening', 'Take your time… I\'m listening');
      _liSpeak("Take your time. I am still listening whenever you are ready.").then(() => {
        if (LiveInterview.isListening && !LiveInterview.isEvaluating) {
          _liSetAIStatus('listening', '🎤 Listening… speak clearly');
        }
      });
    }
  }, 1000);
}

function _liClearSilenceTimer() {
  if (LiveInterview.silenceTimer) {
    clearInterval(LiveInterview.silenceTimer);
    LiveInterview.silenceTimer = null;
  }
  LiveInterview.silenceSeconds = 0;
}

/* ==========================================================
   UNIFIED CONFIG LAUNCH HOOK
   Called by script.js startInterview('live') to pass
   the unified config directly without re-configuring.
========================================================== */

window._liLaunchWithConfig = function(profile) {
  LiveInterview.launchFromConfig = true;
  LiveInterview.profile = { ...profile };  // store before init resets it
  // Will be picked up in liStartInterview() when the page loads
};

/* ==========================================================
   EXPORT LIVE INTERVIEW PAGE to showPage() routing
========================================================== */

// Hook into existing showPage navigation
window._liPageInit = function() {
  // Called when user navigates to live-interview page
  if (!Auth?.user) { showPage('login'); return; }

  // ── Session resume: if an interview is already active (user navigated away
  // without clicking "End Session"), restore the arena UI and continue.
  // Do NOT re-initialise or regenerate questions.
  if (LiveInterview.active) {
    // Ensure the arena is visible and the setup / report panels are hidden
    _liShowSection('li-arena');
    document.getElementById('liArena')?.classList.add('active');
    document.getElementById('liReportWrap')?.classList.remove('active');
    // Restart camera monitor if the stream is still alive but interval was cleared
    if (LiveInterview.cameraGranted && LiveInterview.stream && !LiveInterview.camCheckInterval) {
      _liStartCameraMonitor();
    }
    // Restart audio analyser if needed
    if (LiveInterview.micGranted && !LiveInterview.volumeInterval) {
      _liStartAudioAnalyser();
    }
    return;  // do not touch any interview state
  }

  // ── Normal init path: no active session ─────────────────────────────────

  // Preserve launchFromConfig & profile across initLiveInterview()
  const wasLaunched = LiveInterview.launchFromConfig;
  const savedProfile = LiveInterview.profile;

  initLiveInterview();

  if (wasLaunched && savedProfile) {
    LiveInterview.launchFromConfig = true;
    LiveInterview.profile = savedProfile;
    // Hide the own setup form — profile comes from unified config
    const setupForm = document.getElementById('liOwnSetupForm');
    if (setupForm) setupForm.style.display = 'none';
    // Show a banner indicating where config came from
    const configBanner = document.getElementById('liConfigBanner');
    if (configBanner) {
      configBanner.style.display = '';
      configBanner.innerHTML = `
        <i class="fas fa-check-circle" style="color:var(--success)"></i>
        Using configuration: <strong>${savedProfile.jobRole}</strong> · <strong>${savedProfile.targetCompany}</strong> · <strong>${savedProfile.difficulty}</strong> · <strong>${savedProfile.questionCount} questions</strong>
        <a href="#" style="margin-left:12px;font-size:.8em;opacity:.7;" onclick="LiveInterview.launchFromConfig=false;showPage('live-interview');return false;">Change</a>`;
    }
    // Auto-request permissions immediately
    liRequestPermissions();
  }
};

/* ==========================================================
   LIVE INTERVIEW — RESUME UPLOAD
   Resume upload for the Live Interview setup page.
========================================================== */

// Stores the uploaded resume skill summary for question generation
LiveInterview.resumeSkillSummary = '';

/**
 * Handle resume file selection on the Live Interview setup page.
 * Uploads to /api/upload-resume and stores the skill summary.
 */
async function liHandleResumeUpload(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  const label   = document.getElementById('liFileLabel');
  const dropZone = document.getElementById('liFileDropZone');

  const validTypes = ['application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
  if (!validTypes.includes(file.type) && !file.name.match(/\.(pdf|docx)$/i)) {
    showToast('Only PDF and DOCX files are supported.', 'error');
    return;
  }

  if (label) label.textContent = `📎 ${file.name} — uploading…`;
  if (dropZone) { dropZone.style.borderColor = '#3b82f6'; dropZone.style.background = 'rgba(59,130,246,.06)'; }

  try {
    const fd = new FormData();
    fd.append('resume', file);
    const base = window.SAARTHI_CONFIG?.API_BASE || '';
    const res  = await fetch(base + '/api/upload-resume', { method: 'POST', body: fd, credentials: 'include' });
    const data = await res.json();
    if (data.success && data.skillSummary) {
      LiveInterview.resumeSkillSummary = data.skillSummary;
      if (label) label.textContent = `✅ ${file.name} — skills extracted`;
      if (dropZone) { dropZone.style.borderColor = '#10b981'; dropZone.style.background = 'rgba(16,185,129,.06)'; }
      showToast('Resume analysed! Questions will be tailored to your skills.', 'success', 'Resume Ready');
    } else {
      throw new Error(data.error || 'Upload failed');
    }
  } catch (err) {
    LiveInterview.resumeSkillSummary = '';
    if (label) label.textContent = `⚠ Upload failed — ${file.name}`;
    if (dropZone) { dropZone.style.borderColor = '#ef4444'; }
    showToast('Resume upload failed — interview will continue without resume context.', 'warning', 'Resume');
  }
}
