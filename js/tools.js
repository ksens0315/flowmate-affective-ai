// FlowMate 4단계: 번아웃 정서 회복 도구 4종 + Affective Loop 시계열 타임라인(Chart.js)

// ===== 1. Web Audio 실시간 합성 사운드스케이프 =====
export class SoundscapePlayer {
  constructor(canvasEl, onEvent) {
    this.canvas = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext('2d') : null;
    this.onEvent = onEvent;
    this.audioCtx = null;
    this.gainNode = null;
    this.analyser = null;
    this.activeNodes = [];
    this.playing = false;
    this.mode = 'rain'; // rain | brown | drone
    this.volume = 0.35;
    this.rafId = null;
  }

  setMode(mode) {
    this.mode = mode;
    if (this.playing) {
      this.stop(false);
      this.start(false);
    }
  }

  setVolume(vol01) {
    this.volume = Math.max(0, Math.min(1, vol01));
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setTargetAtTime(this.volume * 0.45, this.audioCtx.currentTime, 0.08);
    }
  }

  start(emitEvent = true) {
    if (this.playing) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.gain.setValueAtTime(0.001, this.audioCtx.currentTime);
    this.gainNode.gain.exponentialRampToValueAtTime(
      Math.max(0.01, this.volume * 0.45),
      this.audioCtx.currentTime + 0.6
    );

    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.audioCtx.destination);

    this.activeNodes = [];

    if (this.mode === 'rain' || this.mode === 'brown') {
      const sampleRate = this.audioCtx.sampleRate;
      const bufferSize = sampleRate * 3;
      const buffer = this.audioCtx.createBuffer(1, bufferSize, sampleRate);
      const data = buffer.getChannelData(0);

      if (this.mode === 'rain') {
        // Pink Noise 근사 생성 (부드러운 빗소리 질감)
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
          b6 = white * 0.115926;
        }
      } else {
        // Brown Noise 생성 (깊고 차분한 심야 서재 노이즈)
        let lastOut = 0.0;
        for (let i = 0; i < bufferSize; i++) {
          const white = Math.random() * 2 - 1;
          data[i] = (lastOut + 0.02 * white) / 1.02;
          lastOut = data[i];
          data[i] *= 2.4;
        }
      }

      const src = this.audioCtx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const filter = this.audioCtx.createBiquadFilter();
      if (this.mode === 'rain') {
        filter.type = 'bandpass';
        filter.frequency.value = 1050;
        filter.Q.value = 0.55;
      } else {
        filter.type = 'lowpass';
        filter.frequency.value = 380;
      }

      src.connect(filter);
      filter.connect(this.gainNode);
      src.start();
      this.activeNodes.push(src);
    } else {
      // 432Hz + 216Hz 이완 드론 사운드 + 미세 LFO 호흡 변조
      const osc1 = this.audioCtx.createOscillator();
      const osc2 = this.audioCtx.createOscillator();
      const lfo = this.audioCtx.createOscillator();
      const lfoGain = this.audioCtx.createGain();
      const subGain = this.audioCtx.createGain();

      osc1.type = 'sine';
      osc1.frequency.value = 432;
      osc2.type = 'triangle';
      osc2.frequency.value = 216;
      subGain.gain.value = 0.28;

      lfo.frequency.value = 0.14; // 천천히 일렁이는 호흡 리듬
      lfoGain.gain.value = 0.08;
      lfo.connect(lfoGain);
      lfoGain.connect(subGain.gain);

      const filter = this.audioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 650;

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(subGain);
      subGain.connect(this.gainNode);

      osc1.start();
      osc2.start();
      lfo.start();
      this.activeNodes.push(osc1, osc2, lfo);
    }

    this.playing = true;
    this.drawWave();

    if (emitEvent && this.onEvent) {
      const names = { rain: '빗소리', brown: '브라운노이즈', drone: '432Hz 드론' };
      this.onEvent(`🌧 사운드(${names[this.mode]})`);
    }
  }

  stop(emitEvent = false) {
    if (!this.playing) return;
    this.playing = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.activeNodes.forEach(n => {
      try { n.stop(); } catch (_) {}
    });
    this.activeNodes = [];
    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }
    this.drawIdle();
    if (emitEvent && this.onEvent) {
      this.onEvent('⏹ 사운드 종료');
    }
  }

  drawIdle() {
    if (!this.ctx || !this.canvas) return;
    const { width: W, height: H } = this.canvas;
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';
    this.ctx.clearRect(0, 0, W, H);
    this.ctx.strokeStyle = isDark ? 'rgba(105,181,160,0.35)' : 'rgba(46,107,91,0.3)';
    this.ctx.lineWidth = 2;
    this.ctx.beginPath();
    this.ctx.moveTo(16, H / 2);
    this.ctx.lineTo(W - 16, H / 2);
    this.ctx.stroke();

    this.ctx.fillStyle = isDark ? '#9ba3ab' : '#646b70';
    this.ctx.font = '500 12px "Noto Sans KR", sans-serif';
    this.ctx.textAlign = 'center';
    this.ctx.fillText('사운드 재생을 누르면 실시간 합성 파형이 표시됩니다', W / 2, H / 2 - 12);
  }

  drawWave() {
    if (!this.playing || !this.analyser || !this.ctx) return;
    const bufferLen = this.analyser.frequencyBinCount;
    const dataArr = new Uint8Array(bufferLen);
    const { width: W, height: H } = this.canvas;
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';

    const render = () => {
      if (!this.playing) return;
      this.analyser.getByteTimeDomainData(dataArr);
      this.ctx.clearRect(0, 0, W, H);

      this.ctx.lineWidth = 2.4;
      this.ctx.strokeStyle = isDark ? '#69b5a0' : '#2e6b5b';
      this.ctx.beginPath();
      const sliceW = W / bufferLen;
      let x = 0;
      for (let i = 0; i < bufferLen; i++) {
        const v = dataArr[i] / 128.0;
        const y = (v * H) / 2;
        if (i === 0) this.ctx.moveTo(x, y);
        else this.ctx.lineTo(x, y);
        x += sliceW;
      }
      this.ctx.lineTo(W, H / 2);
      this.ctx.stroke();

      this.rafId = requestAnimationFrame(render);
    };
    this.rafId = requestAnimationFrame(render);
  }
}

