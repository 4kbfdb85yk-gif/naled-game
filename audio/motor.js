// Синтез мотора: вспышки в цилиндрах гонят волну по выпускной трубе, отдельно слышны впуск и клапаны.
// Выход 0 — выхлоп, выход 1 — моторный отсек.
const OFFSET = [0, 0.16, -0.06, 0.2, -0.1, 0.07, 0.14, -0.04];
const WEIGHT = [1, 0.82, 0.95, 0.76, 1.06, 0.88, 0.98, 0.84];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

class Motor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: "k-rate" });
    return [
      { name: "rpm", defaultValue: 900, minValue: 60, maxValue: 14000 },
      { name: "load", defaultValue: 0, minValue: 0, maxValue: 1 },
      k("cyl", 4, 1, 12),
      k("rough", 0, 0, 1), // неравные вспышки: «бурление» оппозитника
      k("pipe", 1, 0.4, 2.5), // длина выхлопа
      k("bright", 1, 0.3, 2),
      k("limit", 20000, 500, 20000), // отсечка
      k("pop", 0, 0, 1), // хлопки при сбросе газа
      k("bang", 0, 0, 1e9), // счётчик: выстрел в выхлоп
      k("start", 0, 0, 1e9), // счётчик: запуск стартером
    ];
  }

  constructor() {
    super();
    this.cycle = 0;
    this.slot = -1;
    this.wait = -1;
    this.period = 1000;
    this.amp = 0;
    this.e1 = 0;
    this.e2 = 0;
    this.k1 = 0.99;
    this.k2 = 0.9;
    this.line = new Float32Array(8192);
    this.w = 0;
    this.damp = 0;
    this.body = 0;
    this.burst = 0;
    this.burstK = 0.99;
    this.thump = 0;
    this.thumpPh = 0;
    this.intake = 0;
    this.tick = 0;
    this.prev = 0;
    this.cut = 0;
    this.starter = 0;
    this.starterPh = 0;
    this.lastBang = 0;
    this.lastStart = 0;
    this.dc = [0, 0, 0, 0];
    this.states = [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0, 0]);
  }

  band(freq, q) {
    const w = (2 * Math.PI * Math.min(freq, sampleRate * 0.45)) / sampleRate;
    const al = Math.sin(w) / (2 * q);
    const a0 = 1 + al;
    return [al / a0, (-2 * Math.cos(w)) / a0, (1 - al) / a0];
  }
  run(s, c, x) {
    const y = c[0] * (x - s[1]) - c[1] * s[2] - c[2] * s[3];
    s[1] = s[0];
    s[0] = x;
    s[3] = s[2];
    s[2] = y;
    return y;
  }
  shot(size, seconds) {
    this.burst = Math.max(this.burst, size);
    this.burstK = Math.exp(-1 / (seconds * sampleRate));
  }

  process(_, outputs, p) {
    const ex = outputs[0] && outputs[0][0];
    const bay = outputs[1] && outputs[1][0];
    if (!ex) return true;
    const sr = sampleRate;
    const cyl = Math.round(p.cyl[0]);
    const rough = p.rough[0];
    const bright = p.bright[0];
    const limit = p.limit[0];
    const pop = p.pop[0];
    if (p.bang[0] > this.lastBang) {
      this.shot(2.4, 0.018);
      this.thump = 1;
    }
    this.lastBang = p.bang[0];
    if (p.start[0] > this.lastStart) this.starter = Math.floor(0.75 * sr);
    this.lastStart = p.start[0];

    const len = Math.round(clamp(p.pipe[0] * 0.0076 * sr, 32, 8000));
    const m1 = this.band(88 * bright, 1.5);
    const m2 = this.band(196 * bright, 2.1);
    const m3 = this.band(445 * bright, 2.3);
    const m4 = this.band(940 * bright, 2.4);
    const m5 = this.band(2050 * bright, 2.6);
    const load0 = p.load[0];
    const inlet = this.band(330 + p.rpm[0] * 0.085, 1.1);
    const open = 1 - Math.exp((-2 * Math.PI * (650 + 3600 * load0 * bright)) / sr);
    const inK = Math.exp(-1 / (0.006 * sr));
    const thK = Math.exp(-1 / (0.045 * sr));

    for (let i = 0; i < ex.length; i++) {
      let rpm = p.rpm.length > 1 ? p.rpm[i] : p.rpm[0];
      let load = p.load.length > 1 ? p.load[i] : load0;
      const starting = this.starter > 0;
      if (starting) {
        this.starter--;
        rpm = 230 + 50 * Math.sin(this.starter * 0.0021);
        load = 0.2;
        if (this.starter === 0) {
          this.shot(1.1, 0.02);
          this.thump = 0.7;
        }
      }
      this.cycle += rpm / 120 / sr;
      if (this.cycle >= 1) this.cycle -= 1;
      const slot = (this.cycle * cyl) | 0;
      if (slot !== this.slot) {
        this.slot = slot;
        this.period = (sr * 120) / Math.max(rpm, 120) / cyl;
        this.wait = Math.max(0, Math.round(rough * OFFSET[slot % 8] * this.period));
      }
      if (this.wait === 0) {
        const limiting = rpm > limit && load > 0.3;
        if (limiting) this.cut = (this.cut + 1) % 7;
        if (limiting && this.cut < 4) {
          if (Math.random() < 0.16) this.shot(1.3, 0.008);
        } else {
          this.amp = WEIGHT[slot % 8] * (0.9 + 0.2 * Math.random()) * (0.4 + 0.6 * load);
          this.e1 = 1;
          this.e2 = 1;
          const tau = clamp(0.34 * this.period, 0.0009 * sr, 0.0075 * sr);
          this.k1 = Math.exp(-1 / tau);
          this.k2 = Math.exp(-1 / (tau * 0.22));
          this.tick = 1;
        }
        this.intake = 1;
      }
      if (this.wait >= 0) this.wait--;

      this.e1 *= this.k1;
      this.e2 *= this.k2;
      const pulse = (this.e1 - this.e2) * this.amp;
      const nz = Math.random() * 2 - 1;
      let exc = pulse * (1.7 + nz * (0.3 + 0.75 * load));
      if (pop > 0 && Math.random() < (pop * 9) / sr) this.shot(0.6 + Math.random() * 1.1, 0.004 + Math.random() * 0.006);
      if (this.burst > 0.002) {
        exc += (Math.random() * 2 - 1) * this.burst * 1.5;
        this.burst *= this.burstK;
      }
      if (this.thump > 0.002) {
        this.thumpPh += (2 * Math.PI * 64) / sr;
        exc += Math.sin(this.thumpPh) * this.thump * 1.6;
        this.thump *= thK;
      }
      // труба: открытый конец отражает волну с переворотом
      this.damp += (this.line[(this.w - len + 8192) & 8191] - this.damp) * 0.45;
      const y = exc - this.damp * 0.6;
      this.line[this.w] = y;
      this.w = (this.w + 1) & 8191;
      this.body += (y - this.body) * open;
      let s = this.run(this.states[0], m1, y) * 1.6 + this.run(this.states[1], m2, y) * 1.9 + this.run(this.states[2], m3, y) * 1.8 + this.body * 0.55;
      s += this.run(this.states[4], m4, y) * (1 + 1.3 * load) + this.run(this.states[5], m5, y) * (0.7 + 1.2 * load);
      s = Math.tanh(s * (0.8 + 1.5 * load));
      const d = this.dc;
      d[1] = s - d[0] + 0.996 * d[1];
      d[0] = s;
      ex[i] = d[1] * 0.62;

      if (bay) {
        this.intake *= inK;
        const air = this.run(this.states[3], inlet, nz * (0.3 + this.intake)) * (0.08 + load * load) * 2.6;
        this.tick *= 0.88;
        const valves = (nz - this.prev) * this.tick * (0.24 - 0.1 * load);
        this.prev = nz;
        let b = air + valves + pulse * 0.5;
        if (starting) {
          this.starterPh += (2 * Math.PI * (175 + 40 * Math.sin(this.cycle * 2 * Math.PI * cyl))) / sr;
          b += Math.sin(this.starterPh) * 0.14 + Math.sin(this.starterPh * 3.02) * 0.06 + nz * 0.03;
        }
        const t = Math.tanh(b);
        d[3] = t - d[2] + 0.996 * d[3];
        d[2] = t;
        bay[i] = d[3] * 0.7;
      }
    }
    return true;
  }
}
registerProcessor("motor", Motor);
