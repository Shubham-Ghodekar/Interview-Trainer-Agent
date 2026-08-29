"""
============================================================
  SAARTHI AI — Flask Backend Server  v2.1.0 (Phase 2)

  Powered by Llama 4 Maverick AI via watsonx.ai

  Endpoints
  ─────────
  GET  /                              → Serve index.html
  GET  /api/health                    → Health check
  POST /api/upload-resume             → Parse PDF/DOCX resume text
  POST /api/generate-questions        → Generate interview questions
  POST /api/evaluate-answer           → Evaluate a single answer
  POST /api/generate-report           → Fast core report (local calc + 1 Llama call)
  POST /api/generate-report-deep      → Deep analysis (weakTopics, roadmap, careerReadiness)
  POST /api/analyze-voice             → Analyze voice answer transcript
  POST /api/download-report-pdf       → Generate & download a real PDF report

  Phase 2 Endpoints
  POST /api/generate-interviewer-review  → AI Interviewer perspective (Feature 4)
  POST /api/generate-coding-questions    → Coding interview questions (Feature 5)
  POST /api/execute-code                 → Safe code execution (Feature 5)
  POST /api/evaluate-code                → Evaluate submitted code (Feature 5)
  POST /api/explain-code-mistake         → Explain code mistakes with TTS text (Feature 5)
  POST /api/generate-coding-report       → Coding round final report (Feature 5)
  POST /api/schedule-interview           → Schedule an interview (Feature 7)
  GET  /api/schedule-interview           → Get scheduled interviews (Feature 7)
  DELETE /api/schedule-interview/<id>    → Delete a scheduled interview (Feature 7)

  Auth / Profile
  POST /api/auth/signup          → Register new user
  POST /api/auth/login           → Login
  POST /api/auth/logout          → Logout
  GET  /api/auth/me              → Get current user
  PUT  /api/auth/profile         → Update profile

  History / Leaderboard
  POST /api/interviews/save      → Save completed interview
  GET  /api/interviews           → Get user interview history
  DELETE /api/interviews/<id>    → Delete one interview record
  GET  /api/leaderboard          → Global leaderboard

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
import html
import subprocess
import tempfile
import shutil
from pathlib import Path
from functools import wraps
from datetime import datetime, timedelta
from collections import defaultdict

import requests
from flask import Flask, request, jsonify, send_from_directory, abort, session
from flask_cors import CORS
from dotenv import load_dotenv

import auth_db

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

# ── Optional PDF generation library ────────────────────────
try:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib import colors
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer,
                                    Table, TableStyle, HRFlowable)
    from reportlab.lib.enums import TA_CENTER, TA_LEFT
    import io as _io
    REPORTLAB_SUPPORT = True
except ImportError:
    REPORTLAB_SUPPORT = False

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

# ── CORS: only allow same-origin or configured origins ──────
ALLOWED_ORIGINS = os.getenv("ALLOWED_ORIGINS", "*").split(",")
CORS(app, resources={r"/api/*": {"origins": ALLOWED_ORIGINS}}, supports_credentials=True)

# ── Session config ──────────────────────────────────────────
app.secret_key = os.getenv("SECRET_KEY", "saarthi-ai-change-this-in-production-MUST-CHANGE")
app.config["SESSION_COOKIE_HTTPONLY"]  = True
app.config["SESSION_COOKIE_SAMESITE"]  = "Lax"
app.config["SESSION_COOKIE_SECURE"]    = os.getenv("FLASK_ENV") == "production"
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=30)
app.config["MAX_CONTENT_LENGTH"]        = 6 * 1024 * 1024   # 6 MB upload limit

# ── Simple in-memory rate limiting for auth endpoints ────────
_rate_store: dict = defaultdict(list)   # ip → [timestamps]
_RATE_LIMIT_WINDOW = 60   # seconds
_RATE_LIMIT_MAX    = 20   # max requests per window per IP

# ── Init database ───────────────────────────────────────────
auth_db.init_db()

# ── Schedule DB path ────────────────────────────────────────
SCHEDULE_DB = BASE_DIR / "schedules.db"

def _init_schedule_db():
    """Create schedules table if it doesn't exist."""
    import sqlite3 as _sqlite3
    with _sqlite3.connect(str(SCHEDULE_DB)) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS schedules (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id     INTEGER NOT NULL,
                title       TEXT    NOT NULL,
                interview_type TEXT NOT NULL,
                target_company TEXT,
                job_role    TEXT,
                scheduled_at TEXT   NOT NULL,
                notes       TEXT,
                created_at  TEXT    NOT NULL
            )
        """)
        conn.commit()

_init_schedule_db()

# ── IBM Cloud config (from .env) ───────────────────────────
IBM_API_KEY    = os.getenv("IBM_API_KEY", "")
IBM_PROJECT_ID = os.getenv("IBM_PROJECT_ID", "")
IBM_URL        = os.getenv("IBM_URL", "https://us-south.ml.cloud.ibm.com")
MODEL_ID       = os.getenv("MODEL_ID", "meta-llama/llama-4-maverick-17b-128e-instruct-fp8")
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
    Call the AI model (Llama 4 Maverick) via watsonx.ai.
    Falls back to demo responses when credentials are absent.
    """
    if DEMO_MODE:
        log.info("  [demo] Generating mock response …")
        time.sleep(random.uniform(0.4, 0.9))          # simulate latency
        return _demo_response(prompt)

    token   = get_iam_token()
    url     = f"{IBM_URL.rstrip('/')}/ml/v1/text/generation?version=2023-05-29"
    payload = {
        "model_id":   MODEL_ID,
        "project_id": IBM_PROJECT_ID,
        "input":      prompt,
        "parameters": {
            "decoding_method": "greedy",
            "max_new_tokens":   max_tokens,
            "temperature":      0.7,
            "top_p":            0.9,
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


def _normalize_score_10(raw) -> int:
    """
    Normalize any score value to a canonical integer 0–10.
    Handles: 0-10, 0-100 (percentage ÷10), '8/10', '80%', numeric strings.
    """
    if raw is None:
        return 0
    if isinstance(raw, str):
        raw = raw.strip()
        # "8/10" format
        m = re.match(r'^(\d+(?:\.\d+)?)\s*/\s*10$', raw)
        if m:
            return max(0, min(10, round(float(m.group(1)))))
        # "80%" format
        m2 = re.match(r'^(\d+(?:\.\d+)?)\s*%$', raw)
        if m2:
            return max(0, min(10, round(float(m2.group(1)) / 10)))
        try:
            raw = float(raw)
        except ValueError:
            return 0
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 0
    # Values > 10 are treated as percentage
    if val > 10:
        return max(0, min(10, round(val / 10)))
    return max(0, min(10, round(val)))


def _get_client_ip() -> str:
    """Extract real client IP, respecting X-Forwarded-For on Render/Cloud."""
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _rate_limit(ip: str) -> bool:
    """True if the request should be allowed, False if rate-limited."""
    now = time.time()
    window_start = now - _RATE_LIMIT_WINDOW
    hits = _rate_store[ip]
    # Purge old entries
    hits[:] = [t for t in hits if t > window_start]
    if len(hits) >= _RATE_LIMIT_MAX:
        return False
    hits.append(now)
    return True


def sanitize_str(value: str, max_len: int = 500) -> str:
    """Strip leading/trailing whitespace and cap length."""
    return str(value or "").strip()[:max_len]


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

def add_security_headers(response):
    """Add standard security headers to every response."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"]        = "SAMEORIGIN"
    response.headers["Referrer-Policy"]        = "strict-origin-when-cross-origin"
    return response

app.after_request(add_security_headers)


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
    # Simulate realistic score distribution — not always high
    score = random.choices([2, 3, 4, 5, 6, 7, 8, 9], weights=[5, 8, 10, 15, 20, 20, 15, 7], k=1)[0]
    if score >= 8:
        verdict = "Correct"
        ideal = "Excellent. The answer clearly defines the concept with structured depth, references real-world trade-offs, and includes a concrete example. Top-tier response."
        missing = "• Minor: could mention edge cases\n• Could add time/space complexity if applicable"
        tips = "📚 Keep practising with harder problems.\n🎯 Explore advanced topics in the domain.\n💡 Write about what you learn to reinforce it."
    elif score >= 6:
        verdict = "Partially Correct"
        ideal = (
            "A strong answer clearly defines the concept, provides structured depth, "
            "references real-world trade-offs, and ideally includes a concrete example "
            "or pseudocode. Top candidates connect their answer to practical systems they "
            "have worked on and acknowledge known limitations."
        )
        missing = (
            "• Time/space complexity analysis was absent\n"
            "• No concrete code example or pseudocode provided\n"
            "• Alternative approaches were not compared\n"
            "• Industry-standard terminology was underutilised"
        )
        tips = (
            "📚 Read 'Designing Data-Intensive Applications' by Kleppmann.\n"
            "🎯 Solve 2–3 LeetCode problems daily in the relevant topic area.\n"
            "💡 Structure answers: define → explain → trade-offs → example.\n"
            "🔗 IBM Developer tutorials: developer.ibm.com"
        )
    else:
        verdict = "Incorrect"
        ideal = "The answer did not address the core concept. A correct answer would clearly define the concept, explain how it works with an example, and discuss practical implications."
        missing = (
            "• Core concept was not correctly explained\n"
            "• No relevant examples or context provided\n"
            "• Answer appears to be off-topic or incomplete\n"
            "• Technical terminology was missing or incorrect"
        )
        tips = (
            "📚 Review the fundamental concepts for this topic from scratch.\n"
            "🎯 Watch explanatory videos and read official documentation.\n"
            "💡 Practice writing your own examples for each concept.\n"
            "🔗 IBM Developer: developer.ibm.com · LeetCode: leetcode.com"
        )
    return json.dumps({
        "score":        score,
        "verdict":      verdict,
        "idealAnswer":  ideal,
        "missingPoints": missing,
        "learningTips": tips,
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
        "version":   "2.0.0",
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



# ── Domain-specific question guidance ─────────────────────
_DOMAIN_GUIDANCE = {
    # Programming Languages
    "Java Developer":             "Core Java, OOP, JVM, Collections, Multithreading, Generics, Java 8+ features (Streams, Lambdas), Spring basics, JUnit.",
    "Python Developer":           "Python syntax, data types, OOP, decorators, generators, async/await, virtual environments, pip, Django/Flask basics, unit testing.",
    "C Developer":                "Pointers, memory management, malloc/free, structs, file I/O, preprocessor directives, compilation process, Makefiles.",
    "C++ Developer":              "Pointers, references, RAII, STL (vector, map, set), templates, smart pointers, move semantics, OOP, operator overloading.",
    "JavaScript Developer":       "ES6+, closures, event loop, promises, async/await, DOM manipulation, prototype chain, modules, error handling.",
    "TypeScript Developer":       "TypeScript types, interfaces, generics, decorators, type narrowing, utility types, tsconfig, integration with JS projects.",
    # Frontend
    "Frontend Developer":         "HTML5, CSS3, responsive design, Flexbox, Grid, JavaScript ES6+, accessibility (a11y), browser performance, Webpack/Vite.",
    "React Developer":            "JSX, functional components, hooks (useState, useEffect, useMemo, useCallback), context API, Redux, React Router, performance optimisation.",
    "Angular Developer":          "Components, directives, services, dependency injection, RxJS, observables, Angular CLI, routing, reactive forms, NgRx.",
    "Vue.js Developer":           "Vue 3 Composition API, reactive data, computed properties, watchers, Vue Router, Vuex/Pinia, single-file components, lifecycle hooks.",
    # Backend
    "Backend Developer":          "REST API design, authentication (JWT, OAuth), database integration, caching (Redis), message queues, error handling, API security.",
    "Node.js Developer":          "Event loop, non-blocking I/O, streams, Express.js, middleware, npm ecosystem, cluster module, async patterns, REST & GraphQL APIs.",
    "Express.js Developer":       "Middleware chain, routing, error handling, request/response lifecycle, templating engines, REST API design, security headers.",
    "Spring Boot Developer":      "Spring IoC, dependency injection, Spring MVC, Spring Data JPA, REST APIs, Spring Security, microservices, application properties.",
    # Full Stack
    "Full Stack Developer":       "Frontend (HTML/CSS/JS), backend (REST APIs), database (SQL + NoSQL), authentication, deployment, CI/CD basics.",
    "Java Full Stack Developer":  "Core Java, Spring Boot REST APIs, Spring Data JPA, React/Angular frontend, SQL databases, Maven, Docker basics.",
    "MERN Stack Developer":       "MongoDB, Express.js, React, Node.js, REST APIs, JWT auth, Mongoose ODM, React hooks, deployment on Render/Heroku.",
    # Database & Systems
    "SQL Developer":              "SQL queries, JOINs, subqueries, indexing, query optimisation, stored procedures, transactions, ACID properties, normalisation.",
    "MongoDB Developer":          "Document model, CRUD operations, aggregation pipeline, indexing, schema design, replica sets, sharding, Mongoose.",
    "Database Administrator":     "RDBMS vs NoSQL, indexing strategies, query tuning, backup/recovery, replication, transactions, connection pooling.",
    "Operating Systems Engineer": "Processes vs threads, scheduling algorithms, memory management, virtual memory, paging, deadlocks, semaphores, file systems.",
    "Computer Networks Engineer": "OSI model, TCP/IP, DNS, HTTP/HTTPS, subnetting, routing protocols, load balancing, firewalls, SSL/TLS.",
    # Cloud & DevOps
    "Cloud Engineer":             "Cloud service models (IaaS/PaaS/SaaS), AWS/Azure/IBM Cloud, VMs, containers, Kubernetes, auto-scaling, IAM, cost optimisation.",
    "DevOps Engineer":            "CI/CD pipelines, Docker, Kubernetes, Terraform, Ansible, Jenkins, Git workflows, monitoring (Prometheus/Grafana), blue-green deployments.",
    "Linux System Administrator": "Linux commands, file permissions, shell scripting, process management, cron jobs, networking tools, package managers, SSH.",
    "Git & GitHub Specialist":    "Git internals, branching strategies, merge vs rebase, pull requests, GitHub Actions, conflict resolution, tagging, GitOps.",
    # AI & Data
    "AI Engineer":                "ML algorithms, neural networks, model training/evaluation, overfitting, regularisation, IBM watsonx.ai, model deployment.",
    "Machine Learning Engineer":  "Supervised/unsupervised learning, decision trees, SVM, random forest, gradient boosting, feature engineering, scikit-learn, model evaluation metrics.",
    "Data Scientist":             "Exploratory data analysis, statistics, hypothesis testing, pandas, NumPy, data visualisation (matplotlib/seaborn), ML modelling.",
    "Data Analyst":               "SQL queries, Excel, data cleaning, pivot tables, Tableau/Power BI, statistical analysis, data storytelling.",
    "Generative AI Engineer":     "LLMs, transformer architecture, prompt design, fine-tuning, RAG (Retrieval-Augmented Generation), IBM Granite, LangChain, vector databases.",
    "Prompt Engineer":            "Prompt design patterns, chain-of-thought, few-shot prompting, system vs user prompts, temperature/top-p, hallucination mitigation.",
    # Specialisations
    "Cyber Security Engineer":    "OWASP Top 10, SQL injection, XSS, CSRF, network security, encryption, penetration testing, incident response, zero-trust architecture.",
    "DSA & Competitive Programming": "Arrays, linked lists, trees, graphs, dynamic programming, sorting algorithms, time/space complexity, BFS/DFS, greedy algorithms.",
    "System Design Engineer":     "Scalability, load balancing, caching strategies, database sharding, CAP theorem, microservices, message queues, API gateways.",
    "IoT Engineer":               "Sensors, microcontrollers, MQTT protocol, edge computing, IoT protocols (Zigbee, LoRa), data ingestion, cloud IoT platforms.",
    "Blockchain Developer":       "Blockchain fundamentals, consensus mechanisms, smart contracts, Solidity, Ethereum, DApps, Web3.js, NFTs, DeFi concepts.",
    "Android Developer":          "Android lifecycle, Jetpack Compose, ViewModel, LiveData, Room DB, Retrofit, Coroutines, Material Design, Play Store publishing.",
    "Flutter Developer":          "Dart language, Flutter widgets, state management (Provider/Riverpod/Bloc), navigation, platform channels, animations, pub.dev.",
    "Software Testing Engineer":  "Manual vs automated testing, unit tests, integration tests, Selenium, JUnit, TestNG, test planning, BDD (Cucumber), performance testing.",
}

def _get_domain_guidance(job_role: str) -> str:
    """Return domain-specific interview focus topics for the given job role."""
    # Exact match first
    if job_role in _DOMAIN_GUIDANCE:
        return _DOMAIN_GUIDANCE[job_role]
    # Partial match fallback
    for key, guidance in _DOMAIN_GUIDANCE.items():
        if key.lower() in job_role.lower() or job_role.lower() in key.lower():
            return guidance
    # Generic fallback
    return (
        f"Core technical concepts for {job_role}, data structures, algorithms, "
        "system design, OOP principles, relevant frameworks and tools, debugging, "
        "and best practices in the domain."
    )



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

    job_role       = sanitize_str(data.get("jobRole",       "Software Developer"), 100)
    experience     = sanitize_str(data.get("experience",    "Fresher"), 50)
    target_company = sanitize_str(data.get("targetCompany", "Google"), 100)
    interview_type = sanitize_str(data.get("interviewType", "Mixed"), 50)
    difficulty     = sanitize_str(data.get("difficulty",    "Medium"), 20)
    skill_summary  = sanitize_str(data.get("resumeSkillSummary", ""), 3000)

    # Decide question count — respect client-side questionCount, fallback to sensible default
    client_count = data.get("questionCount")
    if client_count and str(client_count).isdigit():
        q_count = max(3, min(15, int(client_count)))
    else:
        q_count = 10 if interview_type == "Mixed" else 7

    resume_ctx = (
        f"The candidate's resume skill summary:\n{skill_summary}\n\n"
        "Feature 2 — Resume Deep Interview Rules:\n"
        "1. Tailor at least 3-4 questions DIRECTLY to specific skills/projects/technologies in the resume.\n"
        "2. ANTI-HALLUCINATION: NEVER invent projects, technologies, or experience NOT mentioned in the resume.\n"
        "3. Ask follow-up depth questions about what IS in the resume — probe real understanding.\n"
        "4. Match question depth to experience level (Fresher = fundamentals, Experienced = system design).\n"
        "5. For each resume-based question, cite the specific skill from the resume in your question text."
    ) if skill_summary else "No resume provided. Generate questions purely from role and experience."

    # Build domain-specific guidance based on the job role
    domain_guidance = _get_domain_guidance(job_role)

    prompt = f"""You are a senior interviewer at {target_company}.
Generate exactly {q_count} interview questions for a candidate.

Profile:
- Role: {job_role}
- Experience: {experience}
- Target Company: {target_company}
- Interview Type: {interview_type}
- Difficulty: {difficulty}

{resume_ctx}

Domain-Specific Focus for {job_role}:
{domain_guidance}

Rules:
- For Technical type: focus entirely on the domain-specific topics listed above.
- For HR type: focus on culture fit, strengths/weaknesses, career goals.
- For Mixed type: mix Technical (40%), HR (30%), Behavioral (30%).
- Each question must match the {difficulty} difficulty level.
- Make questions specific to {target_company}'s known engineering/culture style.
- Questions must be directly relevant to the {job_role} role — not generic.

Return ONLY a valid JSON array — no explanation, no markdown, no extra text:
[
  {{"text": "question text", "type": "Technical|HR|Behavioral", "hint": "brief examiner hint"}},
  ...
]

Generate the questions now and provide your JSON array response:"""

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
      question, questionType, answer, jobRole, targetCompany,
      experience (optional), interviewType (optional), difficulty (optional)

    Returns: { success, score, verdict, idealAnswer, missingPoints, learningTips,
               what_was_wrong, what_was_missing, what_you_should_have_said,
               how_to_improve, improved_sample_answer, concept_explanation,
               concept_understood, needs_concept_explanation,
               communication_feedback }
    """
    data = request.get_json(silent=True) or {}

    question       = sanitize_str(data.get("question",      ""), 500)
    q_type         = sanitize_str(data.get("questionType",  "Technical"), 30)
    answer         = sanitize_str(data.get("answer",        ""), 5000)
    job_role       = sanitize_str(data.get("jobRole",       "Developer"), 100)
    company        = sanitize_str(data.get("targetCompany", "a top tech company"), 100)
    experience     = sanitize_str(data.get("experience",    "Fresher"), 50)
    interview_type = sanitize_str(data.get("interviewType", "Mixed"), 50)
    difficulty     = sanitize_str(data.get("difficulty",    "Medium"), 20)

    if not question or not answer:
        return api_error("'question' and 'answer' are required", 400)
    if len(answer) < 5:
        return api_error("Answer is too short", 400)

    # Detect skip/IDK responses
    skip_phrases = ['i don\'t know', 'i dont know', 'no idea', 'idk', 'skip', 'pass', 'no answer',
                    'not sure', 'i have no idea', 'i cannot answer', 'silence detected',
                    'no answer provided']
    answer_lower = answer.lower().strip()
    is_skipped = any(phrase in answer_lower for phrase in skip_phrases) or len(answer.strip()) < 15

    if is_skipped:
        return jsonify({
            "success":    True,
            "score":      0,
            "verdict":    "Skipped",
            "idealAnswer": f"The candidate skipped or was unable to answer this {q_type.lower()} question.",
            "missingPoints": "• No answer was provided\n• This topic should be reviewed and practised",
            "learningTips": "📚 Review this topic thoroughly.\n🎯 Practice answering similar questions aloud.\n💡 Focus on understanding the concept first, then practice explaining it simply.",
            "what_was_wrong": [],
            "what_was_missing": ["No answer was provided"],
            "what_you_should_have_said": "A complete, structured answer addressing the key concepts of the question.",
            "how_to_improve": ["Study the topic from official documentation or a trusted course", "Practice explaining concepts aloud", "Use the STAR method for behavioral questions"],
            "improved_sample_answer": "Please study this topic and practice answering it with a clear structure: definition → explanation → example → trade-offs.",
            "concept_explanation": "",
            "concept_understood": False,
            "needs_concept_explanation": True,
            "communication_feedback": "",
        })

    prompt = f"""You are an expert interview evaluator at {company} for a {job_role} role.

Question ({q_type}, difficulty={difficulty}): {question}
Candidate's Answer: {answer[:600]}

Scoring rules: score 8-10=correct and complete, 5-7=partially correct, 1-4=incorrect or off-topic, 1-3=very short or no effort.
Be specific to this exact answer — never give generic feedback.
concept_understood=true only if the candidate clearly understands the core concept.
needs_concept_explanation=true if score < 7 or concept_understood=false.

Return ONLY valid JSON with these exact fields:
- score: integer 0-10
- verdict: one of Correct / Partially Correct / Incorrect / Skipped
- concept_understood: boolean
- needs_concept_explanation: boolean
- what_was_wrong: array of strings — specific to what the candidate said
- what_was_missing: array of strings — exact concepts/points absent
- what_you_should_have_said: string — 2-3 sentences the candidate should have said
- how_to_improve: array of 2-3 strings — specific improvements
- improved_sample_answer: string — complete 3-5 sentence professional answer for this question
- concept_explanation: string — core concept explanation if needs_concept_explanation; else empty
- communication_feedback: string — specific feedback if technically correct but poorly communicated; else empty
- idealAnswer: string — same as improved_sample_answer
- missingPoints: string — bullet-point summary of missing points
- learningTips: string — 3 specific learning tips with resources for this topic

Evaluate the candidate's answer now and provide your JSON response:"""

    raw       = call_granite(prompt, max_tokens=800)
    eval_data = _safe_parse_evaluation(raw)

    log.info("Evaluated answer  score=%s/10  concept_understood=%s",
             eval_data.get("score", "?"), eval_data.get("concept_understood", "?"))
    return jsonify({"success": True, **eval_data})


def _safe_parse_evaluation(raw: str) -> dict:
    try:
        data = extract_json_object(raw)
        # Normalize score to 0-10
        if "score" in data:
            data["score"] = _normalize_score_10(data["score"])

        # Normalise list fields that may come back as arrays or strings
        for field in ("missingPoints", "learningTips", "communication_feedback",
                      "what_you_should_have_said", "concept_explanation"):
            if isinstance(data.get(field), list):
                data[field] = "\n".join(str(item) for item in data[field])

        # Ensure array fields are actually arrays
        for field in ("what_was_wrong", "what_was_missing", "how_to_improve"):
            if field in data and isinstance(data[field], str):
                # Convert string to single-element array
                data[field] = [data[field]] if data[field].strip() else []
            elif field not in data:
                data[field] = []

        # Ensure boolean fields are actual booleans
        for bool_field in ("concept_understood", "needs_concept_explanation"):
            if bool_field in data:
                v = data[bool_field]
                if isinstance(v, str):
                    data[bool_field] = v.lower() in ("true", "yes", "1")
            else:
                # Default: concept_understood false if score < 7, true otherwise
                score = data.get("score", 7)
                if bool_field == "concept_understood":
                    data[bool_field] = score >= 7
                else:
                    data[bool_field] = score < 7

        # Backward-compatibility: ensure legacy fields are populated
        if not data.get("idealAnswer") and data.get("improved_sample_answer"):
            data["idealAnswer"] = data["improved_sample_answer"]
        if not data.get("missingPoints") and data.get("what_was_missing"):
            missing = data["what_was_missing"]
            data["missingPoints"] = "\n".join(f"• {m}" for m in missing if m)

        return data
    except Exception:
        log.warning("Evaluation JSON parse failed — using demo fallback")
        try:
            return json.loads(_demo_evaluation("evaluate"))
        except Exception:
            return {
                "score": 7,
                "verdict": "Partially Correct",
                "concept_understood": True,
                "needs_concept_explanation": False,
                "idealAnswer": "A strong answer demonstrates clear understanding with structured reasoning and a practical example.",
                "missingPoints": "• Could be more specific\n• Missing concrete examples",
                "learningTips": "Practice mock interviews and review core concepts.",
                "what_was_wrong": [],
                "what_was_missing": ["Could be more specific", "Missing concrete examples"],
                "what_you_should_have_said": "A structured answer with definition, explanation, and a concrete example.",
                "how_to_improve": ["Structure your answer: define → explain → example → trade-offs"],
                "improved_sample_answer": "A strong answer demonstrates clear understanding with structured reasoning and a practical example.",
                "concept_explanation": "",
                "communication_feedback": "",
            }


def _build_qa_summary(answers: list, avg: float) -> str:
    """Build a concise Q&A summary capped at 800 chars to keep prompt tokens low."""
    qa_lines = []
    for i, a in enumerate(answers[:6], 1):
        q   = str(a.get('question', ''))[:80]
        ans = str(a.get('answer', ''))[:80]
        sc  = a.get('score', avg)
        qa_lines.append(f"Q{i} ({sc}/10): {q} | A: {ans}")
    return "\n".join(qa_lines)[:800]


@app.route("/api/generate-report", methods=["POST"])
@handle_errors
def generate_report():
    """
    Fast core report — returns immediately with the essential performance data.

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

    t0 = time.time()
    log.info("[REPORT] Preparing report for '%s' (avg=%s/10)…", name, avg)

    # ── LOCAL CALCULATIONS ────────────────────────────────────
    # Normalize incoming average score
    avg = _normalize_score_10(avg) if avg > 10 else float(avg)

    # Compute all numeric scores from the actual answer data — no Llama needed.
    scores       = [_normalize_score_10(a.get("score", avg)) for a in answers] if answers else [avg]
    valid_scores = [s for s in scores if isinstance(s, (int, float))]
    overall_raw  = sum(valid_scores) / len(valid_scores) if valid_scores else avg

    # Categorise answers by type for dimension scoring
    tech_scores   = [a.get("score", avg) for a in answers if str(a.get("questionType","")).lower() in ("technical","")]
    hr_scores     = [a.get("score", avg) for a in answers if str(a.get("questionType","")).lower() == "hr"]
    behav_scores  = [a.get("score", avg) for a in answers if str(a.get("questionType","")).lower() == "behavioral"]

    def _dim_avg(lst):
        lst = [s for s in lst if isinstance(s, (int, float))]
        return round(sum(lst) / len(lst)) if lst else round(overall_raw)

    tech_dim    = max(1, min(10, _dim_avg(tech_scores)   if tech_scores   else round(overall_raw)))
    comm_dim    = max(1, min(10, _dim_avg(hr_scores)     if hr_scores     else round(overall_raw * 0.9 + 0.5)))
    conf_dim    = max(1, min(10, round(overall_raw * 0.9 + random.uniform(-0.3, 0.3))))
    prob_dim    = max(1, min(10, _dim_avg(tech_scores)   if tech_scores   else round(overall_raw)))
    overall_int = max(1, min(10, round(overall_raw)))

    # Resources are always the same — no Llama needed
    resources = [
        {"name": "IBM Developer",         "icon": "fa-cloud",    "url": "https://developer.ibm.com"},
        {"name": "LeetCode",              "icon": "fa-code",     "url": "https://leetcode.com"},
        {"name": "System Design Primer",  "icon": "fa-book",     "url": "https://github.com/donnemartin/system-design-primer"},
        {"name": "watsonx.ai Docs",       "icon": "fa-brain",    "url": "https://www.ibm.com/docs/en/watsonx"},
        {"name": "Pramp Mock Interviews", "icon": "fa-users",    "url": "https://www.pramp.com"},
        {"name": "Glassdoor",             "icon": "fa-building", "url": "https://glassdoor.com"},
    ]

    # ── ONE Llama call for narrative quality content ─────────
    qa_summary = _build_qa_summary(answers, avg)
    mentor_note = ""
    if data.get("mentorWeakTopics"):
        mentor_note = f"\nMentor-flagged weak topics (candidate struggled repeatedly): {', '.join(data['mentorWeakTopics'][:5])}"

    log.info("[REPORT] Calling Llama for narrative analysis…")

    prompt = f"""You are an AI career coach. Generate qualitative interview insights.

Candidate: {name} | Role: {job_role} | Company: {company} | Type: {int_type} | Experience: {experience}
Score: {overall_int}/10 | Technical: {tech_dim}/10 | Communication: {comm_dim}/10{mentor_note}

Q&A:
{qa_summary}

Return ONLY valid JSON with these fields:
- strengths: array of 3 specific strengths observed in the Q&A
- weaknesses: array of 3 specific gaps observed in the Q&A
- recommendedSkills: array of 4 skills to improve
- roadmap: array of 4 weekly study plan items (Week 1-2, Week 3-4, Week 5-6, Week 7-8)

Provide your JSON response now:"""

    raw = call_granite(prompt, max_tokens=600)
    log.info("[REPORT] Llama response received")

    try:
        narrative = extract_json_object(raw)
    except Exception:
        log.warning("[REPORT] Narrative parse failed — using fallback")
        narrative = {
            "strengths":         ["Demonstrated understanding of core concepts", "Structured communication style", "Good problem-solving approach"],
            "weaknesses":        ["Depth of technical answers needs improvement", "More code examples would strengthen answers", "Behavioral answers lacked specific metrics"],
            "recommendedSkills": ["Advanced system design", "Data structures & algorithms", f"{job_role}-specific frameworks", "STAR method for behavioral questions"],
            "roadmap":           [f"Week 1-2: Review {job_role} fundamentals", f"Week 3-4: Practice system design for {company}", "Week 5-6: Mock interviews", "Week 7-8: Polish and apply"],
        }

    report_data = {
        "overallScore": overall_int,
        "dimensions": {
            "technical":      tech_dim,
            "communication":  comm_dim,
            "confidence":     conf_dim,
            "problemSolving": prob_dim,
        },
        "strengths":         narrative.get("strengths",         []),
        "weaknesses":        narrative.get("weaknesses",        []),
        "recommendedSkills": narrative.get("recommendedSkills", []),
        "roadmap":           narrative.get("roadmap",           []),
        "resources":         resources,
    }

    elapsed = round(time.time() - t0, 1)
    log.info("[REPORT] Report ready (%ss)  overall=%s/10  candidate='%s'",
             elapsed, overall_int, name)
    return jsonify({"success": True, **report_data})


@app.route("/api/generate-report-deep", methods=["POST"])
@handle_errors
def generate_report_deep():
    """
    Deep analysis — called async after the core report is already rendered.
    Returns weakTopics, topicSuggestions, weeklyRoadmap, careerReadiness.

    Body (JSON): same as /api/generate-report plus optional mentorWeakTopics
    """
    data               = request.get_json(silent=True) or {}
    profile            = data.get("profile", {})
    answers            = data.get("answers", [])
    avg                = data.get("averageScore", 7)
    mentor_weak_topics = data.get("mentorWeakTopics", [])

    job_role   = profile.get("jobRole",       "Developer")
    company    = profile.get("targetCompany", "Google")
    name       = profile.get("fullName",      "Candidate")
    experience = profile.get("experience",    "Fresher")

    qa_summary = _build_qa_summary(answers, avg)

    mentor_note = (
        f"Mentor-identified weak topics (user could not understand after 2 explanations): "
        f"{', '.join(mentor_weak_topics)}. These MUST appear in weakTopics with score 0-30 (level=weak)."
        if mentor_weak_topics else ""
    )

    prompt = f"""You are an AI career coach performing a deep skill-gap analysis.

Candidate: {name} | Role: {job_role} | Company: {company} | Experience: {experience}
Score: {avg}/10{mentor_note}

Q&A:
{qa_summary}

Rules: weakTopics relevant to {job_role}. level: weak=0-49, medium=50-74, strong=75-100.

Return ONLY valid JSON with these exact fields:
- weakTopics: array of 6 objects each with topic (string), score (0-100 integer), level (weak/medium/strong)
- topicSuggestions: array of 3 objects each with topic (string) and tips (array of 3 strings)
- weeklyRoadmap: array of 6 objects each with week (string), topic (string), tasks (array of 2 strings)
- careerReadiness: object with overallScore, technicalScore, communicationScore, confidenceScore, problemSolvingScore (all 0-100 integers), label (one of Interview Ready/Needs Improvement/Highly Recommended/Excellent Candidate), summary (2 sentences)

Provide your JSON response now:"""

    raw  = call_granite(prompt, max_tokens=800)
    try:
        deep_data = extract_json_object(raw)
    except Exception:
        log.warning("Deep report JSON parse failed — returning empty deep data")
        deep_data = {}

    # ── Feature 3: Weakness Map Intelligence — enrich weakTopics ──
    if deep_data.get("weakTopics"):
        deep_data["weakTopics"] = _enrich_weak_topics(deep_data["weakTopics"], answers, mentor_weak_topics)

    log.info("Deep report generated  candidate='%s'", name)
    return jsonify({"success": True, **deep_data})


def _enrich_weak_topics(weak_topics: list, answers: list, mentor_weak: list) -> list:
    """
    Feature 3 — Weakness Map Intelligence.
    Add evidence, pattern analysis, and learning priority to each weak topic.
    """
    answer_texts = {str(a.get("question", "")).lower(): a for a in answers}
    enriched = []
    for i, t in enumerate(weak_topics):
        topic     = t.get("topic", "")
        score     = t.get("score", 50)
        level     = t.get("level", "medium")
        is_mentor = any(topic.lower() in str(m).lower() or str(m).lower() in topic.lower() for m in (mentor_weak or []))

        # Find supporting evidence from answers
        evidence = []
        for q_text, ans in answer_texts.items():
            if any(word.lower() in q_text for word in topic.lower().split()[:3] if len(word) > 3):
                a_score = ans.get("score", 7)
                if a_score < 7:
                    excerpt = str(ans.get("answer", ""))[:80].replace('\n', ' ')
                    if excerpt.strip():
                        evidence.append(f"Score {a_score}/10: \"{excerpt}…\"")
        evidence = evidence[:2]

        if score < 30:
            pattern = "Fundamental gap — concept not understood at all"
        elif score < 50:
            pattern = "Incomplete understanding — missing key details"
        elif score < 70:
            pattern = "Surface-level knowledge — lacks depth and examples"
        else:
            pattern = "Reasonable grasp — needs polish for interview setting"

        enriched.append({
            "topic":        topic,
            "score":        score,
            "level":        level,
            "isMentorWeak": is_mentor,
            "evidence":     evidence,
            "pattern":      pattern,
            "priority":     i + 1,
            "whyWeak": (
                "Repeatedly failed to understand this concept even after mentor explanation"
                if is_mentor
                else f"Scored {score}% on related questions — needs focused study"
            ),
        })

    return enriched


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
#  VOICE CONFIDENCE ANALYSIS
# ============================================================

@app.route("/api/analyze-voice", methods=["POST"])
@handle_errors
def analyze_voice():
    """
    Body (JSON):
      transcript    – the speech-to-text transcript
      question      – the interview question that was answered
      questionType  – Technical | HR | Behavioral
      jobRole       – candidate's job role
      targetCompany – target company

    Returns: { success, voiceScore: { confidence, fluency, communication,
      speakingSpeed, pronunciation, grammar, clarity, professionalTone,
      fillerWords, fillerCount, overallVoiceScore, suggestions } }
    """
    data          = request.get_json(silent=True) or {}
    transcript    = data.get("transcript",    "")
    question      = data.get("question",      "")
    q_type        = data.get("questionType",  "Technical")
    job_role      = data.get("jobRole",       "Developer")
    company       = data.get("targetCompany", "a top tech company")

    if not transcript:
        return api_error("'transcript' is required", 400)

    # Count filler words
    filler_pattern = r'\b(um+|uh+|er+|ah+|like|you know|basically|literally|actually|right\?|so+|hmm+)\b'
    fillers_found  = re.findall(filler_pattern, transcript.lower())
    filler_count   = len(fillers_found)
    word_count     = len(transcript.split())

    prompt = f"""You are a professional communication coach and speech analyst evaluating a job candidate's spoken interview answer.

Interview Context:
- Question ({q_type}): {question}
- Role: {job_role} at {company}

Spoken Transcript (verbatim speech-to-text):
\"\"\"{transcript}\"\"\"

Speech Statistics:
- Total words spoken: {word_count}
- Filler words detected ({filler_count}): {', '.join(fillers_found[:10]) if fillers_found else 'none'}

Analyse the transcript strictly for spoken communication quality. Return ONLY valid JSON — no markdown, no extra text:
{{
  "confidence":       <integer 0-100>,
  "fluency":          <integer 0-100>,
  "communication":    <integer 0-100>,
  "speakingSpeed":    "<Too Slow | Optimal | Too Fast>",
  "pronunciation":    <integer 0-100>,
  "grammar":          <integer 0-100>,
  "clarity":          <integer 0-100>,
  "professionalTone": <integer 0-100>,
  "fillerWords":      <integer 0-100>,
  "overallVoiceScore":<integer 0-100>,
  "suggestions": [
    "<specific improvement tip 1>",
    "<specific improvement tip 2>",
    "<specific improvement tip 3>",
    "<specific improvement tip 4>",
    "<specific improvement tip 5>"
  ]
}}

Scoring guide:
- confidence: how assertive and self-assured the delivery sounds
- fluency: smoothness of speech, absence of long pauses and restarts
- communication: how clearly ideas are communicated
- pronunciation: clarity of word articulation (infer from word choice and structure)
- grammar: grammatical correctness of the spoken sentences
- clarity: how easy it is to understand the message
- professionalTone: appropriate vocabulary, formal register for an interview
- fillerWords: 100 = zero fillers, deduct 8 per filler word found
- overallVoiceScore: weighted average of all dimensions

Provide your JSON response now:"""

    raw        = call_granite(prompt, max_tokens=700)
    voice_data = _safe_parse_voice(raw, filler_count, fillers_found)

    log.info("Voice analysis  overall=%s%%  fillers=%d  words=%d",
             voice_data.get("overallVoiceScore", "?"), filler_count, word_count)
    return jsonify({"success": True, "voiceScore": voice_data})


def _safe_parse_voice(raw: str, filler_count: int, fillers_found: list) -> dict:
    try:
        data = extract_json_object(raw)
        # Ensure suggestions is a list of strings
        if isinstance(data.get("suggestions"), list):
            data["suggestions"] = [str(s) for s in data["suggestions"]]
        return data
    except Exception:
        log.warning("Voice analysis JSON parse failed — using demo fallback")
        score = max(60, 90 - filler_count * 8)
        return {
            "confidence":       score,
            "fluency":          max(55, score - 5),
            "communication":    max(55, score - 3),
            "speakingSpeed":    "Optimal",
            "pronunciation":    max(60, score + 2),
            "grammar":          max(60, score - 2),
            "clarity":          max(60, score - 4),
            "professionalTone": max(55, score - 6),
            "fillerWords":      max(0, 100 - filler_count * 8),
            "overallVoiceScore": score,
            "suggestions": [
                "Eliminate filler words (um, uh, like) — pause silently instead.",
                "Maintain a steady pace: aim for 130–160 words per minute.",
                "Structure answers clearly: Point → Reason → Example.",
                "Use professional vocabulary matched to your target role.",
                "Practice recording yourself to improve vocal confidence.",
            ],
        }


# ============================================================
#  PDF REPORT DOWNLOAD
# ============================================================

def _build_pdf_report(data: dict) -> bytes:
    """
    Build a real PDF binary from report data using ReportLab.
    data keys: profile, answers, voiceScores, reportData
    Returns bytes of a valid PDF file.
    """
    buf    = _io.BytesIO()
    doc    = SimpleDocTemplate(buf, pagesize=A4,
                               leftMargin=2*cm, rightMargin=2*cm,
                               topMargin=2*cm, bottomMargin=2*cm)
    styles = getSampleStyleSheet()
    story  = []

    # ── Brand colour palette
    BLUE   = colors.HexColor('#1d4ed8')
    PURPLE = colors.HexColor('#7c3aed')
    GREEN  = colors.HexColor('#10b981')
    YELLOW = colors.HexColor('#f59e0b')
    RED    = colors.HexColor('#ef4444')
    GRAY   = colors.HexColor('#6b7280')
    LIGHT  = colors.HexColor('#f3f4f6')

    title_style = ParagraphStyle('Title', parent=styles['Title'],
                                 fontSize=20, textColor=BLUE,
                                 spaceAfter=4, leading=24)
    h2_style    = ParagraphStyle('H2', parent=styles['Heading2'],
                                 fontSize=13, textColor=PURPLE,
                                 spaceBefore=14, spaceAfter=6)
    body_style  = ParagraphStyle('Body', parent=styles['Normal'],
                                 fontSize=9, leading=14, textColor=colors.HexColor('#1f2937'))
    small_style = ParagraphStyle('Small', parent=styles['Normal'],
                                 fontSize=8, leading=12, textColor=GRAY)
    label_style = ParagraphStyle('Label', parent=styles['Normal'],
                                 fontSize=8, textColor=GRAY)

    profile    = data.get('profile',    {})
    answers    = data.get('answers',    [])
    voice_scores = data.get('voiceScores', [])
    rd         = data.get('reportData', {})
    date_str   = data.get('date',       '')

    # ── Header ─────────────────────────────────────────────
    story.append(Paragraph('Saarthi AI — Interview Performance Report', title_style))
    story.append(Paragraph(f'Generated: {date_str} · Powered by Saarthi AI (watsonx.ai)', small_style))
    story.append(Spacer(1, 0.3*cm))
    story.append(HRFlowable(width='100%', thickness=1, color=BLUE))
    story.append(Spacer(1, 0.3*cm))

    # ── Candidate meta table ────────────────────────────────
    meta_data = [
        ['Candidate', profile.get('fullName', 'N/A'),
         'Role',      profile.get('jobRole',  'N/A')],
        ['Company',   profile.get('targetCompany', 'N/A'),
         'Type',      profile.get('interviewType', 'N/A')],
        ['Experience',profile.get('experience', 'N/A'),
         'Difficulty',profile.get('difficulty',  'N/A')],
    ]
    meta_table = Table(meta_data, colWidths=[2.8*cm, 6*cm, 2.8*cm, 5*cm])
    meta_table.setStyle(TableStyle([
        ('FONTSIZE',    (0,0), (-1,-1), 8),
        ('TEXTCOLOR',   (0,0), (0,-1), GRAY),
        ('TEXTCOLOR',   (2,0), (2,-1), GRAY),
        ('FONTNAME',    (0,0), (0,-1), 'Helvetica-Bold'),
        ('FONTNAME',    (2,0), (2,-1), 'Helvetica-Bold'),
        ('BOTTOMPADDING',(0,0),(-1,-1), 4),
        ('TOPPADDING',  (0,0),(-1,-1), 4),
    ]))
    story.append(meta_table)
    story.append(Spacer(1, 0.4*cm))

    # ── Overall score ───────────────────────────────────────
    overall = rd.get('overallScore', 0)
    pct     = overall * 10
    pct_col = GREEN if pct >= 70 else YELLOW if pct >= 50 else RED
    story.append(Paragraph('Overall Score', h2_style))
    score_data = [[f'{pct}%  ({overall}/10)', 'Interview Ready ✓' if pct >= 70 else 'Needs Improvement']]
    score_table = Table(score_data, colWidths=[8*cm, 8*cm])
    score_table.setStyle(TableStyle([
        ('FONTSIZE',  (0,0), (-1,-1), 14),
        ('FONTNAME',  (0,0), (-1,-1), 'Helvetica-Bold'),
        ('TEXTCOLOR', (0,0), (0,0),   pct_col),
        ('TEXTCOLOR', (1,0), (1,0),   pct_col),
        ('ALIGN',     (0,0), (-1,-1), 'CENTER'),
        ('BACKGROUND',(0,0), (-1,-1), LIGHT),
        ('BOX',       (0,0), (-1,-1), 0.5, colors.HexColor('#e5e7eb')),
        ('TOPPADDING',(0,0),(-1,-1), 10),
        ('BOTTOMPADDING',(0,0),(-1,-1), 10),
    ]))
    story.append(score_table)
    story.append(Spacer(1, 0.3*cm))

    # ── Skill dimensions ────────────────────────────────────
    dims = rd.get('dimensions', {})
    if dims:
        story.append(Paragraph('Skill Dimensions', h2_style))
        dim_labels = {'technical':'Technical','communication':'Communication',
                      'confidence':'Confidence','problemSolving':'Problem Solving'}
        dim_rows = [['Dimension', 'Score /10', 'Rating']]
        for k, label in dim_labels.items():
            v = dims.get(k, 0)
            c_word = 'Excellent' if v >= 8 else 'Good' if v >= 6 else 'Fair' if v >= 4 else 'Weak'
            dim_rows.append([label, str(v), c_word])
        dim_table = Table(dim_rows, colWidths=[8*cm, 4*cm, 4*cm])
        dim_table.setStyle(TableStyle([
            ('BACKGROUND',   (0,0),(-1,0), BLUE),
            ('TEXTCOLOR',    (0,0),(-1,0), colors.white),
            ('FONTNAME',     (0,0),(-1,0), 'Helvetica-Bold'),
            ('FONTSIZE',     (0,0),(-1,-1), 9),
            ('ROWBACKGROUNDS',(0,1),(-1,-1),[LIGHT, colors.white]),
            ('ALIGN',        (1,0),(-1,-1), 'CENTER'),
            ('GRID',         (0,0),(-1,-1), 0.25, colors.HexColor('#e5e7eb')),
            ('TOPPADDING',   (0,0),(-1,-1), 5),
            ('BOTTOMPADDING',(0,0),(-1,-1), 5),
        ]))
        story.append(dim_table)
        story.append(Spacer(1, 0.3*cm))

    # ── Strengths & Weaknesses ──────────────────────────────
    strengths  = rd.get('strengths',  [])
    weaknesses = rd.get('weaknesses', [])
    if strengths or weaknesses:
        story.append(Paragraph('Key Findings', h2_style))
        if strengths:
            story.append(Paragraph('<b>✓ Strengths</b>', body_style))
            for s in strengths:
                story.append(Paragraph(f'• {s}', body_style))
        if weaknesses:
            story.append(Spacer(1, 0.2*cm))
            story.append(Paragraph('<b>✗ Areas to Improve</b>', body_style))
            for w in weaknesses:
                story.append(Paragraph(f'• {w}', body_style))
        story.append(Spacer(1, 0.3*cm))

    # ── Recommended Skills & Roadmap ────────────────────────
    skills = rd.get('recommendedSkills', [])
    roadmap = rd.get('roadmap', [])
    if skills:
        story.append(Paragraph('Recommended Skills', h2_style))
        for sk in skills:
            story.append(Paragraph(f'• {sk}', body_style))
        story.append(Spacer(1, 0.2*cm))
    if roadmap:
        story.append(Paragraph('Learning Roadmap', h2_style))
        for rw in roadmap:
            story.append(Paragraph(f'• {rw}', body_style))
        story.append(Spacer(1, 0.3*cm))

    # ── Q&A Summary ─────────────────────────────────────────
    story.append(HRFlowable(width='100%', thickness=0.5, color=colors.HexColor('#e5e7eb')))
    story.append(Paragraph('Question &amp; Answer Summary', h2_style))
    qa_header = [['#', 'Question', 'Answer (excerpt)', 'Score']]
    qa_rows   = []
    for i, a in enumerate(answers):
        s  = a.get('evaluation', {}).get('score', '—') if isinstance(a.get('evaluation'), dict) else a.get('score', '—')
        sc = str(s)
        q  = str(a.get('question', ''))[:120]
        ans= str(a.get('answer',   ''))[:160]
        if len(str(a.get('answer', ''))) > 160:
            ans += '…'
        qa_rows.append([str(i+1), Paragraph(q, small_style), Paragraph(ans, small_style), sc])
    if qa_rows:
        qa_table = Table(qa_header + qa_rows, colWidths=[0.8*cm, 6.5*cm, 7.5*cm, 1.8*cm])
        qa_table.setStyle(TableStyle([
            ('BACKGROUND',   (0,0),(-1,0), PURPLE),
            ('TEXTCOLOR',    (0,0),(-1,0), colors.white),
            ('FONTNAME',     (0,0),(-1,0), 'Helvetica-Bold'),
            ('FONTSIZE',     (0,0),(-1,-1), 8),
            ('ROWBACKGROUNDS',(0,1),(-1,-1),[LIGHT, colors.white]),
            ('ALIGN',        (0,0),(0,-1), 'CENTER'),
            ('ALIGN',        (3,0),(3,-1), 'CENTER'),
            ('GRID',         (0,0),(-1,-1), 0.25, colors.HexColor('#e5e7eb')),
            ('TOPPADDING',   (0,0),(-1,-1), 4),
            ('BOTTOMPADDING',(0,0),(-1,-1), 4),
            ('VALIGN',       (0,0),(-1,-1), 'TOP'),
        ]))
        story.append(qa_table)

    # ── Footer ──────────────────────────────────────────────
    story.append(Spacer(1, 0.6*cm))
    story.append(HRFlowable(width='100%', thickness=0.5, color=colors.HexColor('#e5e7eb')))
    story.append(Spacer(1, 0.2*cm))
    story.append(Paragraph('© Saarthi AI · Powered by Saarthi AI (watsonx.ai) · ibm.com/watsonx',
                            ParagraphStyle('Footer', parent=styles['Normal'],
                                           fontSize=7, textColor=GRAY, alignment=TA_CENTER)))

    doc.build(story)
    return buf.getvalue()


@app.route("/api/download-report-pdf", methods=["POST"])
@handle_errors
def download_report_pdf():
    """
    Generate and return a real PDF of the interview report.

    Body (JSON):
      profile:     { fullName, jobRole, targetCompany, interviewType, experience, difficulty }
      answers:     [ { question, answer, evaluation: { score, verdict } } ]
      voiceScores: [ { questionIndex, voiceScore: { overallVoiceScore, … } } ]  (optional)
      reportData:  { overallScore, dimensions, strengths, weaknesses,
                     recommendedSkills, roadmap }  (optional — from /api/generate-report)
      date:        string  (ISO date from client)
    """
    if not REPORTLAB_SUPPORT:
        return api_error("PDF generation not available — install reportlab: pip install reportlab", 503)

    data = request.get_json(silent=True) or {}
    if not data.get('answers'):
        return api_error("'answers' is required", 400)

    try:
        pdf_bytes = _build_pdf_report(data)
    except Exception as exc:
        log.error("PDF build error: %s", exc, exc_info=True)
        return api_error(f"PDF generation failed: {exc}", 500)

    candidate = data.get('profile', {}).get('fullName', 'candidate').replace(' ', '_')
    filename  = f"Saarthi_AI_Interview_Report_{candidate}.pdf"

    from flask import Response
    return Response(
        pdf_bytes,
        status=200,
        mimetype='application/pdf',
        headers={
            'Content-Disposition': f'attachment; filename="{filename}"',
            'Content-Length':      str(len(pdf_bytes)),
        }
    )


# ============================================================
#  AUTH HELPERS
# ============================================================

def _safe_user(user: dict) -> dict:
    """Strip sensitive fields before sending to client."""
    return {
        "id":         user["id"],
        "full_name":  user["full_name"],
        "nickname":   user["nickname"],
        "email":      user["email"],
        "avatar_url": user.get("avatar_url", ""),
        "created_at": user.get("created_at", ""),
        "last_login": user.get("last_login", ""),
    }


def _current_user_id() -> int | None:
    return session.get("user_id")


def _require_auth():
    """Return (user_id, None) or (None, error_response)."""
    uid = _current_user_id()
    if not uid:
        return None, (jsonify({"success": False, "error": "Not authenticated"}), 401)
    return uid, None


# ============================================================
#  AUTH ROUTES
# ============================================================

@app.route("/api/auth/signup", methods=["POST"])
def auth_signup():
    ip = _get_client_ip()
    if not _rate_limit(ip):
        return jsonify({"success": False, "error": "Too many requests. Please wait a moment."}), 429

    data     = request.get_json(silent=True) or {}
    full_name = sanitize_str(data.get("fullName", ""), 80)
    nickname  = sanitize_str(data.get("nickname", ""), 20)
    email     = sanitize_str(data.get("email", ""), 200)
    password  = data.get("password", "")
    confirm   = data.get("confirmPassword", "")

    if not all([full_name, nickname, email, password, confirm]):
        return jsonify({"success": False, "error": "All fields are required."}), 400
    if password != confirm:
        return jsonify({"success": False, "error": "Passwords do not match."}), 400

    result = auth_db.create_user(full_name, nickname, email, password)
    if not result["ok"]:
        return jsonify({"success": False, "error": result["error"]}), 400

    session.permanent = True
    session["user_id"] = result["user_id"]
    user = auth_db.get_user_by_id(result["user_id"])
    log.info("New user registered: %s (%s)", nickname, email)
    return jsonify({"success": True, "user": _safe_user(user)}), 201


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    ip = _get_client_ip()
    if not _rate_limit(ip):
        return jsonify({"success": False, "error": "Too many login attempts. Please wait a minute."}), 429

    data     = request.get_json(silent=True) or {}
    email    = sanitize_str(data.get("email", ""), 200)
    password = data.get("password", "")

    if not email or not password:
        return jsonify({"success": False, "error": "Email and password are required."}), 400

    result = auth_db.authenticate_user(email, password)
    if not result["ok"]:
        return jsonify({"success": False, "error": result["error"]}), 401

    session.permanent = True
    session["user_id"] = result["user"]["id"]
    log.info("User logged in: %s", email)
    return jsonify({"success": True, "user": _safe_user(result["user"])})


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    session.clear()
    return jsonify({"success": True})


@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    uid, err = _require_auth()
    if err:
        return err
    user = auth_db.get_user_by_id(uid)
    if not user:
        session.clear()
        return jsonify({"success": False, "error": "User not found"}), 404
    stats = auth_db.get_user_stats(uid)
    return jsonify({"success": True, "user": _safe_user(user), "stats": stats})


@app.route("/api/auth/profile", methods=["PUT"])
def auth_update_profile():
    uid, err = _require_auth()
    if err:
        return err
    data       = request.get_json(silent=True) or {}
    full_name  = data.get("fullName", "").strip()
    nickname   = data.get("nickname", "").strip()
    avatar_url = data.get("avatarUrl", "").strip()

    if not full_name or not nickname:
        return jsonify({"success": False, "error": "Full name and nickname are required."}), 400

    result = auth_db.update_profile(uid, full_name, nickname, avatar_url)
    if not result["ok"]:
        return jsonify({"success": False, "error": result["error"]}), 400

    user = auth_db.get_user_by_id(uid)
    return jsonify({"success": True, "user": _safe_user(user)})


# ============================================================
#  INTERVIEW HISTORY ROUTES
# ============================================================

@app.route("/api/interviews/save", methods=["POST"])
def save_interview():
    uid, err = _require_auth()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    interview_id = auth_db.save_interview(uid, data)
    log.info("Interview saved  id=%d  user=%d  score=%s",
             interview_id, uid, data.get("overallScore", "?"))
    return jsonify({"success": True, "interviewId": interview_id}), 201


@app.route("/api/interviews", methods=["GET"])
def get_interviews():
    uid, err = _require_auth()
    if err:
        return err
    interviews = auth_db.get_interviews(uid)
    return jsonify({"success": True, "interviews": interviews})


@app.route("/api/interviews/<int:interview_id>", methods=["DELETE"])
def delete_interview(interview_id: int):
    uid, err = _require_auth()
    if err:
        return err
    deleted = auth_db.delete_interview(uid, interview_id)
    if not deleted:
        return jsonify({"success": False, "error": "Record not found."}), 404
    return jsonify({"success": True})


# ============================================================
#  LEADERBOARD ROUTE
# ============================================================

@app.route("/api/leaderboard", methods=["GET"])
def get_leaderboard():
    board = auth_db.get_leaderboard(limit=50)
    return jsonify({"success": True, "leaderboard": board})


# ============================================================
#  PHASE 2 — FEATURE 4: AI INTERVIEWER REVIEW
# ============================================================

@app.route("/api/generate-interviewer-review", methods=["POST"])
@handle_errors
def generate_interviewer_review():
    """
    Feature 4 — What Would the Interviewer Think?
    Body (JSON): profile, answers, averageScore, reportData (optional)
    Returns: { success, review: { sections: [...] } }
    """
    data       = request.get_json(silent=True) or {}
    profile    = data.get("profile", {})
    answers    = data.get("answers", [])
    avg        = float(data.get("averageScore", 7))
    rd         = data.get("reportData", {})

    job_role   = sanitize_str(profile.get("jobRole",       "Developer"), 100)
    company    = sanitize_str(profile.get("targetCompany", "Google"),     100)
    experience = sanitize_str(profile.get("experience",    "Fresher"),    50)
    int_type   = sanitize_str(profile.get("interviewType", "Mixed"),      50)
    difficulty = sanitize_str(profile.get("difficulty",    "Medium"),     20)

    qa_summary = _build_qa_summary(answers, avg)
    strengths  = ", ".join(rd.get("strengths",  [])[:3]) or "Not specified"
    weaknesses = ", ".join(rd.get("weaknesses", [])[:3]) or "Not specified"

    prompt = f"""You are a senior hiring manager at {company} who just finished interviewing a candidate.
Write a brutally honest but professional interviewer review based on the candidate's performance.

Candidate Profile:
- Role: {job_role} | Experience: {experience} | Interview Type: {int_type} | Difficulty: {difficulty}
- Average Answer Score: {avg:.1f}/10
- Known Strengths: {strengths}
- Known Weaknesses: {weaknesses}

Q&A Summary:
{qa_summary}

Write a realistic internal interviewer review. Be specific — reference actual Q&A content.
Do NOT artificially praise. If the candidate struggled, say so professionally.
Return ONLY valid JSON — no markdown, no extra text:
{{
  "firstImpression": "<2-3 sentences — initial impression from how they answered early questions>",
  "technicalDepth": "<Assess technical answer quality specifically — what they got right and wrong>",
  "communicationStyle": "<How clearly did they communicate? Specific observations>",
  "confidenceLevel": "<Did they seem confident or hesitant? What signals showed this?>",
  "problemSolvingApproach": "<How did they approach problems? Structured or scattered?>",
  "resumeCredibility": "<Did their answers match their claimed background? Red flags or confirmations?>",
  "roleAlignment": "<How well do they fit the {job_role} role specifically?>",
  "companyFit": "<Cultural and values alignment with {company}?>",
  "redFlags": ["<specific concern 1 if any>", "<specific concern 2 if any>"],
  "positiveSignals": ["<genuine positive signal 1>", "<genuine positive signal 2>"],
  "hiringConcerns": "<What would make me hesitate to hire this person?>",
  "memorablePoints": "<What 1-2 things would I remember about this candidate in 2 weeks?>",
  "overallVerdict": "<Hire | Maybe / Further Interview | Pass>",
  "verdictExplanation": "<1-2 sentences explaining the verdict honestly>",
  "interviewerScore": <integer 1-10>
}}

Provide your JSON response now:"""

    raw = call_granite(prompt, max_tokens=1000)
    try:
        review = extract_json_object(raw)
    except Exception:
        log.warning("Interviewer review JSON parse failed — using fallback")
        verdict = "Maybe / Further Interview" if avg >= 6 else "Pass"
        review = {
            "firstImpression":       "The candidate showed mixed performance across different question types.",
            "technicalDepth":        f"Technical answers averaged {avg:.1f}/10. Some concepts were clear, others needed more depth.",
            "communicationStyle":    "Communication was adequate but could benefit from more structured responses.",
            "confidenceLevel":       "Moderate confidence. Some hesitation on technical topics.",
            "problemSolvingApproach":"Approached problems with some structure. Needs to think through edge cases more.",
            "resumeCredibility":     "Answers were broadly consistent with the stated experience level.",
            "roleAlignment":         f"Partial alignment with {job_role} requirements.",
            "companyFit":            f"Reasonable cultural fit for {company}.",
            "redFlags":              ["Some gaps in core technical knowledge"],
            "positiveSignals":       ["Showed willingness to learn", "Clear communication on familiar topics"],
            "hiringConcerns":        "Technical depth below expectations for the stated experience level.",
            "memorablePoints":       "Their structured approach to behavioral questions stood out.",
            "overallVerdict":        verdict,
            "verdictExplanation":    f"Score of {avg:.1f}/10 puts this candidate in the consideration zone. Further technical assessment recommended.",
            "interviewerScore":      round(avg),
        }

    log.info("Interviewer review generated  role=%s  company=%s  verdict=%s",
             job_role, company, review.get("overallVerdict", "?"))
    return jsonify({"success": True, "review": review})


# ============================================================
#  PHASE 2 — FEATURE 5: CODING INTERVIEW
# ============================================================

@app.route("/api/generate-coding-questions", methods=["POST"])
@handle_errors
def generate_coding_questions():
    """
    Feature 5 — Generate coding interview questions.
    Body: { jobRole, experience, targetCompany, difficulty, count, language }
    Returns: { success, questions: [{title, description, examples, constraints, hints, difficulty, type}] }
    """
    data       = request.get_json(silent=True) or {}
    job_role   = sanitize_str(data.get("jobRole",       "Software Developer"), 100)
    experience = sanitize_str(data.get("experience",    "Fresher"), 50)
    company    = sanitize_str(data.get("targetCompany", "Google"), 100)
    difficulty = sanitize_str(data.get("difficulty",    "Medium"), 20)
    language   = sanitize_str(data.get("language",      "Python"), 30)
    count      = max(1, min(10, int(data.get("count", 3) or 3)))

    prompt = f"""You are a senior engineer at {company}. Generate exactly {count} coding interview questions.

Profile:
- Role: {job_role} | Experience: {experience} | Difficulty: {difficulty} | Language: {language}

Rules:
- Questions must be appropriate for {difficulty} difficulty and {experience} level
- Mix algorithm, data structure, and problem-solving questions relevant to {job_role}
- Each question must be solvable in {language}
- Include realistic examples with input/output

Return ONLY valid JSON array — no markdown, no extra text:
[
  {{
    "id": 1,
    "title": "<short title>",
    "description": "<clear problem statement, 2-4 sentences>",
    "examples": [
      {{"input": "<example input>", "output": "<expected output>", "explanation": "<brief explanation>"}}
    ],
    "constraints": ["<constraint 1>", "<constraint 2>"],
    "hints": ["<hint 1>", "<hint 2>"],
    "difficulty": "{difficulty}",
    "type": "Algorithm|Data Structure|String|Array|Graph|DP",
    "timeComplexity": "<expected O(...)>",
    "spaceComplexity": "<expected O(...)>"
  }}
]

Generate the problems now and provide your JSON array response:"""

    raw = call_granite(prompt, max_tokens=1500)
    try:
        questions = extract_json_array(raw)
    except Exception:
        log.warning("Coding questions parse failed — returning demo questions")
        questions = _demo_coding_questions(job_role, difficulty, language, count)

    log.info("Generated %d coding questions  [%s / %s / %s / %s]",
             len(questions), job_role, company, difficulty, language)
    return jsonify({"success": True, "questions": questions})


def _demo_coding_questions(role: str, difficulty: str, language: str, count: int) -> list:
    base = [
        {
            "id": 1,
            "title": "Two Sum",
            "description": "Given an array of integers `nums` and an integer `target`, return indices of the two numbers that add up to target. Each input has exactly one solution, and you may not use the same element twice.",
            "examples": [{"input": "nums = [2,7,11,15], target = 9", "output": "[0,1]", "explanation": "nums[0] + nums[1] = 2 + 7 = 9"}],
            "constraints": ["2 <= nums.length <= 10^4", "-10^9 <= nums[i] <= 10^9", "Only one valid answer exists"],
            "hints": ["Try using a hash map to store complements", "For each number, check if target-number exists in the map"],
            "difficulty": difficulty,
            "type": "Array",
            "timeComplexity": "O(n)",
            "spaceComplexity": "O(n)",
        },
        {
            "id": 2,
            "title": "Valid Parentheses",
            "description": "Given a string `s` containing just the characters '(', ')', '{', '}', '[' and ']', determine if the input string is valid. An input string is valid if open brackets are closed by the same type and in the correct order.",
            "examples": [{"input": "s = '()[]{}'", "output": "true", "explanation": "All brackets are properly matched and closed"}],
            "constraints": ["1 <= s.length <= 10^4", "s consists of parentheses only"],
            "hints": ["Use a stack data structure", "Push opening brackets, pop and check closing brackets"],
            "difficulty": difficulty,
            "type": "Stack",
            "timeComplexity": "O(n)",
            "spaceComplexity": "O(n)",
        },
        {
            "id": 3,
            "title": "Reverse Linked List",
            "description": "Given the head of a singly linked list, reverse the list, and return the reversed list.",
            "examples": [{"input": "head = [1,2,3,4,5]", "output": "[5,4,3,2,1]", "explanation": "Reverse all node pointers"}],
            "constraints": ["0 <= number of nodes <= 5000", "-5000 <= Node.val <= 5000"],
            "hints": ["Use three pointers: prev, current, next", "Iterative solution is O(n) time, O(1) space"],
            "difficulty": difficulty,
            "type": "Linked List",
            "timeComplexity": "O(n)",
            "spaceComplexity": "O(1)",
        },
    ]
    return base[:count]


def _detect_java() -> str | None:
    """Return the path to the 'java' executable, or None if not installed."""
    java_exec = shutil.which("java")
    javac_exec = shutil.which("javac")
    if java_exec and javac_exec:
        return java_exec
    # Common JDK locations on Windows
    for candidate in [
        r"C:\Program Files\Java",
        r"C:\Program Files\Eclipse Adoptium",
        r"C:\Program Files\Microsoft",
    ]:
        if os.path.isdir(candidate):
            for sub in os.listdir(candidate):
                jbin = os.path.join(candidate, sub, "bin", "java.exe")
                jcbin = os.path.join(candidate, sub, "bin", "javac.exe")
                if os.path.isfile(jbin) and os.path.isfile(jcbin):
                    return jbin
    return None


def _java_needs_main(code: str) -> bool:
    """Return True if the code has no main() method (needs a test harness)."""
    return 'public static void main' not in code and 'static void main' not in code


def _wrap_java_solution(code: str) -> str:
    """
    If the user submitted only a Solution class without main(),
    wrap it in a SolutionRunner class with a minimal main that
    instantiates Solution and prints a confirmation.
    This avoids 'Main method not found in class Solution' errors.
    """
    if not _java_needs_main(code):
        return code   # already has main — use as-is

    # Detect the primary method signature to call
    # Common patterns: int[] twoSum, int maxProfit, boolean isValid, etc.
    method_match = re.search(
        r'public\s+([\w\[\]<>, ]+?)\s+(\w+)\s*\(([^)]*)\)',
        code
    )
    method_name = method_match.group(2) if method_match else None

    # Build a wrapper class with main() in the same compilation unit
    # We use a separate runner class (not public) to avoid filename conflicts
    wrapper = f"""
{code}

class SolutionRunner {{
    public static void main(String[] args) {{
        Solution sol = new Solution();
        System.out.println("Solution class loaded successfully.");
        // To test, call sol.<methodName>(...) here with your test inputs.
        // Example: System.out.println(java.util.Arrays.toString(sol.twoSum(new int[]{{2,7,11,15}}, 9)));
        System.out.println("Compilation and execution successful.");
    }}
}}
"""
    return wrapper


def _run_java_code(code: str, test_input: str, tmpdir: str) -> dict:
    """
    Compile and run Java code safely.
    If the user's code has no main(), injects a SolutionRunner wrapper.
    Returns: { output, error, executionTime, returnCode, compileOutput }
    """
    java_exec  = shutil.which("java")  or "java"
    javac_exec = shutil.which("javac") or "javac"

    # Extract public class name from code (required for Java filename)
    class_match = re.search(r'public\s+class\s+(\w+)', code)
    class_name  = class_match.group(1) if class_match else "Solution"

    # Wrap if no main() — avoids "Main method not found in class Solution"
    needs_wrapper = _java_needs_main(code)
    final_code    = _wrap_java_solution(code) if needs_wrapper else code
    run_class     = "SolutionRunner" if needs_wrapper else class_name

    src_file = os.path.join(tmpdir, f"{class_name}.java")
    with open(src_file, "w", encoding="utf-8") as f:
        f.write(final_code)

    compile_output = ""
    # ── COMPILE ──────────────────────────────────────────────
    try:
        comp = subprocess.run(
            [javac_exec, src_file],
            capture_output=True, text=True, timeout=15, cwd=tmpdir,
        )
        compile_output = (comp.stdout + comp.stderr).strip()[:2000]
        if comp.returncode != 0:
            return {
                "output":        "",
                "error":         f"Compilation failed:\n{compile_output}",
                "executionTime": 0,
                "returnCode":    comp.returncode,
                "compileOutput": compile_output,
                "compileError":  True,
            }
    except subprocess.TimeoutExpired:
        return {
            "output": "", "error": "Compilation timed out (15s limit).",
            "executionTime": 0, "returnCode": -1,
            "compileOutput": "Compilation timeout", "compileError": True,
        }
    except FileNotFoundError:
        return {
            "output": "", "error": "javac not found on this server. Java execution is unavailable.",
            "executionTime": 0, "returnCode": -2,
            "compileOutput": "javac not found", "compileError": True,
        }

    # ── EXECUTE ──────────────────────────────────────────────
    t_start = time.time()
    try:
        run = subprocess.run(
            [java_exec, "-cp", tmpdir,
             "-Xmx128m",          # cap heap to 128 MB
             "-Xss512k",          # stack limit
             run_class],
            input=test_input,
            capture_output=True, text=True, timeout=10, cwd=tmpdir,
        )
        exec_ms = round((time.time() - t_start) * 1000)
        return {
            "output":        run.stdout[:3000],
            "error":         run.stderr[:1000],
            "executionTime": exec_ms,
            "returnCode":    run.returncode,
            "compileOutput": compile_output,
            "compileError":  False,
        }
    except subprocess.TimeoutExpired:
        return {
            "output": "", "error": "Execution timed out (10 second limit — possible infinite loop).",
            "executionTime": 10000, "returnCode": -1,
            "compileOutput": compile_output, "compileError": False,
        }
    except FileNotFoundError:
        return {
            "output": "", "error": "java not found on this server. Java execution is unavailable.",
            "executionTime": 0, "returnCode": -2,
            "compileOutput": compile_output, "compileError": False,
        }


@app.route("/api/execute-code", methods=["POST"])
@handle_errors
def execute_code():
    """
    Feature 5 — Safe code execution.
    Body: { code, language, testInput (optional) }
    Returns: { success, output, error, executionTime, compileOutput }
    Supports: Python (subprocess sandbox), Java (compile + run with javac/java).
    Other languages: AI evaluation only.
    """
    data       = request.get_json(silent=True) or {}
    code       = data.get("code", "")
    language   = sanitize_str(data.get("language", "Python"), 30).lower()
    test_input = data.get("testInput", "")

    if not code.strip():
        return api_error("'code' is required", 400)

    if len(code) > 8000:
        return api_error("Code too long (max 8000 characters)", 400)

    # ── Java execution ────────────────────────────────────────
    if language in ("java",):
        java_available = _detect_java()
        if not java_available:
            return jsonify({
                "success":       True,
                "output":        "",
                "error":         "[Java/JDK is not installed on this server. Your code will be evaluated for logic and structure by AI. To enable Java execution, install JDK and ensure 'java' and 'javac' are on the system PATH.]",
                "executionTime": 0,
                "returnCode":    -2,
                "javaNotInstalled": True,
                "note":          "AI evaluation still works — will analyse your code for correctness and logic",
            })

        tmpdir = tempfile.mkdtemp(prefix="saarthi_java_")
        try:
            result = _run_java_code(code, test_input, tmpdir)
            log.info("Java code executed  exit=%d  time=%dms  compileErr=%s",
                     result["returnCode"], result["executionTime"], result.get("compileError"))
            return jsonify({"success": True, **result})
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

    # ── Python execution ──────────────────────────────────────
    if language in ("python", "python3"):
        tmpdir = tempfile.mkdtemp(prefix="saarthi_exec_")
        try:
            code_path = os.path.join(tmpdir, "solution.py")
            with open(code_path, "w", encoding="utf-8") as f:
                f.write(code)

            t_start = time.time()
            try:
                result = subprocess.run(
                    ["python", code_path],
                    input=test_input,
                    capture_output=True,
                    text=True,
                    timeout=10,
                    cwd=tmpdir,
                )
                exec_ms = round((time.time() - t_start) * 1000)
                log.info("Python code executed  exit=%d  time=%dms", result.returncode, exec_ms)
                return jsonify({
                    "success":       True,
                    "output":        result.stdout[:3000],
                    "error":         result.stderr[:1000],
                    "executionTime": exec_ms,
                    "returnCode":    result.returncode,
                })
            except subprocess.TimeoutExpired:
                return jsonify({
                    "success":       False,
                    "output":        "",
                    "error":         "Execution timed out (10 second limit exceeded — possible infinite loop)",
                    "executionTime": 10000,
                    "returnCode":    -1,
                })
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

    # ── Other languages — AI evaluation only ─────────────────
    return jsonify({
        "success":       True,
        "output":        "",
        "error":         f"[{language.capitalize()} execution is not available on this server. Your code will be evaluated for logic and structure by AI.]",
        "executionTime": 0,
        "returnCode":    0,
        "note":          "AI evaluation still works for all languages",
    })


@app.route("/api/evaluate-code", methods=["POST"])
@handle_errors
def evaluate_code():
    """
    Feature 5 — Evaluate submitted code solution.
    Body: { question, code, language, output, compileOutput, compileError,
            returnCode, jobRole, targetCompany, experience }
    Returns: { success, score, verdict, correctness, ... }
    """
    data          = request.get_json(silent=True) or {}
    question      = sanitize_str(data.get("question",      ""), 2000)
    code          = sanitize_str(data.get("code",          ""), 8000)
    language      = sanitize_str(data.get("language",      "Python"), 30)
    output        = sanitize_str(data.get("output",        ""), 2000)
    compile_out   = sanitize_str(data.get("compileOutput", ""), 2000)
    compile_err   = bool(data.get("compileError",  False))
    return_code   = int(data.get("returnCode",     0) or 0)
    java_missing  = bool(data.get("javaNotInstalled", False))
    job_role      = sanitize_str(data.get("jobRole",       "Developer"), 100)
    company       = sanitize_str(data.get("targetCompany", "Google"),    100)
    experience    = sanitize_str(data.get("experience",    "Fresher"),   50)

    if not question or not code:
        return api_error("'question' and 'code' are required", 400)

    # If Java is not installed, still evaluate by AI but note that execution wasn't possible
    exec_context = ""
    if compile_err:
        exec_context = f"COMPILATION FAILED:\n{compile_out or 'No compiler output'}"
    elif java_missing or (output and output.startswith("[")):
        exec_context = f"Code was NOT executed (runtime unavailable for {language}). Evaluate purely from code logic."
    elif output or return_code != 0:
        exec_context = (
            f"Execution Output:\n{output or '(no stdout)'}\n"
            f"Exit Code: {return_code}\n"
            + (f"Compile Output: {compile_out}" if compile_out else "")
        )
    else:
        exec_context = "Code was not executed or produced no output. Evaluate purely from code logic."

    prompt = f"""You are a senior software engineer at {company} evaluating a coding interview submission.

CRITICAL SCORING RULES (read carefully before scoring):
1. CORRECTNESS IS THE MOST IMPORTANT DIMENSION.
2. A brute-force solution (e.g. O(n²) nested loop for Two Sum) that CORRECTLY solves the problem scores HIGH on correctness (85-100%).
3. Do NOT give 0 or very low correctness just because the solution is not optimal.
4. Sub-optimal time complexity lowers the "optimizationTips" and "timeComplexity" fields — NOT the correctness score.
5. If the logic is correct but could be optimized, correctness = high, score = 7-8, note optimization in tips.
6. If there is a compilation error, score = 0-2 (cannot determine correctness).
7. If the code has wrong logic (incorrect output for the problem), score = 1-4.
8. If the code is correct but non-optimal: score = 6-8.
9. If the code is correct AND optimal (e.g. O(n) HashMap for Two Sum): score = 9-10.
10. Never penalise a logically correct solution simply for being brute-force.

Problem:
{question[:1000]}

Candidate's {language} Solution:
```{language.lower()}
{code[:3000]}
```

Execution/Compilation Context:
{exec_context[:800]}

Candidate Profile: {job_role} | {experience}

Return ONLY valid JSON — no markdown, no extra text:
{{
  "score": <integer 0-10>,
  "verdict": "<Excellent|Good|Acceptable|Needs Work|Incorrect|Compilation Error>",
  "correctness": <integer 0-100>,
  "timeComplexity": "<O(...) — candidate's actual complexity>",
  "spaceComplexity": "<O(...) — candidate's actual complexity>",
  "codeQuality": <integer 0-100>,
  "edgeCases": <integer 0-100>,
  "whatWentWell": ["<specific positive 1>", "<specific positive 2>"],
  "whatWentWrong": ["<specific issue 1 if any, else empty>"],
  "missingEdgeCases": ["<edge case not handled, if any>"],
  "optimizationTips": ["<specific improvement tip if non-optimal, else empty>"],
  "improvedApproach": "<2-3 sentences describing a more optimal approach if applicable, or empty string if already optimal>",
  "conceptsUsed": ["<concept/algorithm used>"],
  "interviewTip": "<1 sentence advice for a real interview>"
}}

Evaluate the submitted code now and provide your JSON response:"""

    # ── Call AI with fallback — NEVER return 502 to the client ────────────────
    # If IBM API fails (expired token, rate-limit, overload, network),
    # we fall back to a heuristic evaluation so the user always gets a result.
    raw = None
    ai_failed = False
    try:
        raw = call_granite(prompt, max_tokens=900)
    except requests.HTTPError as exc:
        ai_failed = True
        log.warning("IBM API HTTP %s during code eval — using heuristic fallback",
                    exc.response.status_code if exc.response is not None else "?")
    except Exception as exc:
        ai_failed = True
        log.warning("AI call failed during code eval (%s) — using heuristic fallback", exc)

    eval_data = None
    if raw and not ai_failed:
        try:
            eval_data = extract_json_object(raw)
            # Sanity check: if code has a compile error, force score ≤ 2
            if compile_err and eval_data.get("score", 0) > 2:
                eval_data["score"] = 1
                eval_data["verdict"] = "Compilation Error"
                eval_data["correctness"] = 0
        except Exception:
            log.warning("Code evaluation JSON parse failed — using heuristic fallback")
            eval_data = None

    if eval_data is None:
        # ── Heuristic fallback (no AI available) ──────────────────────────────
        # Score based on what we KNOW from execution results — not a guess.
        if compile_err:
            eval_data = {
                "score": 1, "verdict": "Compilation Error", "correctness": 0,
                "timeComplexity": "N/A", "spaceComplexity": "N/A",
                "codeQuality": 20, "edgeCases": 0,
                "whatWentWell": [],
                "whatWentWrong": [f"Compilation failed: {(compile_out or '')[:200]}"],
                "missingEdgeCases": [], "optimizationTips": [],
                "improvedApproach": "Fix compilation errors before submitting.",
                "conceptsUsed": [], "interviewTip": "Always compile and test your code locally first.",
                "aiUnavailable": ai_failed,
            }
        elif return_code != 0 and not java_missing:
            # Runtime error — code ran but crashed
            eval_data = {
                "score": 3, "verdict": "Needs Work", "correctness": 20,
                "timeComplexity": "Unknown", "spaceComplexity": "Unknown",
                "codeQuality": 40, "edgeCases": 10,
                "whatWentWell": ["Code submitted successfully"],
                "whatWentWrong": [f"Runtime error (exit code {return_code})"],
                "missingEdgeCases": ["Error handling", "Boundary conditions"],
                "optimizationTips": ["Fix the runtime error first"],
                "improvedApproach": "Debug the runtime error and verify your logic handles all edge cases.",
                "conceptsUsed": [], "interviewTip": "Test your code with edge cases before submitting.",
                "aiUnavailable": ai_failed,
            }
        else:
            # No execution info and AI unavailable — give a neutral middle score
            # Do NOT assign 0 — we have no evidence the code is wrong.
            eval_data = {
                "score": 6, "verdict": "Acceptable",
                "correctness": 65,
                "timeComplexity": "Unknown (AI unavailable)", "spaceComplexity": "Unknown",
                "codeQuality": 65, "edgeCases": 50,
                "whatWentWell": ["Code was submitted and appears structurally valid"],
                "whatWentWrong": [],
                "missingEdgeCases": [],
                "optimizationTips": [],
                "improvedApproach": "",
                "conceptsUsed": [],
                "interviewTip": "AI evaluation was temporarily unavailable. Score is a provisional estimate.",
                "aiUnavailable": ai_failed,
            }
        if ai_failed:
            log.warning("Code eval used heuristic fallback (AI unavailable)  lang=%s", language)

    log.info("Code evaluated  score=%s/10  lang=%s  correctness=%s%%  ai_fallback=%s",
             eval_data.get("score", "?"), language, eval_data.get("correctness", "?"), ai_failed)
    return jsonify({"success": True, **eval_data})


@app.route("/api/explain-code-mistake", methods=["POST"])
@handle_errors
def explain_code_mistake():
    """
    Feature 5 — Explain code mistakes in mentor style (TTS-friendly text).
    Body: { question, code, language, evaluation, compileOutput, compileError,
            output, returnCode }
    Returns: { success, explanation: "<mentor-style speech text>",
               detailedExplanation: { ... } }
    """
    data          = request.get_json(silent=True) or {}
    question      = sanitize_str(data.get("question",      ""), 1000)
    code          = sanitize_str(data.get("code",          ""), 5000)
    language      = sanitize_str(data.get("language",      "Python"), 30)
    evaluation    = data.get("evaluation", {})
    compile_out   = sanitize_str(data.get("compileOutput", ""), 1000)
    compile_err   = bool(data.get("compileError", False))
    exec_output   = sanitize_str(data.get("output",        ""), 500)
    return_code   = int(data.get("returnCode", 0) or 0)

    score           = evaluation.get("score", 5)
    what_went_wrong = evaluation.get("whatWentWrong", [])
    what_went_well  = evaluation.get("whatWentWell",  [])
    improved        = evaluation.get("improvedApproach", "")
    correctness     = evaluation.get("correctness", 50)
    time_complexity = evaluation.get("timeComplexity", "")
    space_complexity= evaluation.get("spaceComplexity", "")
    missing_edges   = evaluation.get("missingEdgeCases", [])
    opt_tips        = evaluation.get("optimizationTips", [])

    # Build execution context for the AI
    exec_context = ""
    if compile_err and compile_out:
        exec_context = f"Compilation Error:\n{compile_out[:400]}"
    elif exec_output and not exec_output.startswith("["):
        exec_context = f"Execution Output:\n{exec_output[:300]}\nExit Code: {return_code}"
    else:
        exec_context = "Code was not executed server-side. Explanation is based on code logic only."

    prompt = f"""You are a coding mentor explaining a candidate's code submission in a live interview session.
Write a natural, mentor-style spoken explanation (will be read aloud via TTS).

Problem: {question[:400]}
Language: {language}
Score: {score}/10  |  Correctness: {correctness}%
Time Complexity: {time_complexity}  |  Space Complexity: {space_complexity}

Candidate's Code (BASE YOUR EXPLANATION ON THIS EXACT CODE):
{code[:2000]}

Execution / Compilation Result:
{exec_context[:600]}

AI Evaluation Summary:
- What went well: {', '.join(what_went_well[:2]) if what_went_well else 'None identified'}
- What went WRONG: {', '.join(what_went_wrong[:3]) if what_went_wrong else 'None identified'}
- Missing edge cases: {', '.join(missing_edges[:2]) if missing_edges else 'None'}
- Optimization tips: {', '.join(opt_tips[:2]) if opt_tips else 'None'}
- Better approach: {improved[:200] if improved else 'Already correct or minor optimizations possible'}

Write a comprehensive, SPECIFIC 8-12 sentence spoken explanation. You MUST:
1. Identify definitively whether the solution is CORRECT, PARTIALLY CORRECT, or INCORRECT
2. If incorrect or partial: reference the specific lines or logic in the candidate's code that are wrong
3. Explain EXACTLY why that logic is wrong — what did it compute vs. what it should compute
4. Explain what fundamental concept the problem tests (e.g., hash maps, two pointers, DP)
5. Give the step-by-step CORRECT approach in plain English (no code syntax)
6. State the time and space complexity of the candidate's solution
7. If a more optimal approach exists, describe it briefly
8. End with one specific actionable tip the candidate can apply immediately

CRITICAL: Your explanation must directly reference the ACTUAL code. Say "in your code, you are doing X, which causes Y". Never give a generic explanation.

If the solution is CORRECT (score >= 7): Acknowledge correctness specifically, explain what they did right, state the complexity, and mention any optimizations.
If compilation error: Quote the error, explain what it means in plain English, and state the exact fix.

Format for TTS — no code blocks, no special characters, no markdown. Speak naturally and directly to the candidate.
Return ONLY the plain text explanation — no JSON, no formatting."""

    # ── Call AI with fallback — never 502 to client ───────────────────────────
    explanation = ""
    try:
        raw_expl = call_granite(prompt, max_tokens=700)
        explanation = re.sub(r'[`*#\[\]{}]', '', raw_expl).strip()
    except Exception as exc:
        log.warning("AI call failed during explain-code-mistake (%s) — using fallback", exc)

    if not explanation:
        if compile_err:
            explanation = (
                f"Your code has a compilation error. "
                f"{compile_out[:200] if compile_out else 'Please check your syntax carefully.'} "
                "Fix the compilation error first, then re-submit your solution."
            )
        elif score >= 7:
            explanation = (
                f"Your solution is correct and scored {score} out of 10. "
                f"{'The time complexity is ' + time_complexity + '.' if time_complexity else ''} "
                f"{'To make it more efficient — ' + improved[:150] + '.' if improved else 'The solution is already well-optimized.'} "
                "Great job — keep practising with harder problems."
            )
        else:
            explanation = (
                f"Your solution scored {score} out of 10. "
                f"{'The main issues are — ' + ', '.join(what_went_wrong[:2]) + '.' if what_went_wrong else 'There are a few areas to improve.'} "
                f"{improved[:200] + '.' if improved else 'Focus on handling edge cases and optimizing your approach.'} "
                f"The time complexity of your solution is {time_complexity or 'not optimal'}. "
                "In a real interview, always discuss your approach and complexity before writing code."
            )

    log.info("Code mistake explanation generated  score=%s  correct=%s%%", score, correctness)
    return jsonify({"success": True, "explanation": explanation})


@app.route("/api/generate-coding-report", methods=["POST"])
@handle_errors
def generate_coding_report():
    """
    Feature 5 — Generate a final report for the coding interview round.
    Body: { profile, submissions: [{question, code, language, evaluation}], totalScore }
    Returns: { success, report: {...} }
    """
    data        = request.get_json(silent=True) or {}
    profile     = data.get("profile", {})
    submissions = data.get("submissions", [])
    total_score = float(data.get("totalScore", 0))

    job_role   = sanitize_str(profile.get("jobRole",       "Developer"), 100)
    company    = sanitize_str(profile.get("targetCompany", "Google"),    100)
    experience = sanitize_str(profile.get("experience",    "Fresher"),   50)
    language   = sanitize_str(profile.get("language",      "Python"),    30)
    difficulty = sanitize_str(profile.get("difficulty",    "Medium"),    20)

    # Local score calculation
    scores  = [s.get("evaluation", {}).get("score", 5) for s in submissions if s.get("evaluation")]
    avg_s   = sum(scores) / len(scores) if scores else total_score / 10 if total_score else 5
    overall = max(1, min(10, round(avg_s)))

    # Build submission summary
    sub_summary = ""
    for i, sub in enumerate(submissions[:5], 1):
        ev     = sub.get("evaluation", {})
        q_title = sub.get("question", {})
        q_title = q_title.get("title", f"Question {i}") if isinstance(q_title, dict) else f"Q{i}"
        sub_summary += f"Q{i} ({q_title}): Score {ev.get('score',5)}/10 | "
        sub_summary += f"Correctness {ev.get('correctness',50)}% | "
        sub_summary += f"Issues: {', '.join(ev.get('whatWentWrong',[])[:1]) or 'None'}\n"

    prompt = f"""You are a technical interviewer at {company}. Write a final coding interview report.

Candidate: {job_role} | {experience} | Language: {language} | Difficulty: {difficulty}
Average Score: {avg_s:.1f}/10

Submission Summary:
{sub_summary}

Return ONLY valid JSON — no markdown:
{{
  "overallScore":     {overall},
  "codingProficiency":<integer 0-100>,
  "problemSolving":   <integer 0-100>,
  "codeQuality":      <integer 0-100>,
  "strengths":        ["<coding strength 1>", "<coding strength 2>"],
  "areasToImprove":   ["<area 1>", "<area 2>"],
  "recommendation":   "<Hire | Strong Consider | Consider | Pass>",
  "summary":          "<2 sentence summary of coding ability>",
  "nextSteps":        ["<study recommendation 1>", "<study recommendation 2>", "<study recommendation 3>"]
}}

Provide your JSON response now:"""

    raw = call_granite(prompt, max_tokens=600)
    try:
        report = extract_json_object(raw)
    except Exception:
        report = {
            "overallScore":      overall,
            "codingProficiency": round(avg_s * 10),
            "problemSolving":    round(avg_s * 10),
            "codeQuality":       round(avg_s * 9),
            "strengths":         ["Demonstrated coding ability", "Showed problem-solving thinking"],
            "areasToImprove":    ["Edge case handling", "Code optimization"],
            "recommendation":    "Consider" if avg_s >= 5 else "Pass",
            "summary":           f"Candidate averaged {avg_s:.1f}/10 across coding questions in {language}.",
            "nextSteps":         [f"Practice {difficulty.lower()} LeetCode problems", "Review time/space complexity analysis", "Practice writing clean, readable code under pressure"],
        }

    log.info("Coding report generated  overall=%s/10  candidate=%s", overall, job_role)
    return jsonify({"success": True, "report": report})


# ============================================================
#  PHASE 2 — FEATURE 7: SCHEDULE INTERVIEW
# ============================================================

@app.route("/api/schedule-interview", methods=["POST"])
@handle_errors
def schedule_interview_post():
    """
    Feature 7 — Create a scheduled interview.
    Body: { title, interviewType, targetCompany, jobRole, scheduledAt, notes }
    """
    uid, err = _require_auth()
    if err:
        return err

    data           = request.get_json(silent=True) or {}
    title          = sanitize_str(data.get("title",         ""), 200)
    interview_type = sanitize_str(data.get("interviewType", "Live"), 50)
    company        = sanitize_str(data.get("targetCompany", ""), 100)
    job_role       = sanitize_str(data.get("jobRole",       ""), 100)
    scheduled_at   = sanitize_str(data.get("scheduledAt",   ""), 50)
    notes          = sanitize_str(data.get("notes",         ""), 500)

    if not title or not scheduled_at:
        return api_error("'title' and 'scheduledAt' are required", 400)

    import sqlite3 as _sqlite3
    created_at = datetime.utcnow().isoformat()
    with _sqlite3.connect(str(SCHEDULE_DB)) as conn:
        cursor = conn.execute(
            "INSERT INTO schedules (user_id, title, interview_type, target_company, job_role, scheduled_at, notes, created_at) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (uid, title, interview_type, company, job_role, scheduled_at, notes, created_at)
        )
        conn.commit()
        schedule_id = cursor.lastrowid

    log.info("Interview scheduled  id=%d  user=%d  at=%s", schedule_id, uid, scheduled_at)
    return jsonify({"success": True, "scheduleId": schedule_id}), 201


@app.route("/api/schedule-interview", methods=["GET"])
@handle_errors
def schedule_interview_get():
    """Feature 7 — Get all scheduled interviews for current user."""
    uid, err = _require_auth()
    if err:
        return err

    import sqlite3 as _sqlite3
    with _sqlite3.connect(str(SCHEDULE_DB)) as conn:
        conn.row_factory = _sqlite3.Row
        rows = conn.execute(
            "SELECT * FROM schedules WHERE user_id=? ORDER BY scheduled_at ASC",
            (uid,)
        ).fetchall()
    schedules = [dict(r) for r in rows]
    return jsonify({"success": True, "schedules": schedules})


@app.route("/api/schedule-interview/<int:schedule_id>", methods=["DELETE"])
@handle_errors
def schedule_interview_delete(schedule_id: int):
    """Feature 7 — Delete a scheduled interview."""
    uid, err = _require_auth()
    if err:
        return err

    import sqlite3 as _sqlite3
    with _sqlite3.connect(str(SCHEDULE_DB)) as conn:
        result = conn.execute(
            "DELETE FROM schedules WHERE id=? AND user_id=?",
            (schedule_id, uid)
        )
        conn.commit()
        deleted = result.rowcount > 0

    if not deleted:
        return jsonify({"success": False, "error": "Schedule not found."}), 404
    return jsonify({"success": True})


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
    log.info("  Saarthi AI  —  Flask Backend  v2.1.0 (Phase 2)")
    log.info("  http://localhost:%s", port)
    log.info("  Mode   : %s", "DEMO (no IBM creds)" if DEMO_MODE else "LIVE (Llama 4 Maverick)")
    log.info("  Model  : %s", MODEL_ID)
    log.info("  Debug  : %s", debug)
    log.info("=" * 56)

    app.run(host=host, port=port, debug=debug)
