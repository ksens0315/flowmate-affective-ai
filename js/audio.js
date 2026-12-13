// FlowMate 청각 센싱 모듈: Web Audio API AnalyserNode 실시간 파형 + 음성 에너지·한숨 감지

export class AudioSensor {
  constructor(canvasEl) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.audioCtx = null;
    this.analyser = null;
    this.stream = null;
    this.dataArray = null;
    this.running = false;
    this.rafId = null;

    // 한숨/고강도 음성 버스트 감지용 상태
    this.sighCount = 0;
    this.burstFrames = 0;
    this.lastSighTime = 0;
  }

  async start(onAudioUpdate) {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      const source = this.audioCtx.createMediaStreamSource(this.stream);

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.8;
      source.connect(this.analyser);

      const bufferLength = this.analyser.frequencyBinCount;
      this.dataArray = new Uint8Array(bufferLength);
      this.running = true;

      const draw = () => {
        if (!this.running) return;
        this.analyser.getByteFrequencyData(this.dataArray);

        // 평균 음량 에너지 계산 (0 ~ 100)
        let sum = 0;
        let lowMidSum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += this.dataArray[i];
          if (i < bufferLength / 3) lowMidSum += this.dataArray[i];
        }
        const avgEnergy = Math.round((sum / bufferLength / 255) * 100);
        const lowMidRatio = lowMidSum / (sum + 1);

        // 한숨/깊은 탄식 휴리스틱: 저·중주파 에너지가 일정 시간(약 0.6초) 지속 후 하강
        const now = performance.now();
        if (avgEnergy >= 22 && avgEnergy <= 68 && lowMidRatio > 0.42) {
          this.burstFrames++;
          if (this.burstFrames > 32 && now - this.lastSighTime > 4500) {
            this.sighCount++;
            this.lastSighTime = now;
            this.burstFrames = 0;
          }
        } else {
          this.burstFrames = Math.max(0, this.burstFrames - 2);
        }

        this.renderBars(bufferLength);
        if (onAudioUpdate) {
          onAudioUpdate({ energy: avgEnergy, sighCount: this.sighCount });
        }

        this.rafId = requestAnimationFrame(draw);
      };
      this.rafId = requestAnimationFrame(draw);
      return true;
    } catch (err) {
      console.error('AudioSensor start error:', err);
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
    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  resetSighCount() {
    this.sighCount = 0;
  }

  renderBars(bufferLength) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const isDark = document.documentElement.getAttribute('data-theme') === 'calm-dark';

    ctx.clearRect(0, 0, W, H);
    const barW = W / bufferLength;
    for (let i = 0; i < bufferLength; i++) {
      const val = this.dataArray[i] / 255;
      const barH = Math.max(3, val * (H - 8));
      ctx.fillStyle = val > 0.55
        ? (isDark ? '#e5856c' : '#c75d42')
        : (isDark ? '#69b5a0' : '#2e6b5b');
      ctx.fillRect(i * barW + 1, H - barH - 2, Math.max(2, barW - 2), barH);
    }
  }
}