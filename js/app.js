// FlowMate 최종 통합 제어 (1~4단계 완료):
// Vision(MediaPipe FACS) + Audio(Web Audio) + 3채널 불일치 + Gemini 2.5 Flash + 자율 능동 개입 + 회복 도구 4종 + Affective Loop
import { AffectiveEngine } from './affectiveEngine.js';
import { VisionSensor } from './vision.js';
import { AudioSensor } from './audio.js';
import {
  GeminiClient,
  analyzeTextSentiment,
  detectIncongruence,
  buildDynamicSystemPrompt
} from './gemini.js';
import {
  SoundscapePlayer,
  BreathGuide,
  BreakTimer,
  EmotionTimeline,
  generateMicroSteps
} from './tools.js';

const engine = new AffectiveEngine();
const gemini = new GeminiClient();
let vision = null;
let audio = null;
let soundscape = null;
let breathGuide = null;
let breakTimer = null;
let timeline = null;

const TONE_LABELS = {
  gentle_probe: '톤: 심층 공감 · 탐색형',
  warm_calm: '톤: 따뜻한 진정 · 위로형',
  concise_focus: '톤: 간결한 몰입 지원',
  encouraging: '톤: 활력 · 성취 응원형'
};

const TOOL_MAP = {
  breathing: { tab: 'breath', label: '🫁 60초 박스 호흡 · 눈 이완 열기' },
  ambient_sound: { tab: 'sound', label: '🌧 힐링 사운드스케이프 열기' },
  task_splitter: { tab: 'split', label: '🧩 5분 과제 분해기 열기' },
  break_timer: { tab: 'pomodoro', label: '⏱ 마이크로 휴식 처방 열기' }
};

const appState = {
  timerRunning: false,
  elapsedSec: 0,
  timerId: null,
  proactiveEnabled: true,
  dwellLimitSec: 8,
  dwellCounterSec: 0,
  snoozeUntil: 0,
  lastProactiveTime: 0,
  pendingProactiveTool: 'breathing',
  simMode: 'live',
  simTimerId: null,
  lastUiUpdate: 0,
  latestSnapshot: engine.getSnapshot(),
  lastTextInfo: { score: 0, label: '입력 대기', isDefensiveOk: false, hits: [] },
  lastIncongruence: {
    isIncongruent: false,
    type: '없음 (Congruent)',
    title: '언어–비언어 정서 일치 (Congruent)',
    reason: '현재 표정과 발화 텍스트의 정서 방향이 조화를 이루고 있습니다.'
  },
  typingStats: { totalKeys: 0, backspaces: 0, friction: 0 },
  uiAutoAdapted: false,
  isSendingChat: false
};

function formatTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function fmtSigned(n) {
  return (n >= 0 ? '+' : '') + n.toFixed(2);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.ws-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });
}

function openRecoveryTool(toolKey) {
  const info = TOOL_MAP[toolKey];
  if (!info) return;
  switchTab('recovery');
  document.querySelectorAll('.tool-tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tool === info.tab);
  });
  document.querySelectorAll('.tool-pane').forEach(p => {
    p.classList.toggle('active', p.id === `tool-${info.tab}`);
  });
  if (breakTimer) breakTimer.adaptToSnapshot(appState.latestSnapshot);
}

function setTheme(themeName) {
  document.documentElement.setAttribute('data-theme', themeName);
  const themeBtn = document.getElementById('themeToggleBtn');
  if (themeBtn) {
    themeBtn.textContent = themeName === 'calm-dark' ? '☀ 페이퍼 모드' : '🌙 저자극 다크';
  }
  engine.drawVAMap(document.getElementById('vaCanvas'));
  if (timeline) timeline.updateTheme();
  if (soundscape && !soundscape.playing) soundscape.drawIdle();
}

function updateLlmModeBadge() {
  const pill = document.getElementById('llmModePill');
  if (!pill) return;
  if (gemini.hasKey()) {
    pill.textContent = 'Gemini 2.5 Flash 실시간 연동';
    pill.className = 'status-pill sage';
  } else {
    pill.textContent = '내장 스마트 데모 모드';
    pill.className = 'status-pill neutral';
  }
}

function updateIncongruenceBanner(inc) {
  appState.lastIncongruence = inc;
  const banner = document.getElementById('incongruenceBanner');
  banner.className = `incongruence-banner ${inc.isIncongruent ? 'mismatch' : 'congruent'}`;
  document.getElementById('incongruenceTitle').textContent = inc.title;
  document.getElementById('incongruenceDesc').textContent = inc.reason;
}

function logAffectiveEvent(label) {
  if (timeline) {
    timeline.recordPoint(appState.latestSnapshot, label);
  }
}

