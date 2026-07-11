"""
============================================================
  SAARTHI AI — Flask Backend Server
  Powered by IBM Granite AI via watsonx.ai

  Endpoints
  ─────────
  GET  /                         → Serve index.html
  GET  /api/health               → Health check
  POST /api/upload-resume        → Parse PDF/DOCX resume text
  POST /api/generate-questions   → Generate interview questions
  POST /api/evaluate-answer      → Evaluate a single answer
  POST /api/generate-report      → Generate the final report

  All IBM credentials are read from the .env file — never
  committed or exposed to the browser.
============================================================
"""

import os
import re
import json
import time
import random
import logging
import traceback
from pathlib import Path
from functools import wraps

import requests
from flask import Flask, request, jsonify, send_from_directory, abort
from flask_cors import CORS
from dotenv import load_dotenv

# ── Optional resume-parsing libraries ──────────────────────
try:
    import pdfplumber
    PDF_SUPPORT = True
except ImportError:
    PDF_SUPPORT = False

try:
    import docx
    DOCX_SUPPORT = True
except ImportError:
    DOCX_SUPPORT = False

# ── Load environment variables ─────────────────────────────
load_dotenv()

# ── Logging ────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("saarthi")

# ── Flask app ──────────────────────────────────────────────
# Serve static files from the same directory as app.py
BASE_DIR = Path(__file__).parent
app = Flask(__name__, static_folder=str(BASE_DIR), static_url_path="")
CORS(app, resources={r"/api/*": {"origins": "*"}})   # Allow all origins for API routes

# ── IBM Cloud config (from .env) ───────────────────────────
IBM_API_KEY    = os.getenv("IBM_API_KEY", "")
IBM_PROJECT_ID = os.getenv("IBM_PROJECT_ID", "")
IBM_URL        = os.getenv("IBM_URL", "https://us-south.ml.cloud.ibm.com")
MODEL_ID       = os.getenv("MODEL_ID", "ibm/granite-13b-chat-v2")
IAM_URL        = "https://iam.cloud.ibm.com/identity/token"

DEMO_MODE = not (IBM_API_KEY and IBM_PROJECT_ID and
                 IBM_API_KEY != "YOUR_IBM_API_KEY_HERE" and
                 IBM_PROJECT_ID != "YOUR_IBM_PROJECT_ID_HERE")

if DEMO_MODE:
    log.warning("⚠  Running in DEMO mode — IBM Cloud credentials not configured in .env")
else:
    log.info("✓  IBM Cloud credentials loaded  |  model: %s", MODEL_ID)

# ── Token cache (avoid re-fetching IAM token every request) ─
_token_cache = {"token": None, "expires_at": 0}


# ============================================================
#  HELPERS
# ============================================================

