// Synthesised foundry: a low furnace hum, the rush of a pour, the knock of the press. Off by default.
import { clock } from '../scene/live';
import { useStore } from '../state/store';

export function startSound(): () => void {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 0.5;
  master.connect(ctx.destination);

  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = noise.getChannelData(0);
  let last = 0;
  for (let i = 0; i < data.length; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    data[i] = last * 3.5;
  }
  const loop = (type: BiquadFilterType, freq: number, gain: number) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(filter).connect(g).connect(master);
    src.start();
    return g;
  };
  loop('lowpass', 140, 0.35);
  const rush = loop('bandpass', 900, 0);

  const knock = () => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(130, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(45, ctx.currentTime + 0.18);
    g.gain.setValueAtTime(0.5, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(g).connect(master);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
  };

  const timer = setInterval(() => {
    const { pour, stepIndex } = useStore.getState();
    const kind = pour && clock.playing ? pour.steps[stepIndex]?.kind : null;
    rush.gain.setTargetAtTime(kind === 'gate' || kind === 'cast' || kind === 'sieve' ? 0.22 : 0, ctx.currentTime, 0.15);
  }, 90);
  const unsubscribe = useStore.subscribe((s, p) => {
    if (s.stepIndex !== p.stepIndex && s.pour?.steps[s.stepIndex]?.kind === 'press') knock();
  });
  return () => {
    clearInterval(timer);
    unsubscribe();
    void ctx.close();
  };
}