function refreshXaiInspector() {
  const snap = appState.latestSnapshot;
  const taskName = document.getElementById('currentTaskInput')?.value || '';
  const contextPayload = {
    mode: appState.simMode === 'live' ? 'on-device-mediapipe' : `simulation:${appState.simMode}`,
    calibrated: engine.isCalibrated,
    face_emotion: snap.emotionLabel,
    quadrant: snap.quad,
    in_flow_channel: snap.inFlow,
    valence: Number(snap.valence.toFixed(2)),
    arousal: Number(snap.arousal.toFixed(2)),
    facs_au: {
      au1: Number(snap.au1.toFixed(2)),
      au4: Number(snap.au4.toFixed(2)),
      au6: Number(snap.au6.toFixed(2)),
      au12: Number(snap.au12.toFixed(2)),
      au15: Number(snap.au15.toFixed(2)),
      duchenne: Number(snap.duchenne.toFixed(2)),
      is_fake_smile: snap.isFakeSmile,
      fatigue: Number(snap.fatigue.toFixed(2))
    },
    voice_energy_db: snap.voiceEnergy,
    sigh_detected_count: snap.sighCount,
    text_sentiment: appState.lastTextInfo.label,
    typing_friction_pct: Math.round(appState.typingStats.friction * 100),
    is_incongruent: appState.lastIncongruence.isIncongruent,
    incongruence_type: appState.lastIncongruence.type,
    proactive_dwell_sec: `${appState.dwellCounterSec}/${appState.dwellLimitSec}`
  };

  document.getElementById('xaiContextJson').textContent = JSON.stringify(contextPayload, null, 2);
  document.getElementById('xaiPromptPreview').textContent = buildDynamicSystemPrompt({
    taskName,
    snap,
    textInfo: appState.lastTextInfo,
    typingFriction: appState.typingStats.friction,
    incongruence: appState.lastIncongruence
  });
}

// ===== 실시간 정서 스냅샷을 UI 전체에 반영 =====
function renderSnapshot(snap, fps = null) {
  appState.latestSnapshot = snap;
  engine.drawVAMap(document.getElementById('vaCanvas'));

  const now = performance.now();
  if (now - appState.lastUiUpdate < 120) return;
  appState.lastUiUpdate = now;

  // 1. 좌측 스터디 레일 상태 오브
  document.getElementById('railOrb').dataset.quad = snap.quad;
  document.getElementById('railEmotionLabel').textContent = snap.emotionLabel;
  document.getElementById('railQuadLabel').textContent = snap.quadLabel;
  document.getElementById('railVaLabel').textContent =
    `V ${fmtSigned(snap.valence)} / A ${fmtSigned(snap.arousal)}`;

  // 2. 탭 1: FACS AU 미터 & 미소 진정성 배지
  const setMeter = (barId, valId, value) => {
    document.getElementById(barId).style.width = `${Math.min(100, Math.round(value * 100))}%`;
    document.getElementById(valId).textContent = value.toFixed(2);
  };
  setMeter('duchenneBar', 'duchenneVal', snap.duchenne);
  setMeter('au4Bar', 'au4Val', snap.au4);
  setMeter('auSadBar', 'auSadVal', snap.sadComposite);
  setMeter('fatigueBar', 'fatigueVal', snap.fatigue);

  const smileBadge = document.getElementById('smileTypeBadge');
  smileBadge.textContent = snap.smileType;
  smileBadge.className = `status-pill ${snap.smileTone}`;

  const authText = snap.isFakeSmile
    ? '불일치 주의 (입꼬리만 상승)'
    : (snap.isDuchenne ? '진정한 뒤센 미소' : '안정');
  document.getElementById('auSubReadout').textContent =
    `AU6(눈가): ${snap.au6.toFixed(2)} · AU12(입꼬리): ${snap.au12.toFixed(2)} · 미소 진정성: ${authText}`;

  // 3. 탭 1: 2D V-A 수치 카드
  document.getElementById('vaQuadrantName').textContent = snap.quadLabel;
  document.getElementById('vaValenceNum').textContent = fmtSigned(snap.valence);
  document.getElementById('vaArousalNum').textContent = fmtSigned(snap.arousal);
  const flowPill = document.getElementById('vaFlowStatus');
  flowPill.textContent = snap.inFlow ? 'Flow 대역 유지' : 'Flow 이탈 주의';
  flowPill.className = `status-pill ${snap.inFlow ? 'sage' : 'warn'}`;

  if (fps !== null) {
    document.getElementById('fpsBadge').textContent = `${fps} FPS`;
  }

  // 4. 탭 2: 3채널 대조 카드의 안면 채널 반영
  document.getElementById('chFaceVal').textContent =
    `${snap.emotionLabel.split(' ')[0]} (V ${fmtSigned(snap.valence)})`;
  document.getElementById('chFaceDetail').textContent =
    `AU4 ${snap.au4.toFixed(2)} · 뒤센 ${snap.duchenne.toFixed(2)} · ${snap.isFakeSmile ? '억지 미소 의심' : '정상'}`;

  // 5. 탭 3: 적응형 휴식 추천 문구 갱신
  if (breakTimer) breakTimer.adaptToSnapshot(snap);

  // 6. XAI 인스펙터 갱신
  refreshXaiInspector();
}