def get_iam_token() -> str:
    """Fetch (or return cached) IBM IAM bearer token."""
    now = time.time()
    if _token_cache["token"] and now < _token_cache["expires_at"] - 30:
        return _token_cache["token"]

    resp = requests.post(
        IAM_URL,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        data={
            "grant_type": "urn:ibm:params:oauth:grant-type:apikey",
            "apikey": IBM_API_KEY,
        },
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()
    _token_cache["token"]      = data["access_token"]
    _token_cache["expires_at"] = now + data.get("expires_in", 3600)
    return _token_cache["token"]


def call_granite(prompt: str, max_tokens: int = 800) -> str:
    """
    Call IBM Granite via watsonx.ai.
    Falls back to demo responses when credentials are absent.
    """
    if DEMO_MODE:
        log.info("  [demo] Generating mock response …")
        time.sleep(random.uniform(0.4, 0.9))          # simulate latency
        return _demo_response(prompt)

    token   = get_iam_token()
    url     = f"{IBM_URL}/ml/v1/text/generation?version=2023-05-29"
    payload = {
        "model_id":   MODEL_ID,
        "project_id": IBM_PROJECT_ID,
        "input":      prompt,
        "parameters": {
            "decoding_method":   "greedy",
            "max_new_tokens":     max_tokens,
            "min_new_tokens":     60,
            "temperature":        0.7,
            "top_p":              0.9,
            "repetition_penalty": 1.1,
        },
    }
    resp = requests.post(
        url,
        headers={
            "Content-Type":  "application/json",
            "Authorization": f"Bearer {token}",
        },
        json=payload,
        timeout=60,
    )
    resp.raise_for_status()
    result = resp.json()
    return result["results"][0]["generated_text"].strip()


def extract_json_array(text: str):
    """Pull the first JSON array out of a free-text response."""
    match = re.search(r"\[[\s\S]*?\]", text)
    if match:
        return json.loads(match.group(0))
    return json.loads(text)          # last resort — full parse


def extract_json_object(text: str):
    """Pull the first JSON object out of a free-text response."""
    match = re.search(r"\{[\s\S]*\}", text)
    if match:
        return json.loads(match.group(0))
    return json.loads(text)


def api_error(message: str, status: int = 500):
    log.error("API error (%s): %s", status, message)
    return jsonify({"success": False, "error": message}), status


def handle_errors(fn):
    """Decorator — catch all exceptions, return JSON error."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except requests.HTTPError as exc:
            body = ""
            try:
                body = exc.response.json()
            except Exception:
                body = exc.response.text[:300]
            log.error("IBM API HTTP error: %s — %s", exc.response.status_code, body)
            return api_error(f"IBM API error {exc.response.status_code}: {body}", 502)
        except Exception:
            log.error(traceback.format_exc())
            return api_error("Internal server error — check server logs", 500)
    return wrapper


# ============================================================
#  DEMO RESPONSES  (offline / portfolio mode)
# ============================================================

def _demo_response(prompt: str) -> str:
    p = prompt.lower()
    if "generate" in p and "question" in p:
        return _demo_questions(prompt)
    if "evaluate" in p or "ideal answer" in p:
        return _demo_evaluation(prompt)
    if "final report" in p or "overall score" in p:
        return _demo_report(prompt)
    return json.dumps({"message": "Demo mode active. Configure IBM credentials in .env."})


def _parse_profile_from_prompt(prompt: str) -> dict:
    """Best-effort extraction of profile fields from the prompt string."""
    def _field(label):
        m = re.search(rf"{label}:\s*(.+)", prompt, re.IGNORECASE)
        return m.group(1).strip() if m else ""
    return {
        "role":    _field("Role") or "Software Developer",
        "company": _field("Company") or "Google",
        "type":    _field("Type") or "Mixed",
        "level":   _field("Experience") or "Fresher",
    }


def _demo_questions(prompt: str) -> str:
    p = _parse_profile_from_prompt(prompt)
    role, company, q_type, level = p["role"], p["company"], p["type"], p["level"]

    technical = [
        {"text": f"Explain the core OOP concepts with real-world examples for a {role}.", "type": "Technical", "hint": "Encapsulation, Inheritance, Polymorphism, Abstraction."},
        {"text": f"REST vs GraphQL — when would you choose each at {company} scale?", "type": "Technical", "hint": "Query flexibility, over-fetching, performance trade-offs."},
        {"text": "Describe the SOLID principles with a concrete code example.", "type": "Technical", "hint": "Single Responsibility, Open/Closed, Liskov, Interface Segregation, DI."},
        {"text": "How does garbage collection work? What memory leak patterns have you seen?", "type": "Technical", "hint": "GC algorithms, heap structure, profiling tools."},
        {"text": f"Design a scalable URL shortener. What components would you include?", "type": "Technical", "hint": "Hashing, database design, caching, horizontal scaling."},
        {"text": f"Explain the CAP theorem and its impact on distributed systems at {company}.", "type": "Technical", "hint": "Consistency, Availability, Partition Tolerance — pick two."},
        {"text": "Microservices vs monolith — trade-offs and migration challenges?", "type": "Technical", "hint": "Service discovery, inter-service communication, data consistency."},
    ]
    hr = [
        {"text": f"Tell me about yourself and why you want this {role} role at {company}.", "type": "HR", "hint": "Present → Past → Future. Under 2 minutes."},
        {"text": f"Where do you see yourself in 5 years and how does {company} fit?", "type": "HR", "hint": "Show ambition aligned with company growth areas."},
        {"text": "What is your greatest professional strength? Give a specific example.", "type": "HR", "hint": "Use a quantifiable, real example."},
        {"text": "Describe how you responded to critical feedback.", "type": "HR", "hint": "Self-awareness, adaptability, growth mindset."},
    ]
    behavioral = [
        {"text": "Describe a time you met a very tight deadline. What was the outcome?", "type": "Behavioral", "hint": "STAR: Situation, Task, Action, Result."},
        {"text": "Tell me about a time you disagreed with a manager or teammate.", "type": "Behavioral", "hint": "Empathy, professional communication, resolution."},
        {"text": "Give an example of leadership without a formal title.", "type": "Behavioral", "hint": "Initiative, influence, measurable outcome."},
    ]

    if q_type == "Technical":
        selected = technical[:7]
    elif q_type == "HR":
        selected = hr + behavioral[:2]
    else:
        selected = technical[:4] + hr[:3] + behavioral[:3]

    if level == "Fresher":
        selected = selected[:7]

    return json.dumps(selected)


def _demo_evaluation(prompt: str) -> str:
    score = random.choice([6, 7, 8, 9])
    return json.dumps({
        "score": score,
        "idealAnswer": (
            "A strong answer clearly defines the concept, provides structured depth, "
            "references real-world trade-offs, and ideally includes a concrete example "
            "or pseudocode. Top candidates connect their answer to practical systems they "
            "have worked on and acknowledge known limitations."
        ),
        "missingPoints": (
            "• Time/space complexity analysis was absent\n"
            "• No concrete code example or pseudocode provided\n"
            "• Alternative approaches were not compared\n"
            "• Industry-standard terminology was underutilised"
        ),
        "learningTips": (
            "📚 Read 'Designing Data-Intensive Applications' by Kleppmann.\n"
            "🎯 Solve 2–3 LeetCode problems daily in the relevant topic area.\n"
            "💡 Structure answers: define → explain → trade-offs → example.\n"
            "🔗 IBM Developer tutorials: developer.ibm.com"
        ),
    })


def _demo_report(prompt: str) -> str:
    avg = random.randint(6, 9)
    def dim():
        return min(10, avg + random.randint(-1, 1))
    return json.dumps({
        "overallScore": avg,
        "dimensions": {
            "technical":      dim(),
            "communication":  dim(),
            "confidence":     dim(),
            "problemSolving": dim(),
        },
        "strengths": [
            "Solid grasp of core technical concepts",
            "Structured and articulate communication style",
            "Clear problem-solving methodology",
            "Good awareness of real-world system trade-offs",
        ],
        "weaknesses": [
            "System design depth needs further development",
            "Code examples were missing in several answers",
            "Behavioral answers lacked quantifiable metrics",
            "Edge-case handling was not addressed",
        ],
        "recommendedSkills": [
            "Advanced design patterns and system architecture",
            "Microservices, event-driven systems, Kafka",
            "Data structures and algorithm optimisation",
            "Cloud-native development on IBM Cloud / AWS",
            "Behavioural interview frameworks (STAR method)",
        ],
        "roadmap": [
            "Week 1–2: Review DSA, OOP, SOLID fundamentals",
            "Week 3–4: Deep dive into role-specific tech stack",
            "Week 5–6: Practise system design (YouTube / GitHub)",
            "Week 7–8: Mock interviews on Pramp / Interviewing.io",
            "Week 9+:  Apply with polished resume and portfolio",
        ],
        "resources": [
            {"name": "IBM Developer",          "icon": "fa-cloud",    "url": "https://developer.ibm.com"},
            {"name": "LeetCode",               "icon": "fa-code",     "url": "https://leetcode.com"},
            {"name": "System Design Primer",   "icon": "fa-book",     "url": "https://github.com/donnemartin/system-design-primer"},
            {"name": "watsonx.ai Docs",        "icon": "fa-brain",    "url": "https://www.ibm.com/docs/en/watsonx"},
            {"name": "Pramp Mock Interviews",  "icon": "fa-users",    "url": "https://www.pramp.com"},
            {"name": "Glassdoor Reviews",      "icon": "fa-building", "url": "https://glassdoor.com"},
        ],
    })


# ============================================================
#  RESUME PARSING
# ============================================================

def _extract_text_from_pdf(file_bytes: bytes) -> str:
    if not PDF_SUPPORT:
        return "[pdfplumber not installed — install it with: pip install pdfplumber]"
    import io
    text_parts = []
    with pdfplumber.open(io.BytesIO(file_bytes)) as pdf:
        for page in pdf.pages:
            t = page.extract_text()
            if t:
                text_parts.append(t)
    return "\n".join(text_parts)


def _extract_text_from_docx(file_bytes: bytes) -> str:
    if not DOCX_SUPPORT:
        return "[python-docx not installed — install it with: pip install python-docx]"
    import io
    document = docx.Document(io.BytesIO(file_bytes))
    return "\n".join(p.text for p in document.paragraphs if p.text.strip())


def _extract_resume_skills(resume_text: str) -> str:
    """
    Ask IBM Granite to extract a structured skill summary from raw resume text.
    """
    prompt = f"""You are a professional resume analyser.
Extract a concise, structured skill summary from the following resume text.
Return ONLY a plain text paragraph (max 150 words) listing:
- Key technical skills and technologies
- Programming languages
- Frameworks and tools
- Years of experience per area (if mentioned)

Resume text:
{resume_text[:3000]}

Skill summary:"""
    return call_granite(prompt, max_tokens=200)


# ============================================================
#  API ROUTES
# ============================================================

@app.route("/")
def index():
    """Serve the SPA."""
    return send_from_directory(str(BASE_DIR), "index.html")


@app.route("/api/health")
def health():
    """Health check — lets the frontend detect whether the backend is up."""
    return jsonify({
        "status":    "ok",
        "demo_mode": DEMO_MODE,
        "model":     MODEL_ID,
        "version":   "1.0.0",
    })


@app.route("/api/upload-resume", methods=["POST"])
@handle_errors
def upload_resume():
    """
    Accepts a multipart/form-data file (PDF or DOCX).
    Extracts raw text, then asks IBM Granite to summarise skills.
    Returns: { success, filename, rawText, skillSummary }
    """
    if "resume" not in request.files:
        return api_error("No file field named 'resume' in the request", 400)

    file = request.files["resume"]
    if not file.filename:
        return api_error("Empty filename", 400)

    filename = file.filename.lower()
    if not (filename.endswith(".pdf") or filename.endswith(".docx")):
        return api_error("Only PDF and DOCX files are supported", 400)

    file_bytes = file.read()
    if len(file_bytes) > 5 * 1024 * 1024:
        return api_error("File size exceeds 5 MB limit", 400)

    # Extract raw text
    if filename.endswith(".pdf"):
        raw_text = _extract_text_from_pdf(file_bytes)
    else:
        raw_text = _extract_text_from_docx(file_bytes)

    if not raw_text.strip():
        raw_text = f"[Could not extract text from {file.filename}]"

    # Summarise with IBM Granite
    skill_summary = _extract_resume_skills(raw_text)

    log.info("Resume parsed: %s  (%d chars raw)", file.filename, len(raw_text))
    return jsonify({
        "success":      True,
        "filename":     file.filename,
        "rawText":      raw_text[:5000],    # cap for safety
        "skillSummary": skill_summary,
    })


@app.route("/api/generate-questions", methods=["POST"])
@handle_errors
def generate_questions():
    """
    Body (JSON):
      jobRole, experience, targetCompany, interviewType, difficulty,
      resumeSkillSummary (optional)

    Returns: { success, questions: [{text, type, hint}, …] }
    """
    data = request.get_json(silent=True) or {}

    job_role       = data.get("jobRole",       "Software Developer")
    experience     = data.get("experience",    "Fresher")
    target_company = data.get("targetCompany", "Google")
    interview_type = data.get("interviewType", "Mixed")
    difficulty     = data.get("difficulty",    "Medium")
    skill_summary  = data.get("resumeSkillSummary", "")

    # Decide question count
    q_count = 10 if interview_type == "Mixed" else 7

    resume_ctx = (
        f"The candidate's resume skill summary:\n{skill_summary}\n"
        "Tailor at least 3 questions directly to skills found in the resume."
    ) if skill_summary else "No resume provided. Generate questions purely from role and experience."

    prompt = f"""You are a senior interviewer at {target_company}.
Generate exactly {q_count} interview questions for a candidate.

Profile:
- Role: {job_role}
- Experience: {experience}
- Target Company: {target_company}
- Interview Type: {interview_type}
- Difficulty: {difficulty}

{resume_ctx}

Rules:
- For Technical type: focus on DSA, system design, OOP, frameworks, debugging.
- For HR type: focus on culture fit, strengths/weaknesses, career goals.
- For Mixed type: mix Technical (40%), HR (30%), Behavioral (30%).
- Each question must match the {difficulty} difficulty.
- Make questions specific to {target_company}'s known engineering/culture style.

Return ONLY a valid JSON array — no explanation, no markdown, no extra text:
[
  {{"text": "question text", "type": "Technical|HR|Behavioral", "hint": "brief examiner hint"}},
  ...
]"""

    raw       = call_granite(prompt, max_tokens=1200)
    questions = _safe_parse_questions(raw, data)

    log.info("Generated %d questions  [%s / %s / %s]",
             len(questions), job_role, target_company, interview_type)
    return jsonify({"success": True, "questions": questions})


def _safe_parse_questions(raw: str, profile: dict) -> list:
    """Parse IBM Granite JSON output; fall back to demo if malformed."""
    try:
        return extract_json_array(raw)
    except Exception:
        log.warning("Question JSON parse failed — using demo fallback")
        demo_raw = _demo_questions(
            f"Role: {profile.get('jobRole','')}\n"
            f"Company: {profile.get('targetCompany','')}\n"
            f"Type: {profile.get('interviewType','')}\n"
            f"Experience: {profile.get('experience','')}"
        )
        try:
            return json.loads(demo_raw)
        except Exception:
            return [
                {"text": "Tell me about yourself.", "type": "HR", "hint": "Present → Past → Future."},
                {"text": "What are your core technical strengths?", "type": "Technical", "hint": "Be specific."},
                {"text": "Describe a challenging project.", "type": "Behavioral", "hint": "STAR method."},
            ]


@app.route("/api/evaluate-answer", methods=["POST"])
@handle_errors
def evaluate_answer():
    """
    Body (JSON):
      question, questionType, answer, jobRole, targetCompany

    Returns: { success, score, idealAnswer, missingPoints, learningTips }
    """
    data = request.get_json(silent=True) or {}

    question    = data.get("question",    "")
    q_type      = data.get("questionType","Technical")
    answer      = data.get("answer",      "")
    job_role    = data.get("jobRole",     "Developer")
    company     = data.get("targetCompany", "a top tech company")

    if not question or not answer:
        return api_error("'question' and 'answer' are required", 400)

    prompt = f"""You are an expert technical interviewer and coach at {company} evaluating a candidate for a {job_role} position.

Question ({q_type}): {question}

Candidate's answer:
{answer}

Evaluate the answer strictly and honestly. Return ONLY valid JSON — no markdown fences, no explanation:
{{
  "score": <integer 1-10>,
  "idealAnswer": "<2–4 sentences describing what an ideal answer looks like>",
  "missingPoints": "<bullet-point list of what the candidate missed or could improve>",
  "learningTips": "<3–5 actionable learning tips with specific books, platforms, or resources>"
}}"""

    raw       = call_granite(prompt, max_tokens=900)
    eval_data = _safe_parse_evaluation(raw)

    log.info("Evaluated answer  score=%s/10", eval_data.get("score", "?"))
    return jsonify({"success": True, **eval_data})


def _safe_parse_evaluation(raw: str) -> dict:
    try:
        return extract_json_object(raw)
    except Exception:
        log.warning("Evaluation JSON parse failed — using demo fallback")
        try:
            return json.loads(_demo_evaluation("evaluate"))
        except Exception:
            return {
                "score": 7,
                "idealAnswer": "A strong answer demonstrates clear understanding with structured reasoning and a practical example.",
                "missingPoints": "• Could be more specific\n• Missing concrete examples",
                "learningTips": "Practice mock interviews and review core concepts.",
            }


@app.route("/api/generate-report", methods=["POST"])
@handle_errors
def generate_report():
    """
    Body (JSON):
      profile: { fullName, jobRole, targetCompany, interviewType, experience }
      answers: [ { question, answer, score } ]
      averageScore: number

    Returns: { success, overallScore, dimensions, strengths, weaknesses,
               recommendedSkills, roadmap, resources }
    """
    data    = request.get_json(silent=True) or {}
    profile = data.get("profile", {})
    answers = data.get("answers", [])
    avg     = data.get("averageScore", 7)

    job_role   = profile.get("jobRole",       "Developer")
    company    = profile.get("targetCompany", "Google")
    name       = profile.get("fullName",      "Candidate")
    int_type   = profile.get("interviewType", "Mixed")
    experience = profile.get("experience",    "Fresher")

    # Build a concise Q&A summary (cap at 2000 chars to keep prompt lean)
    qa_lines = []
    for i, a in enumerate(answers[:10], 1):
        qa_lines.append(f"Q{i}: {a.get('question','')}")
        qa_lines.append(f"A{i}: {str(a.get('answer',''))[:300]}")
        qa_lines.append(f"Score: {a.get('score', avg)}/10")
        qa_lines.append("")
    qa_summary = "\n".join(qa_lines)[:2000]

    prompt = f"""You are an IBM Granite AI career coach generating a final interview performance report.

Candidate: {name}
Role: {job_role} | Company: {company} | Type: {int_type} | Experience: {experience}
Average Score: {avg}/10

Q&A Summary:
{qa_summary}

Generate a comprehensive, honest, and actionable report. Return ONLY valid JSON — no markdown, no extra text:
{{
  "overallScore": <integer 1-10>,
  "dimensions": {{
    "technical":      <integer 1-10>,
    "communication":  <integer 1-10>,
    "confidence":     <integer 1-10>,
    "problemSolving": <integer 1-10>
  }},
  "strengths":         ["<strength 1>", "<strength 2>", "<strength 3>", "<strength 4>"],
  "weaknesses":        ["<weakness 1>", "<weakness 2>", "<weakness 3>"],
  "recommendedSkills": ["<skill 1>", "<skill 2>", "<skill 3>", "<skill 4>", "<skill 5>"],
  "roadmap":           ["Week 1-2: ...", "Week 3-4: ...", "Week 5-6: ...", "Week 7-8: ..."],
  "resources": [
    {{"name": "IBM Developer",         "icon": "fa-cloud",    "url": "https://developer.ibm.com"}},
    {{"name": "LeetCode",              "icon": "fa-code",     "url": "https://leetcode.com"}},
    {{"name": "System Design Primer",  "icon": "fa-book",     "url": "https://github.com/donnemartin/system-design-primer"}},
    {{"name": "watsonx.ai Docs",       "icon": "fa-brain",    "url": "https://www.ibm.com/docs/en/watsonx"}},
    {{"name": "Pramp Mock Interviews", "icon": "fa-users",    "url": "https://www.pramp.com"}},
    {{"name": "Glassdoor",             "icon": "fa-building", "url": "https://glassdoor.com"}}
  ]
}}"""

    raw         = call_granite(prompt, max_tokens=1000)
    report_data = _safe_parse_report(raw)

    log.info("Report generated  overall=%s/10  candidate='%s'",
             report_data.get("overallScore", "?"), name)
    return jsonify({"success": True, **report_data})


def _safe_parse_report(raw: str) -> dict:
    try:
        return extract_json_object(raw)
    except Exception:
        log.warning("Report JSON parse failed — using demo fallback")
        try:
            return json.loads(_demo_report("final report overall score"))
        except Exception:
            return {"overallScore": 7, "dimensions": {"technical": 7, "communication": 7,
                    "confidence": 7, "problemSolving": 7}, "strengths": [], "weaknesses": [],
                    "recommendedSkills": [], "roadmap": [], "resources": []}


# ============================================================
#  STATIC ASSET FALLBACK
#  Catch-all: serve any file from BASE_DIR, or 404
# ============================================================

@app.errorhandler(404)
def not_found(e):
    # For SPA navigation, serve index.html for non-API paths
    return send_from_directory(str(BASE_DIR), "index.html")


# ============================================================
#  ENTRY POINT
# ============================================================

if __name__ == "__main__":
    port      = int(os.getenv("APP_PORT", 5000))
    debug     = os.getenv("APP_ENV", "development") == "development"
    host      = os.getenv("APP_HOST", "0.0.0.0")

    log.info("=" * 56)
    log.info("  Saarthi AI  —  Flask Backend  v1.0.0")
    log.info("  http://localhost:%s", port)
    log.info("  Mode   : %s", "DEMO (no IBM creds)" if DEMO_MODE else "LIVE (IBM Granite)")
    log.info("  Model  : %s", MODEL_ID)
    log.info("  Debug  : %s", debug)
    log.info("=" * 56)

    app.run(host=host, port=port, debug=debug)
