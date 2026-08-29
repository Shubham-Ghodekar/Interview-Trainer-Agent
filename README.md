# Saarthi AI — Your Intelligent AI Interview Mentor

<div align="center">

![Saarthi AI Banner](assets/images/banner-placeholder.png)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![IBM Granite](https://img.shields.io/badge/AI-IBM%20Granite-052FAD?logo=ibm)](https://www.ibm.com/granite)
[![watsonx.ai](https://img.shields.io/badge/Platform-watsonx.ai-8A3FFC?logo=ibm)](https://www.ibm.com/watsonx)
[![IBM Cloud](https://img.shields.io/badge/Cloud-IBM%20Cloud-1261FE?logo=ibm)](https://cloud.ibm.com)

**An AI-powered Interview Trainer that helps students and job seekers prepare for Technical, HR, and Behavioral interviews using IBM Granite AI through IBM Cloud.**

[Live Demo](#) · [Report Bug](#) · [Request Feature](#)

</div>

---

## 📋 Table of Contents

- [Project Overview](#-project-overview)
- [Features](#-features)
- [Tech Stack](#-tech-stack)
- [Screenshots](#-screenshots)
- [Folder Structure](#-folder-structure)
- [Installation](#-installation)
- [IBM Cloud Setup](#-ibm-cloud-setup)
- [IBM Granite Integration](#-ibm-granite-integration)
- [How It Works](#-how-it-works)
- [Configuration](#-configuration)
- [Future Improvements](#-future-improvements)
- [Author](#-author)

---

## 🚀 Project Overview

**Saarthi** (सारथी) means _guide_ or _charioteer_ in Sanskrit — your trusted companion on the journey to landing your dream job.

Saarthi AI is a production-ready, browser-based AI Interview Trainer powered by **IBM Granite AI** via **watsonx.ai**. It delivers:

- 🎯 Personalised interview questions based on your job role, experience, and target company
- 📄 Resume-aware question generation (upload PDF or DOCX)
- 🤖 Real-time AI evaluation after every answer
- 📊 Detailed final performance report with scores, strengths, and a learning roadmap
- 🌙 Premium dark/light mode UI with glassmorphism design

The app is **fully functional in demo mode** (no API key required) and switches seamlessly to **live IBM Granite AI** when credentials are configured.

---

## ✨ Features

| Feature | Description |
|---|---|
| **Resume Upload** | PDF / DOCX analysis — extract skills and generate resume-based questions |
| **Technical Interview** | DSA, System Design, OOP, framework-specific questions |
| **HR Interview** | Situational, strengths/weaknesses, culture-fit questions |
| **Behavioral Interview** | STAR-method leadership, conflict, and adaptability questions |
| **Company-Specific Questions** | Tailored to Google, Microsoft, Amazon, IBM, TCS, Infosys, and more |
| **AI Evaluation** | IBM Granite evaluates answers, provides ideal answers & missing points |
| **4-Dimension Scoring** | Technical Knowledge, Communication, Confidence, Problem Solving |
| **Final Report** | Overall score, strengths, weaknesses, learning roadmap, resources |
| **Interview Verdict** | ✅ Ready for Interview / ⚠ Needs Improvement |
| **Download Report** | Save your performance report as a `.txt` file |
| **Dark / Light Mode** | Premium theme toggle with persistent preference |
| **Responsive Design** | Fully mobile-friendly — practice anywhere, anytime |

---

## 🛠 Tech Stack

### Frontend
| Technology | Purpose |
|---|---|
| HTML5 | Semantic markup, SPA page system |
| CSS3 | Glassmorphism, animations, dark/light mode |
| Vanilla JavaScript (ES6+) | App logic, API integration, interview flow |

### AI / Cloud
| Technology | Purpose |
|---|---|
| **IBM Granite** (`ibm/granite-3-8b-instruct`) | Question generation, answer evaluation, report generation |
| **watsonx.ai** | IBM Cloud AI inference platform |
| **IBM Cloud** | Hosting, IAM authentication, API Gateway |

---

## 📸 Screenshots

> Add screenshots to `assets/images/` after running the app.

| Page | Description |
|---|---|
| Home | Hero, terminal demo, stats, how-it-works |
| Features | 8-feature grid with icons and descriptions |
| Interview Practice | Multi-step form → Q&A session → Final report |
| About | Technology overview and IBM integration details |
| Contact | Contact form and social links |

---

## 📁 Folder Structure

```
saarthi-ai/
├── index.html          # Main SPA — all pages in one file
├── style.css           # Premium stylesheet (1000+ lines)
├── script.js           # Core app logic + IBM Granite integration
├── config.js           # IBM Cloud configuration object
├── env.example         # Environment variable template → copy to .env
├── README.md           # This file
└── assets/
    ├── icons/          # Custom SVG icons (add as needed)
    ├── images/         # Screenshots, banner, OG image
    └── fonts/          # Local font files (optional fallback)
```

---

## 📦 Installation

### Option 1 — Static File (Simplest)

```bash
# 1. Clone the repository
git clone https://github.com/your-username/saarthi-ai.git
cd saarthi-ai

# 2. Open directly in browser
open index.html
# or on Windows:
start index.html
```

The app works immediately in **demo mode** (rich simulated AI responses).

### Option 2 — Local Dev Server (Recommended)

```bash
# Using VS Code Live Server extension
# Right-click index.html → "Open with Live Server"

# OR using Node.js http-server
npx http-server . -p 3000 -o

# OR using Python
python -m http.server 3000
```

Visit `http://localhost:3000`

### Option 3 — IBM Cloud Static Hosting

```bash
# Install IBM Cloud CLI
curl -fsSL https://clis.cloud.ibm.com/install/linux | sh

# Login
ibmcloud login --sso

# Deploy to IBM Cloud Object Storage (static hosting)
ibmcloud cos put-object --bucket saarthi-ai --key index.html --body index.html
```

---

## ☁️ IBM Cloud Setup

### Step 1 — Create IBM Cloud Account
1. Visit [cloud.ibm.com](https://cloud.ibm.com) and sign up for **IBM Cloud Lite** (free)
2. Verify your email address

### Step 2 — Create an API Key
1. Go to **Manage → Access (IAM) → API Keys**
2. Click **Create an IBM Cloud API Key**
3. Name it `saarthi-ai-key`
4. Copy and save the key securely

### Step 3 — Access watsonx.ai
1. Go to **Catalog → AI / Machine Learning → watsonx.ai**
2. Create a **watsonx.ai** service instance (Lite tier is free)
3. Open **[dataplatform.cloud.ibm.com](https://dataplatform.cloud.ibm.com)**
4. Create a new **Project** or use an existing one
5. Copy your **Project ID** from the project settings

### Step 4 — Find Your Region URL
| Region | URL |
|---|---|
| US South (Dallas) — default | `https://us-south.ml.cloud.ibm.com` |
| EU (Frankfurt) | `https://eu-de.ml.cloud.ibm.com` |
| Asia Pacific (Tokyo) | `https://jp-tok.ml.cloud.ibm.com` |

---

## 🤖 IBM Granite Integration

### How It Works
The app calls IBM Granite AI in three phases:

```
1. QUESTION GENERATION
   ┌────────────────────────────────────────────┐
   │ User Profile → buildQuestionPrompt()       │
   │ → callGranite(prompt)                      │
   │ → IBM IAM Token → watsonx.ai /generation   │
   │ → Parse JSON → Render 7–10 questions       │
   └────────────────────────────────────────────┘

2. ANSWER EVALUATION (per question)
   ┌────────────────────────────────────────────┐
   │ Question + Answer → buildEvalPrompt()      │
   │ → callGranite(prompt)                      │
   │ → IBM Granite evaluates answer             │
   │ → Returns: score, idealAnswer, tips        │
   └────────────────────────────────────────────┘

3. FINAL REPORT
   ┌────────────────────────────────────────────┐
   │ All Q&A + scores → buildReportPrompt()     │
   │ → callGranite(prompt)                      │
   │ → Returns: overall score, dimensions,      │
   │   strengths, roadmap, resources            │
   └────────────────────────────────────────────┘
```

### API Call Flow (`script.js → callGranite()`)

```javascript
// Step 1: Get IAM Bearer Token
POST https://iam.cloud.ibm.com/identity/token
  Body: grant_type=...apikey&apikey=YOUR_IBM_API_KEY

// Step 2: Call watsonx.ai Generation Endpoint
POST https://us-south.ml.cloud.ibm.com/ml/v1/text/generation?version=2023-05-29
  Headers: Authorization: Bearer <token>
  Body: { model_id, project_id, input, parameters }
```

### Configuring Credentials

**Option A — Direct in `config.js` (demo/local only):**
```javascript
window.SAARTHI_CONFIG = {
  IBM_API_KEY:    'your-actual-api-key',
  IBM_PROJECT_ID: 'your-project-id',
  IBM_URL:        'https://us-south.ml.cloud.ibm.com',
  MODEL_ID:       'ibm/granite-3-8b-instruct',
};
```

**Option B — Via `.env` (recommended for server deployments):**
```bash
cp env.example .env
# Edit .env with your credentials
```

> ⚠️ **Security Warning:** Never commit API keys to a public GitHub repository. Use environment variables and a backend proxy in production.

---

## ⚙️ Configuration

| Variable | Description | Default |
|---|---|---|
| `IBM_API_KEY` | IBM Cloud API Key | _(required for live AI)_ |
| `IBM_PROJECT_ID` | watsonx.ai Project ID | _(required for live AI)_ |
| `IBM_URL` | watsonx.ai region endpoint | `https://us-south.ml.cloud.ibm.com` |
| `MODEL_ID` | IBM Granite model ID | `ibm/granite-3-8b-instruct` |

---

## 🔮 Future Improvements

| Feature | Priority |
|---|---|
| Voice input / speech-to-text for answers | High |
| PDF report generation (formatted) | High |
| Backend API proxy (Node.js / Express) | High |
| User authentication and session history | Medium |
| Resume OCR parsing (IBM Document Understanding) | Medium |
| Real-time voice interview simulation | Medium |
| Company leaderboard and percentile ranking | Low |
| Multi-language support (IBM Granite multilingual) | Low |
| Integration with LinkedIn job listings | Low |
| Mobile app (React Native / Flutter) | Low |

---

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/voice-input`
3. Commit your changes: `git commit -m 'Add voice input support'`
4. Push to branch: `git push origin feature/voice-input`
5. Open a Pull Request

---

## 📄 License

Distributed under the MIT License. See `LICENSE` for more information.

---

## 👤 Author

**Saarthi AI Team**

Built with ❤️ using IBM Granite AI, watsonx.ai, and IBM Cloud.

| | |
|---|---|
| 🌐 Website | [saarthi-ai.com](#) |
| 📧 Email | hello@saarthi-ai.com |
| 💼 LinkedIn | [linkedin.com/company/saarthi-ai](#) |
| 🐙 GitHub | [github.com/saarthi-ai](#) |

---

<div align="center">

**⭐ If this project helped you, please give it a star!**

*Saarthi AI — Your Intelligent AI Interview Mentor*
*Powered by IBM Granite AI · watsonx.ai · IBM Cloud*

</div>