// ===== 2. 4-4-4-4 박스 호흡 & 20-20-20 안구 이완 가이드 =====
export class BreathGuide {
  constructor(canvasEl, phaseEl, cycleEl, onEvent) {
    this.canvas = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext('2d') : null;
    this.phaseEl = phaseEl;
    this.cycleEl = cycleEl;
    this.onEvent = onEvent;
    this.running = false;
    this.rafId = null;
    this.startTime = 0;
    this.totalCycles = 4;
    this.phaseSec = 4; // 4초 × 4단계 = 16초/사이클 (4사이클 = 64초)
    this.phases = [
      { label: '코로 천천히 들이마시기', short: '들이마시기', color: '#2e6b5b' },
      { label: '숨 멈추기 · 어깨 힘 빼기', short: '잠시 멈춤', color: '#4f637d' },
      { label: '입으로 길게 내쉬기', short: '내쉬기', color: '#69b5a0' },
      { label: '멈춤 · 6m 이상 먼 곳 바라보기 (안구 이완)', short: '먼 곳 응시', color: '#c28228' }
    ];
    this.drawCircle(0.35, '준비', '4초 리듬', '#2e6b5b');
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.startTime = performance.now();
    if (this.onEvent) this.onEvent('🫁 박스 호흡 시작');

    const loop = (now) => {
      if (!this.running) return;
      const elapsedSec = (now - this.startTime) / 1000;
      const cycleDuration = this.phaseSec * 4;
      const cycleIdx = Math.floor(elapsedSec / cycleDuration);

      if (cycleIdx >= this.totalCycles) {
        this.running = false;
        if (this.phaseEl) this.phaseEl.textContent = '호흡 및 안구 이완 완료! 긴장이 한결 내려갔는지 확인해 보세요.';
        if (this.cycleEl) this.cycleEl.textContent = `사이클 ${this.totalCycles} / ${this.totalCycles} 완료`;
        this.drawCircle(0.55, '완료', '잘하셨어요', '#2e6b5b');
        if (this.onEvent) this.onEvent('✓ 호흡·안구 이완 완료');
        const btn = document.getElementById('breathToggleBtn');
        if (btn) btn.textContent = '▶ 60초 호흡 다시 시작';
        return;
      }

      const inCycle = elapsedSec % cycleDuration;
      const phaseIdx = Math.floor(inCycle / this.phaseSec);
      const inPhase = inCycle % this.phaseSec;
      const progress = inPhase / this.phaseSec;
      const remain = Math.ceil(this.phaseSec - inPhase);
      const phase = this.phases[phaseIdx];

      let radiusRatio = 0.35;
      if (phaseIdx === 0) radiusRatio = 0.35 + progress * 0.55; // 팽창
      else if (phaseIdx === 1) radiusRatio = 0.90; // 유지
      else if (phaseIdx === 2) radiusRatio = 0.90 - progress * 0.55; // 수축
      else radiusRatio = 0.35; // 유지

      if (this.phaseEl) this.phaseEl.textContent = `${phase.label} (${remain}초)`;
      if (this.cycleEl) this.cycleEl.textContent = `사이클 ${cycleIdx + 1} / ${this.totalCycles}`;
      this.drawCircle(radiusRatio, phase.short, `${remain}초`, phase.color);

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.phaseEl) this.phaseEl.textContent = '호흡 가이드가 일시 정지되었습니다.';
    this.drawCircle(0.35, '일시정지', '다시 시작', '#646b70');
  }