// ===== 지속 시간(Dwell-Time) 기반 비간섭적 능동 개입 감시 루프 =====
function startAffectiveMonitorLoop() {
  let tickCount = 0;

  setInterval(() => {
    tickCount++;
    const isSensorActive = (vision && vision.running) || appState.simMode !== 'live';
    const snap = appState.latestSnapshot;

    // 2초마다 시계열 타임라인 자동 샘플링 (센서 활성 시)
    if (tickCount % 2 === 0 && isSensorActive && timeline) {
      timeline.recordPoint(snap, '');
    }

    // 능동 개입 조건 확인 (Affective UX 비간섭성·투명성 원칙)
    if (!isSensorActive || !appState.proactiveEnabled) {
      appState.dwellCounterSec = 0;
      return;
    }

    const now = Date.now();
    if (now < appState.snoozeUntil || now - appState.lastProactiveTime < 35000) {
      return;
    }

    const isDistressed =
      snap.quad === 'frustration' ||
      snap.quad === 'burnout' ||
      snap.isFakeSmile ||
      snap.au4 > 0.45;

    if (isDistressed) {
      appState.dwellCounterSec++;
    } else {
      appState.dwellCounterSec = Math.max(0, appState.dwellCounterSec - 1);
    }

    if (appState.dwellCounterSec >= appState.dwellLimitSec) {
      triggerProactiveToast(snap);
      appState.dwellCounterSec = 0;
      appState.lastProactiveTime = now;
    }
  }, 1000);
}

function triggerProactiveToast(snap) {
  const toast = document.getElementById('proactiveToast');
  const reasonEl = document.getElementById('toastReason');
  const msgEl = document.getElementById('toastMsg');
  const acceptBtn = document.getElementById('toastAcceptBtn');

  let reason = `능동 개입 · 부정 정서 ${appState.dwellLimitSec}초 지속 감지`;
  let msg = '잠시 막히는 구간이 있으신가요? 60초 호흡으로 긴장을 낮추거나 과제를 작게 나눠 볼까요?';
  let toolKey = 'breathing';

  if (snap.quad === 'burnout' || snap.fatigue > 0.55) {
    reason = `능동 개입 · 야간 피로·번아웃(${Math.round(snap.fatigue * 100)}%) ${appState.dwellLimitSec}초 지속`;
    msg = '눈 피로와 무기력 신호가 계속 누적되고 있어요. 효율이 떨어지기 전에 3~5분만 눈을 쉬며 짧게 재충전해 볼까요?';
    toolKey = 'break_timer';
  } else if (snap.isFakeSmile) {
    reason = `능동 개입 · 억지 미소(AU6 결여) 및 긴장 지속 감지`;
    msg = '애써 미소를 유지하고 계시지만 눈가 피로와 긴장이 읽혀요. 빗소리 사운드로 호흡을 가볍게 환기해 보시겠어요?';
    toolKey = 'ambient_sound';
  } else {
    reason = `능동 개입 · 미간 긴장(AU4 ${snap.au4.toFixed(2)}) · 고각성 ${appState.dwellLimitSec}초 지속`;
    msg = '코딩이나 과제에서 계속 막히는 구간이 있나요? 60초 박스 호흡으로 심박을 낮추거나 문제를 3단계로 쪼개 드릴게요.';
    toolKey = 'breathing';
  }

  appState.pendingProactiveTool = toolKey;
  reasonEl.textContent = reason;
  msgEl.textContent = msg;
  acceptBtn.textContent = TOOL_MAP[toolKey].label.replace(/^.\s/, '');
  toast.classList.add('show');

  // 점진적 저자극 다크 전환 (Affective UX 점진성)
  if (document.documentElement.getAttribute('data-theme') !== 'calm-dark') {
    setTheme('calm-dark');
    appState.uiAutoAdapted = true;
  }

  document.getElementById('xaiLastInsight').textContent =
    `${reason} → 비간섭적 자율 개입 토스트를 표시하고 ${toolKey} 도구를 제안했습니다.`;
  logAffectiveEvent('🔔 자율 개입');
}

