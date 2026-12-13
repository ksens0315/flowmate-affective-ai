// FlowMate 정서 매핑 엔진: FACS AU 계산 · 3초 기준선 보정 · Russell 2D + Flow Channel

export class AffectiveEngine {
  constructor() {
    this.baseline = { au1: 0, au4: 0, au6: 0, au12: 0, au15: 0, fatigue: 0 };
    this.isCalibrated = false;
    this.calibrating = false;
    this.calibSamples = [];
    this.sadThreshold = 0.25;

    // 지수 이동 평균(EMA) 스무딩 상태
    this.smooth = {
      au1: 0.08, au4: 0.12, au6: 0.14, au12: 0.20, au15: 0.08,
      duchenne: 0.17, fatigue: 0.15,
      valence: 0.20, arousal: -0.10,
      voiceEnergy: 0, sighCount: 0
    };

    // 2D 궤적(Trail) 저장
    this.trail = [{ v: 0.20, a: -0.10 }];
    this.maxTrail = 42;
    this.alpha = 0.22; // 스무딩 계수
  }

  setSadThreshold(val) {
    this.sadThreshold = Number(val);
  }

  startCalibration(durationMs = 3000, onProgress, onDone) {
    this.calibrating = true;
    this.calibSamples = [];
    const start = performance.now();

    const tick = setInterval(() => {
      const elapsed = performance.now() - start;
      const remain = Math.max(0, Math.ceil((durationMs - elapsed) / 1000));
      if (onProgress) onProgress(remain);

      if (elapsed >= durationMs) {
        clearInterval(tick);
        this.calibrating = false;
        if (this.calibSamples.length > 0) {
          const keys = Object.keys(this.baseline);
          keys.forEach(k => {
            const sum = this.calibSamples.reduce((acc, s) => acc + s[k], 0);
            this.baseline[k] = sum / this.calibSamples.length;
          });
          this.isCalibrated = true;
        }
        if (onDone) onDone(this.isCalibrated, { ...this.baseline });
      }
    }, 200);
  }

  resetCalibration() {
    this.baseline = { au1: 0, au4: 0, au6: 0, au12: 0, au15: 0, fatigue: 0 };
    this.isCalibrated = false;
  }

  updateVoice(energyDb, sighCount) {
    this.smooth.voiceEnergy = energyDb;
    this.smooth.sighCount = sighCount;
  }

  // 원시 AU 값 입력 → 기준선 보정 → Valence/Arousal/상태 반환
  ingestRawAU(raw) {
    if (this.calibrating) {
      this.calibSamples.push({ ...raw });
    }

    // 기준선 대비 변화량(ΔAU) 계산 (음수는 0으로 클램프)
    const d = {
      au1: Math.max(0, raw.au1 - this.baseline.au1 * 0.8),
      au4: Math.max(0, raw.au4 - this.baseline.au4 * 0.8),
      au6: Math.max(0, raw.au6 - this.baseline.au6 * 0.7),
      au12: Math.max(0, raw.au12 - this.baseline.au12 * 0.7),
      au15: Math.max(0, raw.au15 - this.baseline.au15 * 0.8),
      fatigue: Math.max(0, raw.fatigue - this.baseline.fatigue * 0.5)
    };

    // [2차 튜닝] 자연 미소 인식 범위 확대 + 억지 미소 판정 조건 엄격화(긴장·피로 동반 시에만)
    const duchenneRaw = Math.min(1, d.au12 * 0.55 + d.au6 * 0.30 + Math.min(d.au6, d.au12) * 0.25);
    const isFakeSmile =
      d.au12 > 0.55 &&
      d.au6 < 0.08 &&
      (d.au12 - d.au6) > 0.45 &&
      (d.au4 > 0.15 || d.fatigue > 0.35);

    // 9주차 SAD_THRESHOLD 응용: 약한 부정 표정 오탐 방지
    const sadComposite = (d.au1 * 0.45 + d.au15 * 0.55);
    const effectiveSad = sadComposite < this.sadThreshold * 0.75 ? sadComposite * 0.35 : sadComposite;
    const effectiveAu4 = d.au4 < this.sadThreshold * 0.6 ? d.au4 * 0.4 : d.au4;

    // Russell Valence (-1 ~ +1) & Arousal (-1 ~ +1) 매핑
    let valence =
      (duchenneRaw * 1.25)
      - (effectiveAu4 * 0.95)
      - (effectiveSad * 1.05)
      - (d.fatigue * 0.32)
      + 0.15;

    // 억지 미소는 긍정 Valence를 완만하게 할인
    if (isFakeSmile) valence -= 0.18;

    const voiceBoost = Math.min(0.25, (this.smooth.voiceEnergy / 100) * 0.28);
    let arousal =
      (effectiveAu4 * 0.90)
      + (duchenneRaw * 0.45)
      + voiceBoost
      - (d.fatigue * 0.95)
      - (effectiveSad * 0.40)
      - 0.08;

    valence = Math.max(-1, Math.min(1, valence));
    arousal = Math.max(-1, Math.min(1, arousal));

    // EMA 스무딩 적용
    const a = this.alpha;
    this.smooth.au1 = this.lerp(this.smooth.au1, d.au1, a);
    this.smooth.au4 = this.lerp(this.smooth.au4, d.au4, a);
    this.smooth.au6 = this.lerp(this.smooth.au6, d.au6, a);
    this.smooth.au12 = this.lerp(this.smooth.au12, d.au12, a);
    this.smooth.au15 = this.lerp(this.smooth.au15, d.au15, a);
    this.smooth.duchenne = this.lerp(this.smooth.duchenne, duchenneRaw, a);
    this.smooth.fatigue = this.lerp(this.smooth.fatigue, d.fatigue, a);
    this.smooth.valence = this.lerp(this.smooth.valence, valence, a);
    this.smooth.arousal = this.lerp(this.smooth.arousal, arousal, a);

    // 궤적 기록
    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(last.v - this.smooth.valence, last.a - this.smooth.arousal) > 0.015) {
      this.trail.push({ v: this.smooth.valence, a: this.smooth.arousal });
      if (this.trail.length > this.maxTrail) this.trail.shift();
    }