  drawCircle(ratio, mainText, subText, accentColor) {
    if (!this.ctx || !this.canvas) return;
    const { width: W, height: H } = this.canvas;
    const cx = W / 2;
    const cy = H / 2;
    const maxR = Math.min(W, H) * 0.42;
    const r = Math.max(26, maxR * ratio);
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';

    this.ctx.clearRect(0, 0, W, H);

    // 외곽 가이드 링
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    this.ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(34,38,41,0.1)';
    this.ctx.lineWidth = 1.5;
    this.ctx.stroke();

    // 호흡 팽창 원
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, r, 0, Math.PI * 2);
    this.ctx.fillStyle = accentColor + '2e';
    this.ctx.fill();
    this.ctx.strokeStyle = accentColor;
    this.ctx.lineWidth = 2.6;
    this.ctx.stroke();

    // 중앙 텍스트
    this.ctx.fillStyle = isDark ? '#eceae4' : '#222629';
    this.ctx.font = '700 14px "Noto Sans KR", sans-serif';
    this.ctx.textAlign = 'center';
    this.ctx.fillText(mainText, cx, cy - 3);
    this.ctx.fillStyle = isDark ? '#9ba3ab' : '#646b70';
    this.ctx.font = '600 12px "Noto Sans KR", sans-serif';
    this.ctx.fillText(subText, cx, cy + 16);
  }
}

// ===== 3. 5분 마이크로 태스크 분해기 (Gemini 연동 + 스마트 로컬 폴백) =====
export async function generateMicroSteps(problemText, geminiClient) {
  const clean = (problemText || '').trim();
  if (!clean) return [];

  if (geminiClient && geminiClient.hasKey()) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiClient.getApiKey())}`;
      const prompt = `학습자가 다음 작업에서 막혀 스트레스를 받고 있습니다: "${clean}"
