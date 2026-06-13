/**
 * Procedural underwater soundscape — zero audio assets.
 *
 * Everything is synthesized with WebAudio:
 *   - a low filtered-noise bed (deep water rumble) whose filter slowly
 *     drifts, so it never sounds like a loop
 *   - occasional soft bubble blips at random intervals
 *   - pop(): a brighter "blub" played when a creature enters the tank
 *
 * Browsers only allow audio after a user gesture, so enable() must be
 * called from a click handler. disable() tears the whole graph down.
 */

export class Ambience {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private blipTimer: number | null = null;

  get enabled(): boolean {
    return this.ctx !== null;
  }

  async enable(): Promise<void> {
    if (this.ctx) return;
    const ctx = new AudioContext();
    await ctx.resume();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    this.master = master;

    // Noise bed: brown-ish noise (integrated white) through a slowly
    // wandering lowpass = the muffled "pressure" of being underwater.
    const seconds = 2;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.5;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 420;
    lowpass.Q.value = 0.7;

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 160;
    lfo.connect(lfoGain);
    lfoGain.connect(lowpass.frequency);

    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.05;

    noise.connect(lowpass);
    lowpass.connect(bedGain);
    bedGain.connect(master);
    noise.start();
    lfo.start();

    this.scheduleBlip();
  }

  disable(): void {
    if (this.blipTimer !== null) {
      window.clearTimeout(this.blipTimer);
      this.blipTimer = null;
    }
    void this.ctx?.close();
    this.ctx = null;
    this.master = null;
  }

  /** A clearly audible "blub" for when a creature joins the tank. */
  pop(): void {
    this.bubble(0.25);
  }

  /** Quiet ambient bubble at a random moment, then schedule the next. */
  private scheduleBlip(): void {
    this.blipTimer = window.setTimeout(() => {
      this.bubble(0.05 + Math.random() * 0.04);
      this.scheduleBlip();
    }, 2500 + Math.random() * 4500);
  }

  /** One rising sine chirp with a fast envelope = a bubble. */
  private bubble(volume: number): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;

    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    const f0 = 250 + Math.random() * 350;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(f0 * 2.8, t0 + 0.12);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);

    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + 0.2);
  }
}
