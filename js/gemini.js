// FlowMate 인지·공감 엔진: 텍스트 감성 · 3유형 불일치(Incongruence) 탐지 · 동적 System Prompt · Gemini 2.5 Flash

const STORAGE_KEY = 'flowmate_gemini_api_key';
const GEMINI_MODEL = 'gemini-2.5-flash';

const POSITIVE_WORDS = [
  '좋아', '좋네', '해결', '성공', '시원', '뿌듯', '행복', '재밌', '즐거',
  '최고', '감사', '고마', '신나', '편안', '상쾌', '다행', '완벽', '할만'
];
const NEGATIVE_WORDS = [
  '힘들', '피곤', '지쳐', '지쳤', '우울', '짜증', '화나', '막막', '모르겠',
  '안돼', '안 돼', '에러', '오류', '망했', '포기', '불안', '긴장', '스트레스',
  '멍해', '졸려', '답답', '슬프', '무기력', '번아웃', '버거', '괴로'
];
const DEFENSIVE_OK_PATTERNS = [
  /괜찮/, /아무렇지/, /별일\s*없/, /문제\s*없/, /할\s*만/, /버틸\s*만/,
  /밤새면/, /그냥\s*계속/, /신경\s*쓰지/, /안\s*힘들/, /멀쩡/
];

// 1. 한국어 발화 텍스트 감성 및 방어적 괜찮음(Masking) 신호 분석
export function analyzeTextSentiment(text) {
  const clean = (text || '').trim();
  if (!clean) {
    return { score: 0, label: '중립', isDefensiveOk: false, hits: [] };
  }

  let pos = 0;
  let neg = 0;
  const hits = [];

  POSITIVE_WORDS.forEach(w => {
    if (clean.includes(w)) { pos++; hits.push(`+${w}`); }
  });
  NEGATIVE_WORDS.forEach(w => {
    if (clean.includes(w)) { neg++; hits.push(`-${w}`); }
  });

  const isDefensiveOk = DEFENSIVE_OK_PATTERNS.some(re => re.test(clean));
  if (isDefensiveOk) {
    pos += 1.2; // 겉으로는 괜찮다고 긍정·방어 표현
    hits.push('~방어적괜찮음');
  }

  let score = 0;
  if (pos + neg > 0) {
    score = (pos - neg) / (pos + neg);
  }
  // 방어적 표현이 부정 단어와 섞인 경우("에러가 계속 나는데 뭐 괜찮아요")도 표층 중립~긍정으로 취급
  if (isDefensiveOk && score < 0.1) score = 0.22;

  const label = isDefensiveOk
    ? '표층 긍정 (방어적 표현)'
    : (score > 0.15 ? '긍정' : (score < -0.15 ? '부정' : '중립'));

  return { score: Number(score.toFixed(2)), label, isDefensiveOk, hits };
}

// 2. 3채널 언어-비언어 불일치(Incongruence) 정밀 판별
export function detectIncongruence(snap, textInfo, typingFriction = 0) {
  const faceV = snap.valence;
  const faceA = snap.arousal;
  const textPositiveOrNeutral = textInfo.score >= -0.05 || textInfo.isDefensiveOk;

  // 유형 1: 억지 미소형 (Non-Duchenne: 입꼬리 AU12만 높고 눈가 AU6 결여)
  if (textPositiveOrNeutral && snap.isFakeSmile) {
    return {
      isIncongruent: true,
      type: '억지 미소형 (Non-Duchenne Masking)',
      title: '언어–비언어 불일치 감지 · 억지 미소형 (AU6 결여)',
      reason: `텍스트는 "${textInfo.label}"이나 입꼬리(AU12 ${snap.au12.toFixed(2)}) 대비 눈가 근육(AU6 ${snap.au6.toFixed(2)})이 활성화되지 않은 사회적 미소가 감지되었습니다.`
    };
  }

  // 유형 2: 감정 억압형 (Emotional Masking: 말은 괜찮다지만 표정 Valence 저하 또는 AU4·슬픔 높음)
  if (textPositiveOrNeutral && (faceV < -0.14 || snap.au4 > 0.38 || snap.sadComposite > 0.30)) {
    return {
      isIncongruent: true,
      type: '감정 억압형 (Emotional Masking)',
      title: '언어–비언어 불일치 감지 · 감정 억압형',
      reason: `발화는 "${textInfo.label}" 방향이지만, 안면 표정은 Valence ${faceV.toFixed(2)} · 미간 긴장(AU4 ${snap.au4.toFixed(2)}) · 피로(${snap.fatigue.toFixed(2)})로 부정적 부담이 포착되었습니다.`
    };
  }

  // 유형 3: 고각성 과부하형 (타이핑 수정 마찰 급증 또는 음성 한숨/고에너지 + 부정·긴장 표정)
  if (textInfo.score >= -0.15 && (typingFriction >= 0.32 || snap.sighCount >= 2 || snap.voiceEnergy >= 55) && (faceA > 0.25 && faceV < 0)) {
    return {
      isIncongruent: true,
      type: '고각성 과부하형 (Cognitive Overload)',
      reason: `텍스트는 차분해 보이나 타이핑 수정 빈도(${Math.round(typingFriction * 100)}%) 및 청각·표정 각성도(A ${faceA.toFixed(2)})에서 인지적 과부하가 감지되었습니다.`,
      title: '언어–비언어 불일치 감지 · 고각성 과부하형'
    };
  }

  return {
    isIncongruent: false,
    type: '없음 (Congruent)',
    title: '언어–비언어 정서 일치 (Congruent)',
    reason: '비언어적 표정·청각 신호와 발화 텍스트의 정서 방향이 자연스럽게 조화를 이루고 있습니다.'
  };
}

