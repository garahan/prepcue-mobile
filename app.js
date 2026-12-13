/**
 * PrepCue — 100% Private Mobile PWA
 * - Zero personal CV, zero role notes, zero API keys in source code or server.
 * - All settings & CV live exclusively in this device's localStorage.
 * - Streams directly over HTTPS to Google Gemini API (CORS-enabled).
 * - Built-in pre-flight $10.00 spending guard & optional request cap.
 */

const STORAGE_KEYS = {
  settings: "prepcue_settings_v1",
  usage: "prepcue_usage_v1",
};

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  maxBudgetUsd: 10.0,
  maxRequests: 0,
  silenceSec: 1.2,
  answerStyle: "cues", // "cues" (3-4 crisp bullets) | "full" (spoken practice paragraphs)
  fontSize: 16,
  resume: "",
  role: "",
};

const DEFAULT_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  requests: 0,
  estimatedCostUsd: 0.0,
};

// Conservative padded USD rates per 1M tokens (~15% above list price so cap stops early)
function ratesPerMillion(model) {
  const m = (model || "").toLowerCase();
  if (m.includes("flash-lite")) return [0.35, 2.9];
  if (m.includes("flash")) return [1.75, 10.5];
  return [3.0, 18.0];
}

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { ...fallback };
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return { ...fallback };
  }
}

function saveJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

// --- App State ---
let settings = loadJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
let usage = loadJSON(STORAGE_KEYS.usage, DEFAULT_USAGE);
let history = []; // rolling last 4 turns of clean text (never raw audio)
let turnCount = 0;
let autoMode = true; // 1-tap hands-free by default with smart speaker-context filtering
let isRecording = false;
let isStreaming = false;
let activeAbort = null;
let wakeLock = null;

// Audio engine state
let mediaStream = null;
let mediaRecorder = null;
let recordedChunks = [];
let recStartTime = 0;
let recTimerInterval = null;
let audioCtx = null;
let analyser = null;
let meterRaf = null;
let autoVoiceActive = false;
let autoSpeechStart = 0;
let autoSilenceStart = 0;
let discardNextStop = false;

// --- DOM Elements ---
const $ = (id) => document.getElementById(id);
const statusDot = $("statusDot");
const statusText = $("statusText");
const budgetPill = $("budgetPill");
const meterFill = $("meterFill");
const feed = $("feed");
const welcomeCard = $("welcomeCard");
const setupChecklist = $("setupChecklist");
const openSetupBtn = $("openSetupBtn");
const settingsBtn = $("settingsBtn");
const settingsModal = $("settingsModal");
const modalBackdrop = $("modalBackdrop");
const closeSettingsBtn = $("closeSettingsBtn");
const saveSettingsBtn = $("saveSettingsBtn");
const wipeDataBtn = $("wipeDataBtn");
const resetSpendBtn = $("resetSpendBtn");
const spendSummary = $("spendSummary");

const apiKeyInput = $("apiKeyInput");
const modelSelect = $("modelSelect");
const budgetCapInput = $("budgetCapInput");
const reqCapInput = $("reqCapInput");
const silenceSecInput = $("silenceSecInput");
const resumeInput = $("resumeInput");
const roleInput = $("roleInput");
const resumeFile = $("resumeFile");
const roleFile = $("roleFile");

const styleToggle = $("styleToggle");
const autoToggle = $("autoToggle");
const typeToggle = $("typeToggle");
const fontDown = $("fontDown");
const fontUp = $("fontUp");
const clearBtn = $("clearBtn");
const micBtn = $("micBtn");
const micBtnLabel = $("micBtnLabel");
const recTimer = $("recTimer");
const cancelRecBtn = $("cancelRecBtn");
const textBar = $("textBar");
const textInput = $("textInput");

// --- UI Helpers ---
function setStatus(label, kind = "idle") {
  statusText.textContent = label;
  statusDot.className = `dot ${kind}`;
}