// ===== 채팅 말풍선 추가 =====
function appendChatMessage({ role, meta, text, insight = '', recommendedTool = 'none' }) {
  const log = document.getElementById('chatLog');
  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  let ctaHtml = '';
  if (role === 'ai' && recommendedTool && TOOL_MAP[recommendedTool]) {
    const t = TOOL_MAP[recommendedTool];
    ctaHtml = `
      <div class="msg-tool-cta">
        <span>추천 정서 회복 도구</span>
        <button class="btn btn-primary btn-sm" type="button" data-open-tool="${recommendedTool}">${t.label}</button>
      </div>
    `;
  }

  const insightHtml = insight
    ? `<div style="margin-top:6px;font-size:11.5px;color:var(--muted);">🔍 판단 근거: ${escapeHtml(insight)}</div>`
    : '';

  row.innerHTML = `
    <div class="msg-avatar">${role === 'ai' ? 'FM' : '나'}</div>
    <div class="msg-bubble">
      <div class="msg-meta">${escapeHtml(meta)}</div>
      <p>${escapeHtml(text)}</p>
      ${insightHtml}
      ${ctaHtml}
    </div>
  `;

  const ctaBtn = row.querySelector('[data-open-tool]');
  if (ctaBtn) {
    ctaBtn.addEventListener('click', () => openRecoveryTool(ctaBtn.dataset.openTool));
  }

  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
  return row;
}

// ===== 챗봇 메시지 전송 및 불일치 분석 =====
async function handleSendChat(overrideText = null) {
  if (appState.isSendingChat) return;
  const input = document.getElementById('chatInput');
  const userText = (overrideText !== null ? overrideText : input.value).trim();
  if (!userText) return;

  appState.isSendingChat = true;
  if (overrideText === null) input.value = '';

  const snap = appState.latestSnapshot;
  const textInfo = analyzeTextSentiment(userText);
  appState.lastTextInfo = textInfo;

  document.getElementById('chTextVal').textContent = `${textInfo.label} (${fmtSigned(textInfo.score)})`;

  const incongruence = detectIncongruence(snap, textInfo, appState.typingStats.friction);
  updateIncongruenceBanner(incongruence);

  const userMeta = `나 · 표정 ${snap.emotionLabel.split(' ')[0]} (V ${fmtSigned(snap.valence)}, AU4 ${snap.au4.toFixed(2)})${incongruence.isIncongruent ? ' · ⚡불일치 감지' : ''}`;
  appendChatMessage({ role: 'user', meta: userMeta, text: userText });

  logAffectiveEvent(incongruence.isIncongruent ? `⚡ ${incongruence.type.split(' ')[0]}` : '💬 대화');

  const pendingRow = appendChatMessage({
    role: 'ai',
    meta: gemini.hasKey() ? 'FlowMate · Gemini 2.5 Flash 분석 중...' : 'FlowMate · 정서 컨텍스트 분석 중...',
    text: '표정과 발화 문맥을 함께 살피고 있어요...'
  });

  const taskName = document.getElementById('currentTaskInput').value;
  const result = await gemini.sendMessage({
    userText,
    context: {
      taskName,
      snap,
      textInfo,
      typingFriction: appState.typingStats.friction,
      incongruence
    }
  });

  pendingRow.remove();

  const toneLabel = TONE_LABELS[result.tone] || TONE_LABELS.warm_calm;
  const toneBadge = document.getElementById('aiToneBadge');
  toneBadge.textContent = toneLabel;
  toneBadge.className = `status-pill ${result.tone === 'gentle_probe' ? 'warn' : 'sage'}`;

  const sourceTag = result.source === 'gemini'
    ? 'Gemini 2.5 Flash'
    : (result.source === 'fallback' ? '스마트 데모 폴백(API 오류)' : '스마트 데모');

  appendChatMessage({
    role: 'ai',
    meta: `FlowMate · ${toneLabel.replace('톤: ', '')} · ${sourceTag}`,
    text: result.empathy_reply,
    insight: result.detected_insight,
    recommendedTool: result.recommended_tool
  });

  document.getElementById('xaiLastInsight').textContent =
    `${result.detected_insight}${result.errorNote ? ` (참고: API 호출 오류로 데모 엔진 전환 — ${result.errorNote})` : ''}`;

  if (result.suggested_ui_mode === 'calm_dim' && document.documentElement.getAttribute('data-theme') !== 'calm-dark') {
    setTheme('calm-dark');
    appState.uiAutoAdapted = true;
  }

  appState.typingStats = { totalKeys: 0, backspaces: 0, friction: 0 };
  document.getElementById('typingFrictionBadge').textContent = '백스페이스 수정 빈도: 안정';
  refreshXaiInspector();

  appState.isSendingChat = false;
}

// ===== 시뮬레이션 루프 제어 =====
function stopSimulation() {
  if (appState.simTimerId) {
    clearInterval(appState.simTimerId);
    appState.simTimerId = null;
  }
}

function startSimulation(mode) {
  stopSimulation();
  if (vision && vision.running) {
    vision.stop();
    document.getElementById('startCamBtn').textContent = '📷 웹캠 시작';
  }
  document.getElementById('camPlaceholder').classList.add('hidden');
  document.getElementById('camStatusBadge').textContent = `시뮬레이션 (${mode})`;
  document.getElementById('fpsBadge').textContent = 'SIM 15 FPS';

  const applyOnce = () => {
    const rawAU = engine.getSimulatedRawAU(mode, performance.now() / 1000);
    vision.drawSimulatedWireframe(rawAU);
    const snap = engine.ingestRawAU(rawAU);
    renderSnapshot(snap);
  };
  applyOnce();
  appState.simTimerId = setInterval(applyOnce, 80);
}