    return this.getSnapshot(isFakeSmile);
  }

  // 시뮬레이션 프리셋 생성 (웹캠 없이도 테스트 가능)
  getSimulatedRawAU(mode, tSec) {
    const jitter = (amp, phase = 0) => Math.sin(tSec * 2.1 + phase) * amp;
    switch (mode) {
      case 'frustration':
        return {
          au1: 0.20 + jitter(0.03, 1),
          au4: 0.72 + jitter(0.05, 0),
          au6: 0.06,
          au12: 0.05,
          au15: 0.34 + jitter(0.04, 2),
          fatigue: 0.28 + jitter(0.03, 3)
        };
      case 'masked_smile':
        return {
          au1: 0.16,
          au4: 0.38 + jitter(0.03, 1),
          au6: 0.04 + jitter(0.01, 2), // 눈가 근육 거의 미활성
          au12: 0.66 + jitter(0.04, 0), // 과도하게 끌어올린 사회적 미소
          au15: 0.12,
          fatigue: 0.44 + jitter(0.03, 3)
        };
      case 'burnout':
        return {
          au1: 0.56 + jitter(0.04, 1),
          au4: 0.28 + jitter(0.03, 0),
          au6: 0.04,
          au12: 0.04,
          au15: 0.60 + jitter(0.04, 2),
          fatigue: 0.80 + jitter(0.04, 3)
        };
      case 'flow':
      default:
        return {
          au1: 0.06,
          au4: 0.10 + jitter(0.02, 0),
          au6: 0.34 + jitter(0.03, 1),
          au12: 0.40 + jitter(0.03, 2),
          au15: 0.05,
          fatigue: 0.14 + jitter(0.02, 3)
        };
    }
  }

  getSnapshot(forceFakeSmile = false) {
    const s = this.smooth;
    const isFakeSmile =
      forceFakeSmile ||
      (s.au12 > 0.55 && s.au6 < 0.08 && (s.au12 - s.au6) > 0.45 && (s.au4 > 0.15 || s.fatigue > 0.35));
    const isDuchenne = (s.duchenne > 0.24 || s.au12 > 0.32) && !isFakeSmile;

    // 4사분면 및 Flow Channel 판정
    let quad = 'flow';
    let quadLabel = '제4사분면 · 평온 몰입';
    let emotionLabel = '안정적 몰입 (Flow)';

    if (s.valence >= 0 && s.arousal >= 0.15) {
      quad = 'excited';
      quadLabel = '제1사분면 · 활력·확신';
      emotionLabel = '활력·성취감';
    } else if (s.valence < -0.08 && s.arousal >= 0) {
      quad = 'frustration';
      quadLabel = '제2사분면 · 좌절·긴장';
      emotionLabel = '코딩 좌절 · 고각성 긴장';
    } else if (s.valence < -0.08 && s.arousal < 0) {
      quad = 'burnout';
      quadLabel = '제3사분면 · 피로·번아웃';
      emotionLabel = '야간 피로 · 번아웃 징후';
    }

    // Flow Channel 대역: Valence >= -0.05 && Arousal in [-0.45, +0.45]
    const inFlow = s.valence >= -0.05 && s.arousal >= -0.45 && s.arousal <= 0.45 && !isFakeSmile;

    let smileType = '중립 표정';
    let smileTone = 'neutral';
    if (isFakeSmile) {
      smileType = '억지 미소 의심 (AU6 결여)';
      smileTone = 'warn';
    } else if (isDuchenne) {
      smileType = '뒤센 미소 (진정한 긍정)';
      smileTone = 'sage';
    } else if (s.au4 > 0.42) {
      smileType = '미간 긴장 · 혼란 (AU4)';
      smileTone = 'warn';
    } else if (s.fatigue > 0.55) {
      smileType = '피로 누적 감지';
      smileTone = 'warn';
    }

    return {
      au1: s.au1,
      au4: s.au4,
      au6: s.au6,
      au12: s.au12,
      au15: s.au15,
      sadComposite: s.au1 * 0.45 + s.au15 * 0.55,
      duchenne: s.duchenne,
      fatigue: s.fatigue,
      valence: s.valence,
      arousal: s.arousal,
      voiceEnergy: s.voiceEnergy,
      sighCount: s.sighCount,
      quad,
      quadLabel,
      emotionLabel,
      inFlow,
      isFakeSmile,
      isDuchenne,
      smileType,
      smileTone
    };
  }

  // Russell 2D Valence-Arousal + Flow Channel 캔버스 렌더링
  drawVAMap(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const pad = 28;
    const cx = W / 2;
    const cy = H / 2;
    const rx = (W - pad * 2) / 2;
    const ry = (H - pad * 2) / 2;

    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';
    const bgColor = isDark ? '#24292e' : '#f9f7f2';
    const gridColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(34,38,41,0.12)';
    const textColor = isDark ? '#b4bcc4' : '#586066';

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, W, H);

    // 4사분면 미세 배경색
    ctx.fillStyle = isDark ? 'rgba(229,133,108,0.08)' : 'rgba(199,93,66,0.06)';
    ctx.fillRect(pad, pad, rx, ry); // 2사분면: 좌절/긴장
    ctx.fillStyle = isDark ? 'rgba(137,162,196,0.08)' : 'rgba(79,99,125,0.06)';
    ctx.fillRect(pad, cy, rx, ry); // 3사분면: 번아웃/피로

    // Flow Channel 최적 몰입 대역 음영 표시 (우측 중앙 타원 대역)
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx + rx * 0.45, cy, rx * 0.50, ry * 0.45, 0, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? 'rgba(105,181,160,0.16)' : 'rgba(46,107,91,0.13)';
    ctx.fill();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = isDark ? 'rgba(105,181,160,0.55)' : 'rgba(46,107,91,0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // 동심원 및 십자 축
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    [0.5, 1].forEach(r => {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * r, ry * r, 0, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.moveTo(pad, cy); ctx.lineTo(W - pad, cy);
    ctx.moveTo(cx, pad); ctx.lineTo(cx, H - pad);
    ctx.stroke();

    // 축 & 사분면 라벨
    ctx.fillStyle = textColor;
    ctx.font = '600 10.5px "Noto Sans KR", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('+Arousal (각성)', cx, 16);
    ctx.fillText('-Arousal (이완)', cx, H - 9);

    ctx.textAlign = 'left';
    ctx.fillText('좌절·긴장', pad + 5, pad + 14);
    ctx.fillText('번아웃·피로', pad + 5, H - pad - 6);

    ctx.textAlign = 'right';
    ctx.fillText('활력·확신', W - pad - 5, pad + 14);
    ctx.fillText('평온·몰입', W - pad - 5, H - pad - 6);

    ctx.fillStyle = isDark ? '#69b5a0' : '#2e6b5b';
    ctx.textAlign = 'center';
    ctx.font = '700 10px "Noto Sans KR", sans-serif';
    ctx.fillText('Flow Channel', cx + rx * 0.45, cy - ry * 0.45 - 5);

    // 이동 궤적(Trail) 그리기
    const toX = v => cx + v * rx;
    const toY = a => cy - a * ry;

    if (this.trail.length > 1) {
      ctx.beginPath();
      this.trail.forEach((pt, idx) => {
        const x = toX(pt.v);
        const y = toY(pt.a);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = isDark ? 'rgba(105,181,160,0.65)' : 'rgba(46,107,91,0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 현재 좌표 점
    const curX = toX(this.smooth.valence);
    const curY = toY(this.smooth.arousal);
    const dotColor = this.smooth.valence < -0.08
      ? (this.smooth.arousal >= 0 ? '#c75d42' : '#4f637d')
      : '#2e6b5b';

    ctx.beginPath();
    ctx.arc(curX, curY, 10, 0, Math.PI * 2);
    ctx.fillStyle = dotColor + '33';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(curX, curY, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  lerp(cur, target, t) {
    return cur + (target - cur) * t;
  }
}