function applyFontSize() {
  document.documentElement.style.setProperty("--font-size", `${settings.fontSize}px`);
}

function updateBudgetUI() {
  const cap = Number(settings.maxBudgetUsd) || 0;
  const spent = Number(usage.estimatedCostUsd) || 0;
  const capLabel = cap > 0 ? `$${cap.toFixed(0)}` : "∞";
  budgetPill.textContent = `$${spent.toFixed(2)} / ${capLabel}`;
  budgetPill.className = "pill budget-pill";
  if (cap > 0 && spent >= cap) {
    budgetPill.classList.add("stop");
  } else if (cap > 0 && spent >= cap * 0.8) {
    budgetPill.classList.add("warn");
  }

  const capStr = cap > 0 ? `$${cap.toFixed(2)}` : "unlimited";
  const reqStr = settings.maxRequests > 0 ? ` / ${settings.maxRequests}` : "";
  spendSummary.textContent = `$${spent.toFixed(4)} / ${capStr} (${usage.requests}${reqStr} reqs)`;
}

function updateStyleToggleUI() {
  if (settings.answerStyle === "cues") {
    styleToggle.textContent = "Cues";
    styleToggle.classList.add("active");
  } else {
    styleToggle.textContent = "Full";
    styleToggle.classList.remove("active");
  }
}

function renderChecklist() {
  const hasKey = Boolean(settings.apiKey.trim());
  const hasResume = Boolean(settings.resume.trim());
  const hasRole = Boolean(settings.role.trim());
  setupChecklist.innerHTML = `
    <div class="check-item ${hasKey ? "ok" : "missing"}">${hasKey ? "✓" : "○"} Gemini API Key (${settings.model})</div>
    <div class="check-item ${hasResume ? "ok" : "missing"}">${hasResume ? "✓" : "○"} Resume loaded locally (${settings.resume.length.toLocaleString()} chars)</div>
    <div class="check-item ${hasRole ? "ok" : "missing"}">${hasRole ? "✓" : "○"} Role & Playbook loaded (${settings.role.length.toLocaleString()} chars)</div>
  `;
}

function syncSettingsModal() {
  apiKeyInput.value = settings.apiKey;
  modelSelect.value = settings.model;
  budgetCapInput.value = settings.maxBudgetUsd;
  reqCapInput.value = settings.maxRequests;
  silenceSecInput.value = settings.silenceSec;
  resumeInput.value = settings.resume;
  roleInput.value = settings.role;
  updateBudgetUI();
}

function openSettings() {
  syncSettingsModal();
  settingsModal.classList.remove("hidden");
}

function closeSettings() {
  settingsModal.classList.add("hidden");
}

// --- Wake Lock (keeps iPhone screen awake while listening) ---
async function acquireWakeLock() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    }
  } catch {
    // Ignore if unavailable or low-power mode blocks wake lock
  }
}

async function releaseWakeLock() {
  try {
    if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (isRecording || autoMode)) {
    acquireWakeLock();
  }
});

// --- Pre-Flight Spending Guard ---
function checkBudgetAllowed(estInputTokens = 4000, maxOutputTokens = 320) {
  const cap = Number(settings.maxBudgetUsd) || 0;
  const reqCap = Number(settings.maxRequests) || 0;
  const [inRate, outRate] = ratesPerMillion(settings.model);
  const projected = (estInputTokens * inRate + maxOutputTokens * outRate) / 1_000_000;

  if (cap > 0 && usage.estimatedCostUsd + projected >= cap) {
    return {
      ok: false,
      reason: `🛑 Budget cap reached ($${usage.estimatedCostUsd.toFixed(4)} / $${cap.toFixed(2)}). Stopped BEFORE sending request to protect your spend.`,
    };
  }
  if (reqCap > 0 && usage.requests >= reqCap) {
    return {
      ok: false,
      reason: `🛑 Request limit reached (${usage.requests} / ${reqCap}). Stopped to protect your quota.`,
    };
  }
  return { ok: true, reason: "" };
}