// ===== 한국어 음성 입력 (Web Speech API STT) =====
function initSpeechInput() {
  const voiceBtn = document.getElementById('voiceInputBtn');
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    voiceBtn.title = '이 브라우저는 Web Speech API를 지원하지 않습니다 (Chrome/Edge 권장)';
    voiceBtn.addEventListener('click', () => alert('음성 입력은 Chrome 또는 Edge 브라우저에서 지원됩니다.'));
    return;
  }

  const recognition = new SpeechRec();
  recognition.lang = 'ko-KR';
  recognition.interimResults = false;
  let listening = false;

  recognition.onresult = (e) => {
    const transcript = e.results?.[0]?.[0]?.transcript || '';
    if (transcript) {
      document.getElementById('chatInput').value = transcript;
      handleSendChat(transcript);
    }
  };
  recognition.onend = () => { listening = false; voiceBtn.textContent = '🎙 말하기'; };
  recognition.onerror = () => { listening = false; voiceBtn.textContent = '🎙 말하기'; };

  voiceBtn.addEventListener('click', () => {
    if (listening) { recognition.stop(); return; }
    listening = true;
    voiceBtn.textContent = '⏹ 듣는 중...';
    recognition.start();
  });
}

// ===== 4단계 회복 스튜디오 도구 4종 + 타임라인 초기화 =====
function initRecoveryStudio() {
  timeline = new EmotionTimeline(document.getElementById('timelineCanvas'));
  timeline.recordPoint(appState.latestSnapshot, '세션 시작');

  // 도구 1: Web Audio 사운드스케이프
  soundscape = new SoundscapePlayer(document.getElementById('soundCanvas'), logAffectiveEvent);
  soundscape.drawIdle();

  const soundBtn = document.getElementById('soundToggleBtn');
  document.querySelectorAll('.chip-select[data-sound]').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip-select[data-sound]').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      soundscape.setMode(chip.dataset.sound);
    });
  });
  soundBtn.addEventListener('click', () => {
    if (soundscape.playing) {
      soundscape.stop(true);
      soundBtn.textContent = '▶ 사운드 재생';
    } else {
      soundscape.start(true);
      soundBtn.textContent = '⏹ 사운드 중지';
    }
  });
  document.getElementById('soundVolSlider').addEventListener('input', e => {
    soundscape.setVolume(Number(e.target.value) / 100);
  });

  // 도구 2: 4-4-4-4 박스 호흡 & 눈 이완
  breathGuide = new BreathGuide(
    document.getElementById('breathCanvas'),
    document.getElementById('breathPhaseText'),
    document.getElementById('breathCycleText'),
    logAffectiveEvent
  );
  const breathBtn = document.getElementById('breathToggleBtn');
  breathBtn.addEventListener('click', () => {
    if (breathGuide.running) {
      breathGuide.stop();
      breathBtn.textContent = '▶ 60초 호흡 시작';
    } else {
      breathGuide.start();
      breathBtn.textContent = '⏹ 호흡 중지';
    }
  });

  // 도구 3: 5분 마이크로 태스크 분해기
  const splitBtn = document.getElementById('splitTaskBtn');
  const splitInput = document.getElementById('taskBlockInput');
  const splitResult = document.getElementById('splitTaskResult');
  splitBtn.addEventListener('click', async () => {
    const problem = splitInput.value.trim() || document.getElementById('currentTaskInput').value.trim();
    if (!problem) {
      alert('막혀 있는 과제나 에러 내용을 한 줄 적어 주세요.');
      return;
    }
    splitBtn.disabled = true;
    splitBtn.textContent = '분해 중...';
    splitResult.innerHTML = '<div class="empty-hint">작업을 5분 단위의 아주 작은 3단계로 나누고 있어요...</div>';

    const steps = await generateMicroSteps(problem, gemini);
    splitBtn.disabled = false;
    splitBtn.textContent = '3단계로 분해';

    splitResult.innerHTML = '';
    let doneCount = 0;
    steps.forEach((stepText, idx) => {
      const label = document.createElement('label');
      label.className = 'micro-task-item';
      label.innerHTML = `<input type="checkbox" data-step-idx="${idx}" /><span>${escapeHtml(stepText)}</span>`;
      const cb = label.querySelector('input');
      const span = label.querySelector('span');
      cb.addEventListener('change', () => {
        span.style.textDecoration = cb.checked ? 'line-through' : 'none';
        span.style.opacity = cb.checked ? '0.6' : '1';
        doneCount = splitResult.querySelectorAll('input:checked').length;
        if (doneCount === steps.length) {
          logAffectiveEvent('✓ 3단계 분해 완료');
        }
      });
      splitResult.appendChild(label);
    });
    logAffectiveEvent('🧩 과제 3단계 분해');
  });

  // 도구 4: 정서 적응형 마이크로 휴식 타이머
  breakTimer = new BreakTimer(
    document.getElementById('breakTimerDisplay'),
    document.getElementById('breakRecText'),
    document.getElementById('breakToggleBtn'),
    logAffectiveEvent
  );
  document.getElementById('breakToggleBtn').addEventListener('click', () => breakTimer.toggle());
  document.getElementById('breakCompleteBtn').addEventListener('click', () => {
    breakTimer.complete();
    // 시뮬레이션 모드에서 테스트 중이라면 휴식 완료 후 Flow 복귀 체험을 돕기 위해 안내
    if (appState.simMode !== 'live' && appState.simMode !== 'flow') {
      appState.simMode = 'flow';
      document.getElementById('simModeSelect').value = 'flow';
      startSimulation('flow');
      for (let i = 0; i < 8; i++) {
        const snap = engine.ingestRawAU(engine.getSimulatedRawAU('flow', i * 0.2));
        renderSnapshot(snap);
      }
      logAffectiveEvent('🌿 Flow 채널 복귀');
    }
  });

  // 타임라인 CSV 내보내기 & 초기화
  document.getElementById('exportCsvBtn').addEventListener('click', () => timeline.exportCsv());
  document.getElementById('resetTimelineBtn').addEventListener('click', () => {
    timeline.reset(appState.latestSnapshot);
  });
}