// 3. 실시간 감정 변수를 주입하는 동적 System Prompt 생성기
export function buildDynamicSystemPrompt({ taskName, snap, textInfo, typingFriction, incongruence }) {
  return `[ROLE]
당신은 야간 학습·코딩 중 번아웃을 예방하는 멀티모달 정서 케어 AI 'FlowMate'입니다.
기계적인 해결책("매뉴얼을 읽으세요")을 바로 던지지 말고, 학습자의 비언어적 정서 상태를 먼저 공감한 뒤 실행 가능한 작은 회복 행동으로 안내하세요.

[REAL-TIME AFFECTIVE CONTEXT]
- 현재 학습 과제: ${taskName || '학습 및 코딩 작업'}
- 안면 감정 상태: ${snap.emotionLabel} (${snap.quadLabel})
- 2D 정서 좌표 (Russell): Valence=${snap.valence.toFixed(2)} (-1~+1), Arousal=${snap.arousal.toFixed(2)} (-1~+1), Flow대역=${snap.inFlow ? '유지' : '이탈'}
- FACS 근육 지표: AU4(찌푸림)=${snap.au4.toFixed(2)}, AU6(눈가)=${snap.au6.toFixed(2)}, AU12(입꼬리)=${snap.au12.toFixed(2)}, AU15(하강)=${snap.au15.toFixed(2)}, 뒤센미소=${snap.duchenne.toFixed(2)}, 억지미소=${snap.isFakeSmile}, 피로도=${snap.fatigue.toFixed(2)}
- 청각·행동 채널: 음성 에너지=${snap.voiceEnergy}dB, 한숨 감지=${snap.sighCount}회, 타이핑 수정 마찰=${Math.round(typingFriction * 100)}%
- 텍스트 감성: ${textInfo.label} (점수=${textInfo.score})
- 표정-텍스트 불일치 여부: ${incongruence.isIncongruent} (유형: ${incongruence.type})

[RESPONSE POLICY]
1. 불일치가 true인 경우: 텍스트의 "괜찮다"는 말만 액면가로 받지 말고, "${incongruence.type}" 근거를 부드럽고 비판단적으로 짚어 속마음을 꺼낼 수 있도록 심층 공감하세요.
2. 좌절(frustration) 또는 번아웃(burnout) 상태인 경우: 인지 부담을 줄이기 위해 답변을 2~3문장으로 간결하게 작성하고, 상황에 맞는 도구(breathing | ambient_sound | task_splitter | break_timer) 중 1개를 반드시 추천하세요.
3. 안정적 몰입(flow) 또는 활력(excited) 상태인 경우: 몰입을 방해하지 않도록 짧고 따뜻하게 격려하세요(recommended_tool은 "none").
4. 의학적 진단이나 처방 표현은 절대 금지합니다.

[OUTPUT FORMAT - VALID JSON ONLY]
{
  "empathy_reply": "사용자에게 전달할 한국어 공감 및 안내 메시지 (2~3문장)",
  "tone": "gentle_probe | warm_calm | concise_focus | encouraging",
  "detected_insight": "XAI 투명성 패널에 표시할 1문장 판단 근거",
  "recommended_tool": "breathing | ambient_sound | task_splitter | break_timer | none",
  "suggested_ui_mode": "calm_dim | keep_current"
}`;
}