인지 부하를 줄이기 위해 지금 바로 5분 안에 착수할 수 있는 아주 작은 실행 단계 3가지를 한국어로 작성하세요.
반드시 아래 JSON 형식만 출력하세요:
{"steps": ["1단계(2분): ...", "2단계(2분): ...", "3단계(1분): ..."]}`;

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.5, responseMimeType: 'application/json' }
        })
      });
      if (res.ok) {
        const data = await res.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = JSON.parse(raw.replace(/```json\s*/gi, '').replace(/```/g, '').trim());
        if (Array.isArray(parsed.steps) && parsed.steps.length >= 3) {
          return parsed.steps.slice(0, 3);
        }
      }
    } catch (err) {
      console.warn('Micro-task Gemini fallback:', err);
    }
  }

  // 로컬 키워드 기반 3단계 분해 (오프라인/키 미입력 시 즉시 동작)
  if (/오류|에러|버그|코드|CORS|캔버스|API|디버깅|안\s*됨|안돼/i.test(clean)) {
    return [
      `1단계 (2분): 브라우저 개발자 도구(F12 → Console)에서 가장 첫 번째 빨간 오류 줄만 복사해 메모장에 적어 두기`,
      `2단계 (2분): 문제가 발생한 함수 바로 앞에 console.log() 1줄만 넣어 입력값이 비어 있는지 확인하기`,
      `3단계 (1분): 방금 확인한 원인 1가지만 수정해 새로고침하고, 안 풀리면 3분 휴식 후 다시 보기`
    ];
  }
  if (/보고서|기획서|글|작성|요약|발표|문서/i.test(clean)) {
    return [
      `1단계 (2분): 완벽한 문장을 쓰려 하지 말고, 지금 쓰려는 단락의 핵심 키워드 3개만 bullet로 나열하기`,
      `2단계 (2분): 그중 가장 쉬운 1개 키워드를 골라 2문장 초안만 거칠게 적어 넣기`,
      `3단계 (1분): 방금 쓴 2문장을 저장하고, 다음 소제목 이름만 먼저 적어 흐름 이어가기`
    ];
  }
  return [
    `1단계 (2분): "${clean.slice(0, 26)}${clean.length > 26 ? '...' : ''}"에서 지금 가장 헷갈리는 핵심 질문 1줄만 적기`,
    `2단계 (2분): 전체를 끝내려 하지 말고, 첫 5분 동안 확인할 가장 작은 입력·자료 1개만 열기`,
    `3단계 (1분): 확인한 내용을 한 줄로 정리해 작은 완료 체크 표시하기`
  ];
}

// ===== 4. 정서 적응형 마이크로 휴식 타이머 =====
export class BreakTimer {
  constructor(displayEl, recEl, toggleBtn, onEvent) {
    this.displayEl = displayEl;
    this.recEl = recEl;
    this.toggleBtn = toggleBtn;
    this.onEvent = onEvent;
    this.durationSec = 180; // 기본 3분
    this.remainSec = 180;
    this.running = false;
    this.timerId = null;
    this.render();
  }

  adaptToSnapshot(snap) {
    if (this.running) return;
    if (snap.quad === 'burnout' || snap.fatigue > 0.55) {
      this.durationSec = 300;
      this.remainSec = 300;
      if (this.recEl) {
        this.recEl.textContent = '피로도와 번아웃 지표가 높습니다. 5분간 자리에서 일어나 물을 마시고 눈을 감고 쉬는 것을 권장합니다.';
      }
      if (this.toggleBtn) this.toggleBtn.textContent = '▶ 5분 번아웃 휴식 시작';
    } else if (snap.quad === 'frustration') {
      this.durationSec = 180;
      this.remainSec = 180;
      if (this.recEl) {
        this.recEl.textContent = '고각성 좌절(긴장) 상태입니다. 3분간 화면에서 시선을 떼고 어깨를 풀어 과열된 주의를 환기하세요.';
      }
      if (this.toggleBtn) this.toggleBtn.textContent = '▶ 3분 긴장 환기 휴식';
    } else {
      this.durationSec = 120;
      this.remainSec = 120;
      if (this.recEl) {
        this.recEl.textContent = '안정적인 몰입 상태입니다. 40~50분 집중 후 2분 스트레칭으로 Flow Channel을 오래 유지해 보세요.';
      }
      if (this.toggleBtn) this.toggleBtn.textContent = '▶ 2분 스트레칭 휴식';
    }
    this.render();
  }

  toggle() {
    if (this.running) {
      this.stop();
      return;
    }
    this.running = true;
    if (this.toggleBtn) this.toggleBtn.textContent = '⏸ 휴식 일시정지';
    if (this.onEvent) this.onEvent('⏱ 마이크로 휴식 시작');

    this.timerId = setInterval(() => {
      this.remainSec--;
      this.render();
      if (this.remainSec <= 0) {
        this.complete();
      }
    }, 1000);
  }

  stop() {
    this.running = false;
    clearInterval(this.timerId);
    if (this.toggleBtn) this.toggleBtn.textContent = '▶ 휴식 재개';
  }

  complete() {
    this.running = false;
    clearInterval(this.timerId);
    this.remainSec = this.durationSec;
    this.render();
    if (this.toggleBtn) this.toggleBtn.textContent = '▶ 휴식 다시 시작';
    if (this.onEvent) this.onEvent('✓ 휴식 완료 · 회복 확인');
  }

  render() {
    if (!this.displayEl) return;
    const m = String(Math.floor(this.remainSec / 60)).padStart(2, '0');
    const s = String(this.remainSec % 60).padStart(2, '0');
    this.displayEl.textContent = `${m}:${s}`;
  }
}

// ===== 5. Affective Loop 시계열 감정 변화 추적기 (Chart.js + 이벤트 수직 마커 + CSV) =====
export class EmotionTimeline {
  constructor(canvasEl) {
    this.canvas = canvasEl;
    this.records = []; // { time, valence, arousal, quad, au4, duchenne, fatigue, voiceEnergy, event }
    this.events = [];  // { idx, time, label }
    this.beforeSnap = null; // 개입/불일치 직전 기준점
    this.maxPoints = 60;
    this.chart = null;
    this.initChart();
  }

  initChart() {
    if (!this.canvas || typeof window.Chart === 'undefined') return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';
    const self = this;

    // 이벤트 발생 시점에 수직 점선과 라벨을 표시하는 경량 인라인 플러그인
    const eventMarkerPlugin = {
      id: 'flowmateEventMarkers',
      afterDatasetsDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales.x) return;
        const dark = document.documentElement.getAttribute('data-theme') === 'calm-dark';

        self.events.forEach(ev => {
          const x = scales.x.getPixelForValue(ev.idx);
          if (x < chartArea.left || x > chartArea.right) return;

          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = dark ? 'rgba(229,133,108,0.72)' : 'rgba(199,93,66,0.68)';
          ctx.lineWidth = 1.4;
          ctx.moveTo(x, chartArea.top);
          ctx.lineTo(x, chartArea.bottom);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.fillStyle = dark ? '#e5856c' : '#c75d42';
          ctx.font = '700 10px "Noto Sans KR", sans-serif';
          ctx.textAlign = 'center';
          const shortTag = ev.label.length > 10 ? ev.label.slice(0, 10) + '…' : ev.label;
          ctx.fillText(shortTag, x, chartArea.top + 11);
          ctx.restore();
        });
      }
    };

    this.chart = new window.Chart(this.canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Valence (긍정 ↔ 부정)',
            data: [],
            borderColor: '#2e6b5b',
            backgroundColor: 'rgba(46, 107, 91, 0.14)',
            borderWidth: 2.5,
            pointRadius: 3,
            tension: 0.34,
            fill: true
          },
          {
            label: 'Arousal (각성 ↔ 이완)',
            data: [],
            borderColor: '#c75d42',
            backgroundColor: 'transparent',
            borderWidth: 2,
            borderDash: [5, 4],
            pointRadius: 2.5,
            tension: 0.34,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        animation: { duration: 220 },
        interaction: { mode: 'index', intersect: false },
        scales: {
          y: {
            min: -1,
            max: 1,
            ticks: { stepSize: 0.5, color: isDark ? '#9ba3ab' : '#646b70' },
            grid: { color: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(34,38,41,0.08)' }
          },
          x: {
            ticks: { maxTicksLimit: 10, color: isDark ? '#9ba3ab' : '#646b70' },
            grid: { display: false }
          }
        },
        plugins: {
          legend: {
            labels: { color: isDark ? '#eceae4' : '#222629', font: { family: 'Noto Sans KR' } }
          }
        }
      },
      plugins: [eventMarkerPlugin]
    });
  }

  updateTheme() {
    if (!this.chart) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';
    const textCol = isDark ? '#9ba3ab' : '#646b70';
    const gridCol = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(34,38,41,0.08)';
    this.chart.data.datasets[0].borderColor = isDark ? '#69b5a0' : '#2e6b5b';
    this.chart.data.datasets[0].backgroundColor = isDark ? 'rgba(105,181,160,0.16)' : 'rgba(46,107,91,0.14)';
    this.chart.data.datasets[1].borderColor = isDark ? '#e5856c' : '#c75d42';
    this.chart.options.scales.y.ticks.color = textCol;
    this.chart.options.scales.y.grid.color = gridCol;
    this.chart.options.scales.x.ticks.color = textCol;
    this.chart.options.plugins.legend.labels.color = isDark ? '#eceae4' : '#222629';
    this.chart.update('none');
  }

  recordPoint(snap, eventLabel = '') {
    const now = new Date();
    const timeStr = [now.getHours(), now.getMinutes(), now.getSeconds()]
      .map(n => String(n).padStart(2, '0'))
      .join(':');

    const entry = {
      time: timeStr,
      valence: Number(snap.valence.toFixed(2)),
      arousal: Number(snap.arousal.toFixed(2)),
      quad: snap.quad,
      au4: Number(snap.au4.toFixed(2)),
      duchenne: Number(snap.duchenne.toFixed(2)),
      fatigue: Number(snap.fatigue.toFixed(2)),
      voiceEnergy: snap.voiceEnergy || 0,
      event: eventLabel
    };

    this.records.push(entry);
    if (this.records.length > this.maxPoints) {
      this.records.shift();
      this.events = this.events
        .map(ev => ({ ...ev, idx: ev.idx - 1 }))
        .filter(ev => ev.idx >= 0);
    }

    const curIdx = this.records.length - 1;

    // 첫 부정/불일치/개입 시점을 "개입 전 기준점(Before)"으로 자동 고정
    if (!this.beforeSnap && (eventLabel || entry.valence < -0.1)) {
      this.beforeSnap = { valence: entry.valence, arousal: entry.arousal };
    }
    if (!this.beforeSnap && this.records.length === 1) {
      this.beforeSnap = { valence: entry.valence, arousal: entry.arousal };
    }

    if (eventLabel) {
      // 불일치나 자율 개입 발생 시 가장 최근 위기 상태를 Before 기준점으로 갱신
      if (eventLabel.includes('⚡') || eventLabel.includes('🔔')) {
        this.beforeSnap = { valence: entry.valence, arousal: entry.arousal };
      }
      this.events.push({ idx: curIdx, time: timeStr, label: eventLabel });
    }

    this.syncChartAndKpi();
  }

  syncChartAndKpi() {
    if (this.chart) {
      this.chart.data.labels = this.records.map(r => r.time);
      this.chart.data.datasets[0].data = this.records.map(r => r.valence);
      this.chart.data.datasets[1].data = this.records.map(r => r.arousal);
      this.chart.update('none');
    }

    const latest = this.records[this.records.length - 1];
    if (!latest) return;

    const beforeV = this.beforeSnap ? this.beforeSnap.valence : latest.valence;
    const beforeA = this.beforeSnap ? this.beforeSnap.arousal : latest.arousal;
    const deltaV = latest.valence - beforeV;
    const deltaA = latest.arousal - beforeA;
    const fmt = n => (n >= 0 ? '+' : '') + n.toFixed(2);

    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    setTxt('kpiBeforeV', fmt(beforeV));
    setTxt('kpiAfterV', fmt(latest.valence));
    setTxt('kpiDeltaV', fmt(deltaV));
    setTxt('kpiDeltaA', fmt(deltaA));
    setTxt('kpiEventCount', `${this.events.length}건`);

    const strip = document.getElementById('eventLogStrip');
    if (strip) {
      if (this.events.length === 0) {
        strip.innerHTML = '<span class="empty-hint">불일치 감지나 회복 도구 실행 이벤트가 발생하면 타임라인 마커와 함께 여기에 기록됩니다.</span>';
      } else {
        strip.innerHTML = this.events
          .slice(-8)
          .map(ev => `<span class="event-badge">${ev.time} · ${ev.label}</span>`)
          .join('');
      }
    }
  }

  reset(currentSnap = null) {
    this.records = [];
    this.events = [];
    this.beforeSnap = null;
    if (currentSnap) {
      this.recordPoint(currentSnap, '');
    } else {
      this.syncChartAndKpi();
    }
  }

  exportCsv() {
    if (this.records.length === 0) {
      alert('내보낼 시계열 정서 로그가 아직 없습니다.');
      return;
    }
    const header = 'timestamp,valence,arousal,quadrant,au4_tension,duchenne_smile,fatigue,voice_db,event';
    const rows = this.records.map(r =>
      `${r.time},${r.valence},${r.arousal},${r.quad},${r.au4},${r.duchenne},${r.fatigue},${r.voiceEnergy},"${(r.event || '').replace(/"/g, '""')}"`
    );
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    a.href = url;
    a.download = `flowmate_affective_log_${stamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
}