// ===== 전체 이벤트 및 모듈 초기화 =====
function initApp() {
  vision = new VisionSensor(
    document.getElementById('webcamVideo'),
    document.getElementById('landmarkCanvas')
  );
  audio = new AudioSensor(document.getElementById('audioWaveCanvas'));

  engine.drawVAMap(document.getElementById('vaCanvas'));
  updateLlmModeBadge();
  initRecoveryStudio();
  refreshXaiInspector();

  if (gemini.hasKey()) {
    document.getElementById('apiKeyInput').value = gemini.getApiKey();
  }

  // 1. 프라이버시 동의 모달
  const consentModal = document.getElementById('consentModal');
  const consentCheckbox = document.getElementById('consentCheckbox');
  document.getElementById('acceptConsentBtn').addEventListener('click', () => {
    if (!consentCheckbox.checked) {
      alert('온디바이스 프라이버시 및 면책 안내에 동의해 주세요.');
      return;
    }
    consentModal.classList.remove('open');
  });

  // 2. 좌측 3개 워크스페이스 탭 전환
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // 3. 회복 스튜디오 4개 도구 탭 전환
  document.querySelectorAll('.tool-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tool-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tool-${btn.dataset.tool}`).classList.add('active');
    });
  });

  // 4. 테마 전환 & UI 자동 적응 되돌리기
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    setTheme(cur === 'calm-dark' ? 'paper' : 'calm-dark');
  });
  document.getElementById('resetUiAdaptBtn').addEventListener('click', () => {
    setTheme('paper');
    appState.uiAutoAdapted = false;
    document.getElementById('xaiLastInsight').textContent = '사용자 요청에 따라 UI 테마를 기본 페이퍼 모드로 복원했습니다.';
  });

  // 5. XAI 인스펙터 서랍
  const xaiDrawer = document.getElementById('xaiDrawer');
  const xaiBackdrop = document.getElementById('xaiBackdrop');
  const closeXai = () => {
    xaiDrawer.classList.remove('open');
    xaiBackdrop.classList.remove('open');
  };
  document.getElementById('openXaiBtn').addEventListener('click', () => {
    refreshXaiInspector();
    xaiDrawer.classList.add('open');
    xaiBackdrop.classList.add('open');
  });
  document.getElementById('closeXaiBtn').addEventListener('click', closeXai);
  xaiBackdrop.addEventListener('click', closeXai);

  // 6. 설정 모달 & Gemini API 키 저장
  const settingsModal = document.getElementById('settingsModal');
  document.getElementById('openSettingsBtn').addEventListener('click', () => settingsModal.classList.add('open'));
  document.getElementById('closeSettingsBtn').addEventListener('click', () => settingsModal.classList.remove('open'));
  document.getElementById('saveApiKeyBtn').addEventListener('click', () => {
    const val = document.getElementById('apiKeyInput').value;
    gemini.setApiKey(val);
    updateLlmModeBadge();
    settingsModal.classList.remove('open');
    alert(gemini.hasKey()
      ? 'Gemini API 키가 현재 브라우저 세션에 저장되었습니다. 이제 실제 Gemini 2.5 Flash와 연동됩니다.'
      : 'API 키가 비워져 내장 스마트 데모 모드로 전환되었습니다.');
  });

  document.getElementById('dwellSlider').addEventListener('input', e => {
    appState.dwellLimitSec = Number(e.target.value);
    document.getElementById('dwellValLabel').textContent = `${appState.dwellLimitSec}초`;
  });
  document.getElementById('sadThreshSlider').addEventListener('input', e => {
    const v = Number(e.target.value);
    document.getElementById('sadThreshLabel').textContent = v.toFixed(2);
    engine.setSadThreshold(v);
  });

  // 7. 능동 개입 토글 · 토스트 액션 · 세션 타이머
  const proBtn = document.getElementById('proactiveToggleBtn');
  proBtn.addEventListener('click', () => {
    appState.proactiveEnabled = !appState.proactiveEnabled;
    proBtn.textContent = appState.proactiveEnabled ? '🔔 능동 개입 ON' : '🔕 능동 개입 OFF';
    if (!appState.proactiveEnabled) {
      document.getElementById('proactiveToast').classList.remove('show');
    }
  });

  const toast = document.getElementById('proactiveToast');
  document.getElementById('toastAcceptBtn').addEventListener('click', () => {
    toast.classList.remove('show');
    openRecoveryTool(appState.pendingProactiveTool);
  });
  document.getElementById('toastSnoozeBtn').addEventListener('click', () => {
    toast.classList.remove('show');
    appState.snoozeUntil = Date.now() + 10 * 60 * 1000;
    document.getElementById('xaiLastInsight').textContent =
      '사용자 통제권 행사: "집중 중(10분 미루기)" 선택으로 향후 10분간 능동 개입을 중지했습니다.';
  });
  document.getElementById('toastDismissBtn').addEventListener('click', () => {
    toast.classList.remove('show');
  });

  const timerBtn = document.getElementById('timerToggleBtn');
  const timerDisp = document.getElementById('sessionTimer');
  timerBtn.addEventListener('click', () => {
    appState.timerRunning = !appState.timerRunning;
    timerBtn.textContent = appState.timerRunning ? '⏸' : '▶';
    if (appState.timerRunning) {
      appState.timerId = setInterval(() => {
        appState.elapsedSec++;
        timerDisp.textContent = formatTime(appState.elapsedSec);
      }, 1000);
    } else {
      clearInterval(appState.timerId);
    }
  });

  // 8. 윤리적 데이터 삭제 권리 (세션 기록 즉시 삭제)
  document.getElementById('clearDataBtn').addEventListener('click', () => {
    if (!confirm('현재 세션의 대화 기록, 시계열 감정 로그, 한숨 통계를 즉시 삭제할까요? (API 키 설정은 유지됩니다)')) {
      return;
    }
    gemini.clearHistory();
    audio.resetSighCount();
    engine.resetCalibration();
    document.getElementById('calibBadge').textContent = '기준선: 미보정';
    document.getElementById('sighCountLabel').textContent = '한숨/고강도 감지 0회';
    document.getElementById('chatLog').innerHTML = `
      <div class="msg-row ai">
        <div class="msg-avatar">FM</div>
        <div class="msg-bubble">
          <div class="msg-meta">FlowMate · 세션 초기화 완료</div>
          <p>요청하신 대로 이전 대화와 정서 로그를 모두 브라우저 메모리에서 삭제했습니다. 새 마음으로 다시 시작해 볼까요?</p>
        </div>
      </div>`;
    timeline.reset(appState.latestSnapshot);
    document.getElementById('xaiLastInsight').textContent = '사용자 요청으로 모든 세션 정서 기록을 즉시 삭제했습니다.';
    toast.classList.remove('show');
  });

  // 9. 웹캠 시작/중지
  const camBtn = document.getElementById('startCamBtn');
  const camStatus = document.getElementById('camStatusBadge');
  const placeholder = document.getElementById('camPlaceholder');
  const simSelect = document.getElementById('simModeSelect');

  camBtn.addEventListener('click', async () => {
    if (vision.running) {
      vision.stop();
      camBtn.textContent = '📷 웹캠 시작';
      camStatus.textContent = '중지됨';
      placeholder.classList.remove('hidden');
      return;
    }

    stopSimulation();
    appState.simMode = 'live';
    simSelect.value = 'live';
    camBtn.disabled = true;
    camBtn.textContent = '⏳ 로딩 중...';

    const ok = await vision.start(
      ({ detected, rawAU, fps }) => {
        if (detected && rawAU) {
          const snap = engine.ingestRawAU(rawAU);
          renderSnapshot(snap, fps);
        } else {
          document.getElementById('fpsBadge').textContent = `${fps} FPS · 얼굴 탐색 중`;
        }
      },
      msg => { camStatus.textContent = msg; }
    );

    camBtn.disabled = false;
    if (ok) {
      placeholder.classList.add('hidden');
      camBtn.textContent = '⏹ 웹캠 중지';
      logAffectiveEvent('📷 웹캠 시작');
    } else {
      camBtn.textContent = '📷 웹캠 시작';
    }
  });

  // 10. 3초 무표정 기준선 보정
  const calibBtn = document.getElementById('calibrateBtn');
  const calibBadge = document.getElementById('calibBadge');
  calibBtn.addEventListener('click', () => {
    if (!vision.running && appState.simMode === 'live') {
      alert('먼저 [웹캠 시작]을 누르거나 시뮬레이션 모드를 선택한 뒤 기준선 보정을 실행해 주세요.');
      return;
    }
    calibBtn.disabled = true;
    engine.startCalibration(
      3000,
      remain => { calibBadge.textContent = `무표정 유지... ${remain}초`; },
      ok => {
        calibBtn.disabled = false;
        calibBadge.textContent = ok ? '기준선: 보정 완료' : '기준선: 얼굴 미감지';
        if (ok) logAffectiveEvent('🎯 기준선 보정');
      }
    );
  });

  // 11. 시뮬레이션 모드 전환
  simSelect.addEventListener('change', e => {
    appState.simMode = e.target.value;
    if (appState.simMode === 'live') {
      stopSimulation();
      vision.ctx.clearRect(0, 0, vision.canvas.width, vision.canvas.height);
      placeholder.classList.remove('hidden');
      camStatus.textContent = '대기 중';
    } else {
      startSimulation(appState.simMode);
    }
  });

  // 12. 마이크 Web Audio 센싱 토글
  const micBtn = document.getElementById('micToggleBtn');
  const audioLabel = document.getElementById('audioEnergyLabel');
  const sighLabel = document.getElementById('sighCountLabel');
  micBtn.addEventListener('click', async () => {
    if (audio.running) {
      audio.stop();
      micBtn.textContent = '🎙 마이크 센싱';
      audioLabel.textContent = '마이크 꺼짐 · 음량 0 dB';
      document.getElementById('chVoiceVal').textContent = '안정 대역 (0 dB)';
      document.getElementById('chVoiceDetail').textContent = '마이크 꺼짐';
      return;
    }
    const ok = await audio.start(({ energy, sighCount }) => {
      engine.updateVoice(energy, sighCount);
      audioLabel.textContent = `마이크 활성 · 음량 ${energy} dB`;
      sighLabel.textContent = `한숨/고강도 감지 ${sighCount}회`;

      const vState = energy > 52 ? '고강도 발화/긴장' : (energy > 18 ? '발화 감지' : '정적·안정');
      document.getElementById('chVoiceVal').textContent = `${vState} (${energy} dB)`;
      document.getElementById('chVoiceDetail').textContent = `한숨/탄식 감지 ${sighCount}회`;
    });
    if (ok) {
      micBtn.textContent = '⏹ 마이크 끄기';
    } else {
      alert('마이크 권한을 허용해야 청각 채널 파형 분석이 동작합니다.');
    }
  });

  // 13. 채팅 입력 · 타이핑 마찰 · 빠른 발화 · 불일치 체험
  const chatInput = document.getElementById('chatInput');
  chatInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      appState.typingStats.backspaces++;
    } else if (e.key.length === 1) {
      appState.typingStats.totalKeys++;
    }
    const total = appState.typingStats.totalKeys + appState.typingStats.backspaces;
    if (total >= 5) {
      appState.typingStats.friction = appState.typingStats.backspaces / total;
      const pct = Math.round(appState.typingStats.friction * 100);
      const stateTxt = pct >= 32 ? '높음 (망설임·수정 빈번)' : (pct >= 18 ? '보통' : '안정');
      document.getElementById('typingFrictionBadge').textContent = `백스페이스 수정 빈도: ${stateTxt} (${pct}%)`;
    }
  });

  document.getElementById('sendChatBtn').addEventListener('click', () => handleSendChat());
  document.querySelectorAll('.quick-chip').forEach(chip => {
    chip.addEventListener('click', () => handleSendChat(chip.dataset.msg));
  });

  document.getElementById('testIncongruenceBtn').addEventListener('click', () => {
    if (!vision.running) {
      appState.simMode = 'frustration';
      simSelect.value = 'frustration';
      startSimulation('frustration');
      for (let i = 0; i < 8; i++) {
        const snap = engine.ingestRawAU(engine.getSimulatedRawAU('frustration', i * 0.2));
        renderSnapshot(snap);
      }
    }
    handleSendChat('에러가 계속 나는데 뭐 괜찮아요, 그냥 밤새서 끝내면 되죠.');
  });

  // 14. STT 및 자율 능동 개입 감시 루프 가동
  initSpeechInput();
  startAffectiveMonitorLoop();

  window.flowMate = {
    engine, vision, audio, gemini, soundscape, breathGuide, breakTimer, timeline, appState,
    switchTab, openRecoveryTool, renderSnapshot, setTheme, appendChatMessage, logAffectiveEvent
  };
}

document.addEventListener('DOMContentLoaded', initApp);