function recordUsage(inTokens, outTokens) {
  const [inRate, outRate] = ratesPerMillion(settings.model);
  const cost = (Math.max(0, inTokens) * inRate + Math.max(0, outTokens) * outRate) / 1_000_000;
  usage.inputTokens += Math.max(0, inTokens);
  usage.outputTokens += Math.max(0, outTokens);
  usage.requests += 1;
  usage.estimatedCostUsd = Number((usage.estimatedCostUsd + cost).toFixed(6));
  saveJSON(STORAGE_KEYS.usage, usage);
  updateBudgetUI();
}

// --- System Prompt Builder (strictly from on-device CV/role) ---
function buildSystemPrompt() {
  const isCues = settings.answerStyle === "cues";
  const formatRule = isCues
    ? "FORMAT (BULLET CUES): Output 3–4 ultra-concise bullet points (•) of exact facts, numbers, dates, and talking angles so the user can glance in 1 second and speak naturally in their own words. Keep total under 75 words."
    : "FORMAT (PRACTICE ANSWER): Output a natural, conversational spoken answer (1–2 short paragraphs, plain spoken voice, no em-dashes, no robotic clichés).";

  return [
    "You are a concise, private interview preparation assistant grounded strictly in the candidate's own background below.",
    "RULES:",
    "1. SPEAKER SEPARATION (CRITICAL — SINGLE ROOM MIC): The microphone hears BOTH the candidate (the person described in the Resume below) AND the interviewer.",
    "   - If the audio clip is ONLY the candidate speaking (answering a question, describing their own work/projects/dates/skills in first person 'I/my/私は/я', or explaining their own solution), reply ONLY with the single token: IGNORE_SELF",
    "   - If the audio clip is silence, room noise, or a short backchannel ('okay', 'interesting', 'makes sense', 'got it', 'なるほど', 'はい', 'понятно', 'угу'), reply ONLY with the single token: IGNORE",
    "   - If the clip contains BOTH the candidate finishing an answer AND the interviewer asking a new question/follow-up, IGNORE the candidate's words completely — transcribe ONLY the interviewer's question after `Q:` and answer ONLY the interviewer's question.",
    "   - Respond ONLY when the interviewer asks a question, gives a prompt/task/follow-up, or addresses the candidate.",
    "2. LANGUAGE MATCH: Reply in the EXACT language spoken by the interviewer (English -> natural English; Japanese -> crisp business Japanese です・ます調; Russian -> natural Russian).",
    "3. STRICT FACTUAL ACCURACY: Use ONLY dates, metrics, roles, and skills present in the candidate's Resume and Role Playbook below. Never invent names, dates, or claims.",
    "4. ZERO REPETITION: Do not repeat the same resume story across consecutive turns; rotate fresh examples.",
    `5. ${formatRule}`,
    "6. OUTPUT STRUCTURE (when given audio from the interviewer): First line must be `Q: <short transcript of ONLY the interviewer's question>`, second line `---`, followed immediately by your response.",
    "",
    "=== CANDIDATE RESUME (local device) ===",
    settings.resume.trim() || "(No resume added yet — open Settings to paste or import resume.md)",
    "",
    "=== TARGET ROLE & PLAYBOOK (local device) ===",
    settings.role.trim() || "(No role notes added yet)",
  ].join("\n");
}

// --- Turn Card Rendering ---
function createTurnCard(initialQuestion = "Listening...") {
  if (welcomeCard && !welcomeCard.classList.contains("hidden")) {
    welcomeCard.classList.add("hidden");
  }
  turnCount += 1;
  const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const card = document.createElement("article");
  card.className = "turn";
  card.innerHTML = `
    <div class="turn-meta">
      <span>#${turnCount} · ${settings.answerStyle === "cues" ? "Bullet Cues" : "Practice"}</span>
      <span>${now}</span>
    </div>
    <div class="turn-q"></div>
    <div class="turn-a"></div>
  `;
  const qEl = card.querySelector(".turn-q");
  const aEl = card.querySelector(".turn-a");
  qEl.textContent = initialQuestion;
  feed.appendChild(card);
  scrollFeedToBottom();
  return { card, qEl, aEl };
}

