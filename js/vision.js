// FlowMate 온디바이스 비전 엔진: MediaPipe Face Landmarker + FACS 핵심 부위 벡터 오버레이

const MEDIAPIPE_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm';
const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// FACS 핵심 영역 랜드마크 인덱스 (교수님 예시의 전체 파란 메쉬와 차별화된 미니멀 FACS 오버레이)
const REGIONS = {
  oval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10],
  browL: [70, 63, 105, 66, 107],
  browR: [336, 296, 334, 293, 300],
  eyeL: [33, 160, 158, 133, 153, 144, 33],
  eyeR: [362, 385, 387, 263, 373, 380, 362],
  lips: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61],
  cheeks: [118, 347] // AU 6 (안륜근·뺨 올림 영역)
};

export class VisionSensor {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.landmarker = null;
    this.stream = null;
    this.running = false;
    this.rafId = null;
    this.lastDetectTime = 0;
    this.detectIntervalMs = 66; // ~15Hz 프레임 스킵 추론 (CPU 부하 절감)
    this.fpsCounter = { frames: 0, lastSec: performance.now(), fps: 0 };
  }

  async initModel(onStatus) {
    if (this.landmarker) return;
    if (onStatus) onStatus('MediaPipe 모델 불러오는 중...');
    const vision = await import(MEDIAPIPE_CDN);
    const filesetResolver = await vision.FilesetResolver.forVisionTasks(WASM_PATH);
    this.landmarker = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
      outputFaceBlendshapes: true,
      runningMode: 'VIDEO',
      numFaces: 1
    });
  }

  async start(onFrameData, onStatus) {
    try {
      await this.initModel(onStatus);
      if (onStatus) onStatus('웹캠 연결 중...');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false
      });
      this.video.srcObject = this.stream;
      await this.video.play();

      this.canvas.width = this.video.videoWidth || 640;
      this.canvas.height = this.video.videoHeight || 480;
      this.running = true;
      if (onStatus) onStatus('온디바이스 실시간 분석 중');

      const loop = (now) => {
        if (!this.running) return;
        this.fpsCounter.frames++;
        if (now - this.fpsCounter.lastSec >= 1000) {
          this.fpsCounter.fps = this.fpsCounter.frames;
          this.fpsCounter.frames = 0;
          this.fpsCounter.lastSec = now;
        }

        if (now - this.lastDetectTime >= this.detectIntervalMs && this.video.readyState >= 2) {
          this.lastDetectTime = now;
          const result = this.landmarker.detectForVideo(this.video, now);
          this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

          if (result.faceLandmarks && result.faceLandmarks.length > 0) {
            const lm = result.faceLandmarks[0];
            const bs = this.extractBlendshapes(result.faceBlendshapes?.[0]?.categories || []);
            this.drawFACSOverlay(lm, bs);
            if (onFrameData) onFrameData({ detected: true, rawAU: bs, fps: this.fpsCounter.fps });
          } else {
            if (onFrameData) onFrameData({ detected: false, rawAU: null, fps: this.fpsCounter.fps });
          }
        }
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
      return true;
    } catch (err) {
      console.error('VisionSensor start error:', err);
      if (onStatus) onStatus('웹캠 접근 실패 (시뮬 모드 사용 가능)');
      return false;
    }
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  extractBlendshapes(categories) {
    const map = {};
    categories.forEach(c => { map[c.categoryName] = c.score; });
    const avg = (a, b) => ((map[a] || 0) + (map[b] || 0)) / 2;

    const au1 = map.browInnerUp || 0;
    const au4 = avg('browDownLeft', 'browDownRight');
    const au12 = avg('mouthSmileLeft', 'mouthSmileRight');
    const au15 = avg('mouthFrownLeft', 'mouthFrownRight');
    const blink = avg('eyeBlinkLeft', 'eyeBlinkRight');
    const squint = avg('eyeSquintLeft', 'eyeSquintRight');
    const rawCheek = avg('cheekSquintLeft', 'cheekSquintRight');

    // [2차 튜닝] MediaPipe cheekSquint 저감도 보완: 미소 동반 시 눈가 수축(eyeSquint)을 AU6에 일부 반영
    const au6 = Math.min(1, rawCheek * 1.45 + (au12 > 0.25 ? squint * 0.45 : 0));
    const yawn = (map.jawOpen || 0) * 0.65;
    const fatigue = Math.min(1, blink * 0.55 + squint * 0.25 + yawn * 0.45);

    return { au1, au4, au6, au12, au15, fatigue };
  }

  drawFACSOverlay(landmarks, bs) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;

    const trace = (indices, strokeStyle, lineWidth = 2, close = false) => {
      ctx.beginPath();
      indices.forEach((idx, i) => {
        const p = landmarks[idx];
        if (!p) return;
        const x = p.x * W;
        const y = p.y * H;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (close) ctx.closePath();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    };

    // 1. 얼굴 외곽 가이드 (은은한 반투명 선)
    trace(REGIONS.oval, 'rgba(245, 242, 235, 0.32)', 1.2, true);

    // 2. AU4 눈썹 영역 (긴장/찌푸림 높을수록 테라코타 강조)
    const browColor = bs.au4 > 0.38 ? '#e5856c' : '#82c8b4';
    trace(REGIONS.browL, browColor, 2.8);
    trace(REGIONS.browR, browColor, 2.8);

    // 3. 눈 윤곽 (피로도 감지)
    const eyeColor = bs.fatigue > 0.50 ? '#e3aa55' : 'rgba(255,255,255,0.75)';
    trace(REGIONS.eyeL, eyeColor, 1.8, true);
    trace(REGIONS.eyeR, eyeColor, 1.8, true);

    // 4. AU6 뺨·눈가 (뒤센 미소 핵심 영역 원형 마커)
    REGIONS.cheeks.forEach(idx => {
      const p = landmarks[idx];
      if (!p) return;
      ctx.beginPath();
      ctx.arc(p.x * W, p.y * H, 6 + bs.au6 * 10, 0, Math.PI * 2);
      ctx.fillStyle = bs.au6 > 0.25 ? 'rgba(105, 181, 160, 0.35)' : 'rgba(255, 255, 255, 0.12)';
      ctx.fill();
      ctx.strokeStyle = bs.au6 > 0.25 ? '#69b5a0' : 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });

    // 5. AU12 / AU15 입술 영역
    const lipColor = bs.au12 > 0.35 ? '#69b5a0' : (bs.au15 > 0.30 ? '#89a2c4' : '#f5f2eb');
    trace(REGIONS.lips, lipColor, 2.4, true);

    // 핵심 포인트 점 찍기 (눈썹 끝, 입꼬리)
    [70, 107, 336, 300, 61, 291].forEach(idx => {
      const p = landmarks[idx];
      if (!p) return;
      ctx.beginPath();
      ctx.arc(p.x * W, p.y * H, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    });
  }

  // 시뮬레이션 모드용 미니멀 FACS 와이어프레임 (웹캠 없이도 시각적 피드백 확인)
  drawSimulatedWireframe(rawAU) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cx = W / 2;
    const cy = H / 2;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#1b1f24';
    ctx.fillRect(0, 0, W, H);

    // 얼굴 타원
    ctx.beginPath();
    ctx.ellipse(cx, cy, 118, 150, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245, 242, 235, 0.28)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 눈썹 (AU4 찌푸림에 따라 각도 변화)
    const browDip = rawAU.au4 * 16;
    const browLift = rawAU.au1 * 12;
    ctx.strokeStyle = rawAU.au4 > 0.38 ? '#e5856c' : '#82c8b4';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(cx - 72, cy - 48);
    ctx.lineTo(cx - 22, cy - 48 + browDip - browLift);
    ctx.moveTo(cx + 72, cy - 48);
    ctx.lineTo(cx + 22, cy - 48 + browDip - browLift);
    ctx.stroke();

    // 눈 (피로도에 따라 눈꺼풀 높이 변화)
    const eyeOpen = Math.max(3, 14 * (1 - rawAU.fatigue * 0.7));
    ctx.strokeStyle = rawAU.fatigue > 0.5 ? '#e3aa55' : 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2;
    [-46, 46].forEach(dx => {
      ctx.beginPath();
      ctx.ellipse(cx + dx, cy - 18, 22, eyeOpen, 0, 0, Math.PI * 2);
      ctx.stroke();
    });

    // AU6 뺨 마커
    [-64, 64].forEach(dx => {
      ctx.beginPath();
      ctx.arc(cx + dx, cy + 16, 8 + rawAU.au6 * 14, 0, Math.PI * 2);
      ctx.fillStyle = rawAU.au6 > 0.22 ? 'rgba(105,181,160,0.35)' : 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.strokeStyle = rawAU.au6 > 0.22 ? '#69b5a0' : 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });

    // 입꼬리 (AU12 상승 / AU15 하강)
    const curve = (rawAU.au12 * 30) - (rawAU.au15 * 28);
    ctx.strokeStyle = rawAU.au12 > 0.35 ? '#69b5a0' : (rawAU.au15 > 0.3 ? '#89a2c4' : '#f5f2eb');
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - 46, cy + 68);
    ctx.quadraticCurveTo(cx, cy + 68 + curve, cx + 46, cy + 68);
    ctx.stroke();
  }
}