// 4. Gemini 2.5 Flash 클라이언트 + API 키 미입력 시 내장 스마트 데모 폴백
export class GeminiClient {
  constructor() {
    this.apiKey = sessionStorage.getItem(STORAGE_KEY) || '';
    this.history = []; // 최근 대화 기록 (최대 6턴)
  }

  hasKey() {
    return this.apiKey.trim().length > 10;
  }

  setApiKey(key) {
    this.apiKey = (key || '').trim();
    if (this.apiKey) {
      sessionStorage.setItem(STORAGE_KEY, this.apiKey);
    } else {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  }

  getApiKey() {
    return this.apiKey;
  }

  clearHistory() {
    this.history = [];
  }

  async sendMessage({ userText, context }) {
    const systemPrompt = buildDynamicSystemPrompt(context);

    // API 키가 없으면 내장 스마트 데모 엔진으로 즉시 응답
    if (!this.hasKey()) {
      const demo = this.generateDemoResponse(userText, context);
      this.pushHistory(userText, demo.empathy_reply);
      return { ...demo, source: 'demo', systemPrompt };
    }

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
      const contents = [
        ...this.history,
        { role: 'user', parts: [{ text: userText }] }
      ];

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.7,
            responseMimeType: 'application/json'
          }
        })
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = rawText.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);

      const normalized = {
        empathy_reply: parsed.empathy_reply || '지금 느끼시는 마음을 들려주셔서 고마워요. 잠시 숨을 고르고 천천히 이어가 볼까요?',
        tone: parsed.tone || 'warm_calm',
        detected_insight: parsed.detected_insight || context.incongruence.reason,
        recommended_tool: parsed.recommended_tool || 'none',
        suggested_ui_mode: parsed.suggested_ui_mode || 'keep_current',
        source: 'gemini',
        systemPrompt
      };

      this.pushHistory(userText, normalized.empathy_reply);
      return normalized;
    } catch (err) {
      console.warn('Gemini API 호출 실패 → 스마트 데모 폴백 전환:', err);
      const fallback = this.generateDemoResponse(userText, context);
      this.pushHistory(userText, fallback.empathy_reply);
      return {
        ...fallback,
        source: 'fallback',
        errorNote: err.message,
        systemPrompt
      };
    }
  }

  pushHistory(userText, aiReply) {
    this.history.push({ role: 'user', parts: [{ text: userText }] });
    this.history.push({ role: 'model', parts: [{ text: aiReply }] });
    if (this.history.length > 12) this.history = this.history.slice(-12);
  }

  // API 키 없이도 3유형 불일치와 4사분면 정서를 정교하게 시연하는 내장 엔진
  generateDemoResponse(userText, { taskName, snap, incongruence }) {
    const shortTask = taskName ? `‘${taskName}’` : '지금 과제';

    if (incongruence.isIncongruent) {
      if (incongruence.type.includes('억지 미소')) {
        return {
          empathy_reply: `말씀은 괜찮다고 웃어 보이셨지만, 눈가 근육(AU6)은 굳어 있고 피로가 꽤 쌓여 보여요. ${shortTask} 앞에서 굳이 괜찮은 척 애쓰지 않으셔도 돼요—딱 60초만 눈을 쉬며 박스 호흡으로 긴장을 먼저 풀어볼까요?`,
          tone: 'gentle_probe',
          detected_insight: `억지 미소형 불일치 감지(AU12 ${snap.au12.toFixed(2)} vs AU6 ${snap.au6.toFixed(2)}): 방어적 괜찮음 이면의 피로를 짚고 안구·호흡 이완을 제안함.`,
          recommended_tool: 'breathing',
          suggested_ui_mode: 'calm_dim'
        };
      }
      if (incongruence.type.includes('과부하')) {
        return {
          empathy_reply: `문장은 담담하게 적어 주셨지만 타이핑을 지웠다 쓰는 흐름과 표정 긴장도에서 머리가 많이 과열된 신호가 보여요. 지금 바로 해결하려 밀어붙이기보다, 빗소리 사운드로 호흡을 가라앉히고 문제를 3단계로 작게 쪼개 볼까요?`,
          tone: 'gentle_probe',
          detected_insight: `고각성 과부하 불일치 감지(Arousal ${snap.arousal.toFixed(2)}): 인지 부하를 줄이기 위해 청각 진정 및 5분 과제 분해기를 제안함.`,
          recommended_tool: 'task_splitter',
          suggested_ui_mode: 'calm_dim'
        };
      }
      // 감정 억압형 (Emotional Masking)
      return {
        empathy_reply: `“괜찮다”고 말씀해 주셨지만, 미간 긴장(AU4 ${snap.au4.toFixed(2)})과 가라앉은 표정(Valence ${snap.valence.toFixed(2)})에서 꽤 지쳐 계신 마음이 느껴져요. ${shortTask} 때문에 혼자 밤새며 버티려 하시는 건 아닌가요? 지금 막힌 부분만 5분 단위로 아주 작게 나눠 드릴게요.`,
        tone: 'gentle_probe',
        detected_insight: `감정 억압형 불일치 감지(텍스트 방어적 긍정 vs 안면 Valence ${snap.valence.toFixed(2)}, AU4 ${snap.au4.toFixed(2)}): 심층 공감(gentle_probe) 톤과 과제 분해 도구를 활성화함.`,
        recommended_tool: 'task_splitter',
        suggested_ui_mode: 'calm_dim'
      };
    }

    if (snap.quad === 'frustration') {
      return {
        empathy_reply: `에러나 막힘이 반복되면 누구든 답답하고 긴장이 올라올 수밖에 없어요. 지금 각성도(Arousal ${snap.arousal.toFixed(2)})가 꽤 높아져 있으니, 4-4-4-4 박스 호흡으로 심박을 1분만 낮춘 뒤 다시 코드를 보면 의외로 실마리가 잘 보일 거예요.`,
        tone: 'warm_calm',
        detected_insight: `제2사분면 좌절·고각성(V ${snap.valence.toFixed(2)}, A ${snap.arousal.toFixed(2)}) 감지: 짧은 위로와 호흡 안정 도구(breathing) 제안.`,
        recommended_tool: 'breathing',
        suggested_ui_mode: 'calm_dim'
      };
    }

    if (snap.quad === 'burnout') {
      return {
        empathy_reply: `피로도(${Math.round(snap.fatigue * 100)}%)와 처진 정서가 함께 높아져 있어서 집중 효율이 떨어지기 쉬운 구간이에요. 억지로 화면을 붙잡기보다 딱 3분만 화면에서 눈을 떼고 짧은 휴식을 취해 보시는 걸 권해드려요.`,
        tone: 'warm_calm',
        detected_insight: `제3사분면 번아웃·피로(V ${snap.valence.toFixed(2)}, Fatigue ${snap.fatigue.toFixed(2)}) 감지: 6주차 지능적 대응 원칙에 따라 휴식 타이머(break_timer) 제안.`,
        recommended_tool: 'break_timer',
        suggested_ui_mode: 'calm_dim'
      };
    }

    if (snap.quad === 'excited' || userText.includes('해결') || userText.includes('성공')) {
      return {
        empathy_reply: `와, 정말 고생 많으셨어요! 표정에서도 진정한 성취감(Valence ${snap.valence.toFixed(2)})이 그대로 드러나네요. 이 좋은 리듬 그대로 가볍게 정리하고 다음 단계로 넘어가 볼까요?`,
        tone: 'encouraging',
        detected_insight: `제1사분면 활력·성취(V ${snap.valence.toFixed(2)}, A ${snap.arousal.toFixed(2)}) 감지: 긍정 정서 강화(encouraging) 톤 유지.`,
        recommended_tool: 'none',
        suggested_ui_mode: 'keep_current'
      };
    }

    return {
      empathy_reply: `지금 차분하게 Flow 대역(Valence ${snap.valence.toFixed(2)})을 잘 유지하고 계시네요! 몰입을 깨뜨리지 않도록 옆에서 조용히 지켜보고 있을게요—혹시 막히는 순간이 오면 언제든 불러 주세요.`,
      tone: 'concise_focus',
      detected_insight: `제4사분면 Flow Channel 안정 유지: Affective UX 비간섭성 원칙에 따라 간결한 응답만 제공함.`,
      recommended_tool: 'none',
      suggested_ui_mode: 'keep_current'
    };
  }
}