function scrollFeedToBottom() {
  feed.scrollTop = feed.scrollHeight;
}

// --- Gemini Direct Streaming (CORS) ---
async function streamGemini({ audioBase64 = null, audioMime = null, textQuestion = null }) {
  if (!settings.apiKey.trim()) {
    openSettings();
    setStatus("Add Gemini API key", "error");
    return;
  }

  const sysPrompt = buildSystemPrompt();
  const estChars =
    sysPrompt.length +
    history.reduce((acc, m) => acc + m.text.length, 0) +
    (textQuestion ? textQuestion.length : 250);
  const estInTokens = Math.ceil(estChars / 3) + (audioBase64 ? 400 : 0);
  const maxOutTokens = settings.answerStyle === "cues" ? 220 : 380;

  const guard = checkBudgetAllowed(estInTokens, maxOutTokens);
  if (!guard.ok) {
    const { qEl, aEl } = createTurnCard("Budget Guard");
    qEl.textContent = "Spend Protection Triggered";
    aEl.textContent = guard.reason;
    aEl.classList.add("stop-msg");
    setStatus("Budget cap reached", "error");
    return;
  }

  // Cancel any in-flight stream cleanly
  if (activeAbort) activeAbort.abort();
  activeAbort = new AbortController();
  isStreaming = true;
  updateMicButtonUI();
  setStatus("Thinking...", "working");

  const { card, qEl, aEl } = createTurnCard(textQuestion ? `Q: ${textQuestion}` : "Analyzing audio...");
  // For audio clips in Auto mode, keep the new card hidden until confirmed NOT IGNORE/IGNORE_SELF
  // so candidate speech or silence NEVER flickers or scrolls the screen.
  let cardRevealed = !audioBase64;
  if (!cardRevealed) {
    card.classList.add("hidden");
  }

  const contents = history.map((m) => ({
    role: m.role,
    parts: [{ text: m.text }],
  }));

  const userParts = [];
  if (audioBase64 && audioMime) {
    userParts.push({ inlineData: { mimeType: audioMime, data: audioBase64 } });
    userParts.push({
      text: "Analyze this live room-mic clip. If it is ONLY the candidate speaking/answering, reply ONLY: IGNORE_SELF. If it is silence/noise/backchannel, reply ONLY: IGNORE. If the interviewer asks a question or follow-up (even after the candidate finishes speaking), output `Q: <only the interviewer's question>`, then `---`, then the response.",
    });
  } else {
    userParts.push({ text: `Interviewer asked:\n${textQuestion}` });
  }
  contents.push({ role: "user", parts: userParts });

  const generationConfig = {
    temperature: settings.answerStyle === "cues" ? 0.55 : 0.7,
    topP: 0.92,
    maxOutputTokens: maxOutTokens,
  };
  // Disable thinking on non-lite Flash models to avoid latency/truncation
  const mLower = settings.model.toLowerCase();
  if (mLower.includes("flash") && !mLower.includes("lite")) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    settings.model
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(settings.apiKey.trim())}`;

  let fullRaw = "";
  let inTokens = 0;
  let outTokens = 0;
  let apiCalled = false;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sysPrompt }] },
        contents,
        generationConfig,
      }),
      signal: activeAbort.signal,
    });
    apiCalled = true;

    if (!resp.ok) {
      card.classList.remove("hidden");
      const errText = await resp.text();
      if (resp.status === 429) {
        aEl.textContent = "🛑 Gemini API free/rate quota reached (429). Wait a moment and retry.";
        aEl.classList.add("stop-msg");
        setStatus("Rate limit (429)", "error");
      } else {
        aEl.textContent = `⚠️ API error (${resp.status}): ${errText.slice(0, 220)}`;
        aEl.classList.add("stop-msg");
        setStatus(`Error ${resp.status}`, "error");
      }
      return;
    }

    setStatus("Streaming...", "working");
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuf = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });

      const lines = sseBuf.split("\n");
      sseBuf = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr || jsonStr === "[DONE]") continue;
        try {
          const data = JSON.parse(jsonStr);
          const meta = data.usageMetadata;
          if (meta) {
            if (meta.promptTokenCount) inTokens = meta.promptTokenCount;
            if (meta.candidatesTokenCount != null) {
              outTokens = meta.candidatesTokenCount + (meta.thoughtsTokenCount || 0);
            }
          }
          const piece = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          if (piece) {
            fullRaw += piece;
            const trimmedStart = fullRaw.trimStart();
            if (!cardRevealed && trimmedStart.length >= 6 && !/^IGNORE/i.test(trimmedStart)) {
              card.classList.remove("hidden");
              cardRevealed = true;
            }
            if (cardRevealed) {
              renderStreamingOutput(fullRaw, Boolean(audioBase64), qEl, aEl, textQuestion);
              scrollFeedToBottom();
            }
          }
        } catch {
          // Skip partial/malformed SSE chunk
        }
      }
    }

    const cleaned = fullRaw.trim();
    if (!cleaned || /^IGNORE(_SELF)?\b/i.test(cleaned)) {
      const wasSelf = /^IGNORE_SELF\b/i.test(cleaned);
      card.remove();
      turnCount = Math.max(0, turnCount - 1);
      if (wasSelf) {
        setStatus(autoMode ? "Listening (skipped your voice)" : "Skipped your voice", autoMode ? "listening" : "idle");
      } else {
        setStatus(autoMode ? "Auto Listening..." : "Ignored silence/noise", autoMode ? "listening" : "idle");
      }
      return;
    }

    if (!cardRevealed) {
      card.classList.remove("hidden");
      cardRevealed = true;
      renderStreamingOutput(fullRaw, Boolean(audioBase64), qEl, aEl, textQuestion);
      scrollFeedToBottom();
    }

    // Extract clean Q + A for compact rolling 4-turn text history
    const parsed = parseStructuredOutput(cleaned, Boolean(audioBase64), textQuestion);
    history.push({ role: "user", text: `Interviewer asked:\n${parsed.q}` });
    history.push({ role: "model", text: parsed.a });
    if (history.length > 8) history = history.slice(-8);

    setStatus(autoMode ? "Auto Listening..." : "Ready", autoMode ? "listening" : "idle");
  } catch (err) {
    if (err.name === "AbortError") {
      if (!cardRevealed) {
        card.remove();
        turnCount = Math.max(0, turnCount - 1);
      }
      setStatus(autoMode ? "Auto Listening..." : "Cancelled", autoMode ? "listening" : "idle");
    } else {
      card.classList.remove("hidden");
      aEl.textContent = `⚠️ Network error: ${err.message}`;
      aEl.classList.add("stop-msg");
      setStatus("Network error", "error");
    }
  } finally {
    if (apiCalled) {
      if (inTokens <= 0) inTokens = estInTokens;
      if (outTokens <= 0 && fullRaw.length > 0) outTokens = Math.ceil(fullRaw.length / 3);
      recordUsage(inTokens, outTokens);
    }
    isStreaming = false;
    activeAbort = null;
    updateMicButtonUI();
  }
}

function parseStructuredOutput(raw, isAudio, textQuestion) {
  if (!isAudio) {
    return { q: textQuestion || "", a: raw.replace(/ — /g, ", ").replace(/—/g, ", ").trim() };
  }
  const sepIdx = raw.indexOf("---");
  if (sepIdx !== -1) {
    const qPart = raw.slice(0, sepIdx).replace(/^Q:\s*/i, "").trim();
    const aPart = raw.slice(sepIdx + 3).replace(/ — /g, ", ").replace(/—/g, ", ").trim();
    return { q: qPart || "(Audio question)", a: aPart };
  }
  return { q: "(Audio question)", a: raw.replace(/ — /g, ", ").replace(/—/g, ", ").trim() };
}

function renderStreamingOutput(raw, isAudio, qEl, aEl, textQuestion) {
  if (/^IGNORE/i.test(raw.trim())) {
    qEl.textContent = "Checking audio...";
    return;
  }
  if (!isAudio) {
    qEl.textContent = `Q: ${textQuestion}`;
    aEl.textContent = raw.replace(/ — /g, ", ").replace(/—/g, ", ");
    return;
  }
  const sepIdx = raw.indexOf("---");
  if (sepIdx !== -1) {
    const qPart = raw.slice(0, sepIdx).replace(/^Q:\s*/i, "").trim();
    const aPart = raw.slice(sepIdx + 3).trimStart().replace(/ — /g, ", ").replace(/—/g, ", ");
    qEl.textContent = qPart ? `Q: ${qPart}` : "Q: (Audio)";
    aEl.textContent = aPart;
  } else {
    const preview = raw.replace(/^Q:\s*/i, "").trim();
    qEl.textContent = preview ? `Q: ${preview}` : "Transcribing...";
  }
}

// --- Audio Capture (iOS Safari MP4 + Desktop WebM) ---
function pickBestMimeType() {
  const candidates = [
    "audio/mp4",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return "";
}

function cleanMimeForGemini(mime) {
  if (!mime) return "audio/mp4";
  return mime.split(";")[0].trim() || "audio/mp4";
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || "");
      const idx = dataUrl.indexOf(",");
      resolve(idx !== -1 ? dataUrl.slice(idx + 1) : dataUrl);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function ensureMicStream() {
  if (mediaStream && mediaStream.active) return mediaStream;
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (Ctx && !audioCtx) {
    audioCtx = new Ctx();
    const src = audioCtx.createMediaStreamSource(mediaStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
  }
  if (audioCtx && audioCtx.state === "suspended") {
    await audioCtx.resume();
  }
  return mediaStream;
}

function stopMicStreamCompletely() {
  if (meterRaf) {
    cancelAnimationFrame(meterRaf);
    meterRaf = null;
  }
  meterFill.style.width = "0%";
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
    analyser = null;
  }
  releaseWakeLock();
}

function startLevelAndAutoMonitor() {
  if (!analyser) return;
  const data = new Uint8Array(analyser.fftSize);

  const tick = () => {
    if (!analyser || (!isRecording && !autoMode)) {
      meterFill.style.width = "0%";
      return;
    }
    analyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / data.length);
    const pct = Math.min(100, Math.round(rms * 420));
    meterFill.style.width = `${pct}%`;

    // Optional Auto-Pause VAD when Auto mode is enabled and recording
    if (autoMode && isRecording && !isStreaming) {
      const now = performance.now();
      const threshold = 0.018;
      if (rms >= threshold) {
        if (!autoVoiceActive) {
          autoVoiceActive = true;
          autoSpeechStart = now;
          setStatus("Voice detected...", "listening");
        }
        autoSilenceStart = 0;
      } else if (autoVoiceActive) {
        if (!autoSilenceStart) autoSilenceStart = now;
        const silenceMs = now - autoSilenceStart;
        const speechMs = autoSilenceStart - autoSpeechStart;
        const neededSilence = (Number(settings.silenceSec) || 1.2) * 1000;
        if (silenceMs >= neededSilence) {
          autoVoiceActive = false;
          autoSilenceStart = 0;
          if (speechMs >= 650) {
            stopAndSendRecording(true);
          } else {
            // Short noise burst -> restart clean recorder quietly
            restartRecorderClean();
          }
        }
      }
      // Cap max clip at 25s during active speech; recycle silent buffer every 18s with ZERO API calls
      if (autoVoiceActive && now - autoSpeechStart > 25_000) {
        autoVoiceActive = false;
        autoSilenceStart = 0;
        stopAndSendRecording();
      } else if (!autoVoiceActive && now - recStartTime > 18_000) {
        restartRecorderClean();
      }
    }

    meterRaf = requestAnimationFrame(tick);
  };
  meterRaf = requestAnimationFrame(tick);
}

function updateRecTimer() {
  const sec = Math.floor((performance.now() - recStartTime) / 1000);
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, "0");
  recTimer.textContent = `${m}:${s}`;
}

function updateMicButtonUI() {
  micBtn.classList.remove("recording", "working");
  if (isStreaming) {
    micBtn.classList.add("working");
    micBtnLabel.textContent = "Streaming...";
    recTimer.classList.add("hidden");
    cancelRecBtn.classList.add("hidden");
    return;
  }
  if (isRecording) {
    micBtn.classList.add("recording");
    micBtnLabel.textContent = autoMode ? "Auto Listening (Tap to Send)" : "Tap to Answer";
    recTimer.classList.remove("hidden");
    cancelRecBtn.classList.remove("hidden");
  } else {
    micBtnLabel.textContent = autoMode ? "Start Auto Listening" : "Tap to Listen";
    recTimer.classList.add("hidden");
    cancelRecBtn.classList.add("hidden");
  }
}

async function startRecording() {
  if (!settings.apiKey.trim()) {
    openSettings();
    setStatus("Add Gemini API key first", "error");
    return;
  }
  try {
    const stream = await ensureMicStream();
    await acquireWakeLock();

    recordedChunks = [];
    discardNextStop = false;
    autoVoiceActive = false;
    autoSpeechStart = 0;
    autoSilenceStart = 0;

    const mimeType = pickBestMimeType();
    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
    };

    mediaRecorder.onstop = async () => {
      const shouldDiscard = discardNextStop;
      const chunks = recordedChunks;
      const usedMime = cleanMimeForGemini(mediaRecorder?.mimeType || mimeType);
      recordedChunks = [];
      isRecording = false;
      clearInterval(recTimerInterval);
      updateMicButtonUI();

      if (shouldDiscard || chunks.length === 0) {
        if (autoMode) {
          startRecording();
        } else {
          setStatus("Ready", "idle");
        }
        return;
      }

      const blob = new Blob(chunks, { type: usedMime });
      if (blob.size < 1800) {
        setStatus("Clip too short", "idle");
        if (autoMode) startRecording();
        return;
      }

      const b64 = await blobToBase64(blob);
      // In hands-free Auto mode, resume listening immediately (~5ms) so rapid follow-ups are never missed
      if (autoMode) {
        await startRecording();
      }
      await streamGemini({ audioBase64: b64, audioMime: usedMime });
    };

    mediaRecorder.start(250);
    isRecording = true;
    recStartTime = performance.now();
    updateRecTimer();
    clearInterval(recTimerInterval);
    recTimerInterval = setInterval(updateRecTimer, 500);
    updateMicButtonUI();
    setStatus(autoMode ? "Auto Listening..." : "Listening...", "listening");
    startLevelAndAutoMonitor();
  } catch (err) {
    setStatus("Mic permission denied", "error");
    alert(`Could not access microphone: ${err.message}\n\nAllow Microphone access in iPhone Settings → Safari.`);
  }
}

function stopAndSendRecording() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    discardNextStop = false;
    mediaRecorder.stop();
  }
}

function cancelRecording() {
  discardNextStop = true;
  if (autoMode) {
    autoMode = false;
    autoToggle.textContent = "Auto: Off";
    autoToggle.classList.remove("auto-on");
  }
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.stop();
  }
  stopMicStreamCompletely();
  setStatus("Ready", "idle");
}

function restartRecorderClean() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    discardNextStop = true;
    mediaRecorder.stop();
  }
}

// --- Event Listeners ---
micBtn.addEventListener("click", () => {
  if (isStreaming) {
    if (activeAbort) activeAbort.abort();
    return;
  }
  if (isRecording) {
    stopAndSendRecording();
  } else {
    startRecording();
  }
});

cancelRecBtn.addEventListener("click", cancelRecording);

styleToggle.addEventListener("click", () => {
  settings.answerStyle = settings.answerStyle === "cues" ? "full" : "cues";
  saveJSON(STORAGE_KEYS.settings, settings);
  updateStyleToggleUI();
});

autoToggle.addEventListener("click", () => {
  autoMode = !autoMode;
  autoToggle.textContent = autoMode ? "Auto: On" : "Auto: Off";
  autoToggle.classList.toggle("auto-on", autoMode);
  if (autoMode && !isRecording && !isStreaming) {
    startRecording();
  } else if (!autoMode && isRecording) {
    discardNextStop = true;
    if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
    stopMicStreamCompletely();
    setStatus("Ready", "idle");
  }
  updateMicButtonUI();
});

typeToggle.addEventListener("click", () => {
  textBar.classList.toggle("hidden");
  typeToggle.classList.toggle("active", !textBar.classList.contains("hidden"));
  if (!textBar.classList.contains("hidden")) textInput.focus();
});

textBar.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = textInput.value.trim();
  if (!q) return;
  textInput.value = "";
  streamGemini({ textQuestion: q });
});

fontDown.addEventListener("click", () => {
  settings.fontSize = Math.max(12, settings.fontSize - 1);
  saveJSON(STORAGE_KEYS.settings, settings);
  applyFontSize();
});

fontUp.addEventListener("click", () => {
  settings.fontSize = Math.min(24, settings.fontSize + 1);
  saveJSON(STORAGE_KEYS.settings, settings);
  applyFontSize();
});

clearBtn.addEventListener("click", () => {
  if (activeAbort) activeAbort.abort();
  history = [];
  turnCount = 0;
  feed.querySelectorAll(".turn").forEach((el) => el.remove());
  welcomeCard.classList.remove("hidden");
  renderChecklist();
  setStatus("Cleared", "idle");
});

settingsBtn.addEventListener("click", openSettings);
budgetPill.addEventListener("click", openSettings);
openSetupBtn.addEventListener("click", openSettings);
closeSettingsBtn.addEventListener("click", closeSettings);
modalBackdrop.addEventListener("click", closeSettings);

resumeFile.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  resumeInput.value = await file.text();
  e.target.value = "";
});

roleFile.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  roleInput.value = await file.text();
  e.target.value = "";
});

saveSettingsBtn.addEventListener("click", () => {
  settings.apiKey = apiKeyInput.value.trim();
  settings.model = modelSelect.value;
  settings.maxBudgetUsd = Math.max(0, parseFloat(budgetCapInput.value) || 0);
  settings.maxRequests = Math.max(0, parseInt(reqCapInput.value, 10) || 0);
  settings.silenceSec = Math.min(3.0, Math.max(0.6, parseFloat(silenceSecInput.value) || 1.2));
  settings.resume = resumeInput.value;
  settings.role = roleInput.value;

  saveJSON(STORAGE_KEYS.settings, settings);
  updateBudgetUI();
  renderChecklist();
  closeSettings();
  setStatus("Settings saved locally", "idle");
});

resetSpendBtn.addEventListener("click", () => {
  if (!confirm("Reset tracked local spend counter to $0.00?")) return;
  usage = { ...DEFAULT_USAGE };
  saveJSON(STORAGE_KEYS.usage, usage);
  updateBudgetUI();
});

wipeDataBtn.addEventListener("click", () => {
  if (!confirm("Delete your CV, role notes, API key, and spend log from this device?")) return;
  localStorage.removeItem(STORAGE_KEYS.settings);
  localStorage.removeItem(STORAGE_KEYS.usage);
  settings = { ...DEFAULT_SETTINGS };
  usage = { ...DEFAULT_USAGE };
  history = [];
  syncSettingsModal();
  renderChecklist();
  setStatus("Local data wiped", "idle");
});

// --- Init ---
applyFontSize();
updateBudgetUI();
updateStyleToggleUI();
renderChecklist();
updateMicButtonUI();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
