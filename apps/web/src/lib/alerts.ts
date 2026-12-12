export function playAlertChime(severity: number) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = severity >= 4 ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(severity >= 4 ? 880 : 660, ctx.currentTime);
    gain.gain.setValueAtTime(0.16, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
  } catch {
    // Audio playback may require a prior user gesture depending on browser autoplay policy.
  }
}

export function vibrateWarning(severity: number) {
  if ('vibrate' in navigator) {
    navigator.vibrate(severity >= 4 ? [150, 75, 150] : [100, 60, 100]);
  }
}

export function speakText(message: string) {
  if (!('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.rate = 1.05;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Speech synthesis is optional across headless or restricted environments.
  }
}
