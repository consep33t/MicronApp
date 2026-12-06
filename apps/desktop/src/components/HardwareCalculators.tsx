import { useMemo, useState } from 'react';

const E24_BASE = [
  1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0,
  3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1,
];

function nextStandardE24(ohms: number): number {
  if (!Number.isFinite(ohms) || ohms <= 0) return 0;
  const exp = Math.floor(Math.log10(ohms));
  const decade = 10 ** exp;
  const mantissa = ohms / decade;
  for (const val of E24_BASE) {
    if (val + 1e-9 >= mantissa) {
      return Number((val * decade).toPrecision(3));
    }
  }
  return Number((1.0 * decade * 10).toPrecision(3));
}

function formatOhms(ohms: number): string {
  if (!Number.isFinite(ohms) || ohms <= 0) return '—';
  if (ohms >= 1_000_000) return `${(ohms / 1_000_000).toFixed(2)} MΩ`;
  if (ohms >= 1_000) return `${(ohms / 1_000).toFixed(2)} kΩ`;
  return `${ohms.toFixed(1)} Ω`;
}

export function HardwareCalculators() {
  // 1. LED Resistor
  const [ledVs, setLedVs] = useState('3.3');
  const [ledVf, setLedVf] = useState('2.0');
  const [ledMa, setLedMa] = useState('15');

  // 2. Voltage Divider (default 5V -> 3.214V safe for 3.3V GPIO)
  const [divVin, setDivVin] = useState('5.0');
  const [divR1k, setDivR1k] = useState('1.0');
  const [divR2k, setDivR2k] = useState('1.8');

  // 3. I2C Pull-Up
  const [i2cVcc, setI2cVcc] = useState('3.3');
  const [i2cCbPf, setI2cCbPf] = useState('100');
  const [i2cMode, setI2cMode] = useState<'standard' | 'fast'>('fast');

  // 4. Battery Life
  const [batMah, setBatMah] = useState('2000');
  const [batActiveMa, setBatActiveMa] = useState('120');
  const [batActiveSec, setBatActiveSec] = useState('5');
  const [batSleepUa, setBatSleepUa] = useState('30');
  const [batSleepSec, setBatSleepSec] = useState('295');
  const [batEff, setBatEff] = useState('0.85');

  // 5. ESP32 LEDC PWM
  const [pwmClockMhz, setPwmClockMhz] = useState('80');
  const [pwmFreqHz, setPwmFreqHz] = useState('5000');

  const ledCalc = useMemo(() => {
    const vs = Number(ledVs);
    const vf = Number(ledVf);
    const ma = Number(ledMa);
    if (!Number.isFinite(vs) || !Number.isFinite(vf) || !Number.isFinite(ma) || ma <= 0) {
      return { valid: false, msg: 'Enter valid positive numbers.' };
    }
    if (vs <= vf) {
      return { valid: false, msg: 'Supply voltage Vs must exceed LED forward voltage Vf.' };
    }
    const exactOhm = (vs - vf) / (ma / 1000);
    const stdOhm = nextStandardE24(exactOhm);
    const actualMa = ((vs - vf) / stdOhm) * 1000;
    const powerMw = ((vs - vf) * (vs - vf)) / stdOhm * 1000;
    const rating = powerMw <= 60 ? '1/8 W' : powerMw <= 125 ? '1/4 W' : powerMw <= 250 ? '1/2 W' : '1 W+';
    return { valid: true, exactOhm, stdOhm, actualMa, powerMw, rating };
  }, [ledVs, ledVf, ledMa]);

  const divCalc = useMemo(() => {
    const vin = Number(divVin);
    const r1 = Number(divR1k) * 1000;
    const r2 = Number(divR2k) * 1000;
    if (!Number.isFinite(vin) || !Number.isFinite(r1) || !Number.isFinite(r2) || r1 <= 0 || r2 <= 0) {
      return { valid: false };
    }
    const vout = vin * (r2 / (r1 + r2));
    const currentMa = (vin / (r1 + r2)) * 1000;
    const rth = (r1 * r2) / (r1 + r2);
    const adc12 = Math.min(4095, Math.max(0, Math.round((vout / 3.3) * 4095)));
    const safe3v3 = vout <= 3.31;
    return { valid: true, vout, currentMa, rth, adc12, safe3v3 };
  }, [divVin, divR1k, divR2k]);

  const i2cCalc = useMemo(() => {
    const vcc = Number(i2cVcc);
    const cbF = Number(i2cCbPf) * 1e-12;
    if (!Number.isFinite(vcc) || !Number.isFinite(cbF) || vcc <= 0.5 || cbF <= 0) {
      return { valid: false };
    }
    const rMin = (vcc - 0.4) / 0.003; // NXP UM10204: VOL=0.4V, IOL=3mA
    const trNs = i2cMode === 'fast' ? 300e-9 : 1000e-9;
    const rMax = trNs / (0.8473 * cbF);
    const feasible = rMax >= rMin;
    const midTarget = feasible ? Math.sqrt(rMin * rMax) : rMin;
    const recommended = nextStandardE24(Math.max(rMin, Math.min(rMax, midTarget)));
    const sinkMa = ((vcc - 0.4) / Math.max(1, recommended)) * 1000;
    return { valid: true, rMin, rMax, feasible, recommended, sinkMa };
  }, [i2cVcc, i2cCbPf, i2cMode]);

  const batCalc = useMemo(() => {
    const mah = Number(batMah);
    const actMa = Number(batActiveMa);
    const actS = Number(batActiveSec);
    const slpUa = Number(batSleepUa);
    const slpS = Number(batSleepSec);
    const eff = Number(batEff);
    const period = actS + slpS;
    if (
      !Number.isFinite(mah) ||
      !Number.isFinite(actMa) ||
      !Number.isFinite(actS) ||
      !Number.isFinite(slpUa) ||
      !Number.isFinite(slpS) ||
      !Number.isFinite(eff) ||
      mah <= 0 ||
      period <= 0 ||
      eff <= 0 ||
      eff > 1
    ) {
      return { valid: false };
    }
    const slpMa = slpUa / 1000;
    const avgMa = (actMa * actS + slpMa * slpS) / period;
    const dutyPct = (actS / period) * 100;
    const usableMah = mah * eff;
    const hours = avgMa > 0 ? usableMah / avgMa : 0;
    const days = hours / 24;
    return { valid: true, avgMa, dutyPct, hours, days };
  }, [batMah, batActiveMa, batActiveSec, batSleepUa, batSleepSec, batEff]);

  const pwmCalc = useMemo(() => {
    const clkHz = Number(pwmClockMhz) * 1_000_000;
    const freq = Number(pwmFreqHz);
    if (!Number.isFinite(clkHz) || !Number.isFinite(freq) || clkHz <= 0 || freq <= 0 || freq >= clkHz) {
      return { valid: false };
    }
    const rawBits = Math.floor(Math.log2(clkHz / freq));
    const maxBits = Math.max(1, Math.min(20, rawBits));
    const steps = 2 ** maxBits;
    const stepPct = 100 / steps;
    const periodUs = 1_000_000 / freq;
    return { valid: true, maxBits, steps, stepPct, periodUs };
  }, [pwmClockMhz, pwmFreqHz]);

  return (
    <div className="iot-pane" data-testid="hw-calculators-pane" style={{ gap: 12 }}>
      <div className="hint-text">
        Offline deterministic bench calculators for daily ESP32/Arduino hardware work (NXP UM10204 I2C, E24 resistor
        series, ESP32 LEDC timer math).
      </div>

      {/* 1. LED Current-Limiting Resistor */}
      <div className="wb-section" data-testid="calc-led">
        <div className="wb-section-title">
          <span>1. LED Resistor</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0, flexWrap: 'nowrap' }}>
            <button type="button" className="btn-sm" onClick={() => setLedVf('2.0')}>
              Red 2.0V
            </button>
            <button type="button" className="btn-sm" onClick={() => setLedVf('2.1')}>
              Grn 2.1V
            </button>
            <button type="button" className="btn-sm" onClick={() => setLedVf('3.1')}>
              Blu/Wht 3.1V
            </button>
          </div>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Supply Vs (V)
            <input className="text-input tabular-nums" value={ledVs} onChange={(e) => setLedVs(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            LED Vf (V)
            <input className="text-input tabular-nums" value={ledVf} onChange={(e) => setLedVf(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            Target If (mA)
            <input className="text-input tabular-nums" value={ledMa} onChange={(e) => setLedMa(e.target.value)} />
          </label>
        </div>
        {ledCalc.valid ? (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', fontSize: 12, gap: 10 }}>
            <span className="badge-ok">E24 Standard: {formatOhms(ledCalc.stdOhm!)}</span>
            <span>Exact: {formatOhms(ledCalc.exactOhm!)}</span>
            <span>Actual: {ledCalc.actualMa!.toFixed(1)} mA</span>
            <span>Power: {ledCalc.powerMw!.toFixed(1)} mW ({ledCalc.rating})</span>
          </div>
        ) : (
          <div className="diag-item">{ledCalc.msg}</div>
        )}
      </div>

      {/* 2. Voltage Divider */}
      <div className="wb-section" data-testid="calc-divider">
        <div className="wb-section-title">
          <span>2. Voltage Divider</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0, flexWrap: 'nowrap' }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                setDivVin('5.0');
                setDivR1k('1.0');
                setDivR2k('1.8');
              }}
            >
              5V→3.2V
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                setDivVin('12.0');
                setDivR1k('30');
                setDivR2k('10');
              }}
            >
              12V→3.0V
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                setDivVin('4.2');
                setDivR1k('100');
                setDivR2k('100');
              }}
            >
              LiPo 4.2V
            </button>
          </div>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Vin (V)
            <input className="text-input tabular-nums" value={divVin} onChange={(e) => setDivVin(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            R1 Top (kΩ)
            <input className="text-input tabular-nums" value={divR1k} onChange={(e) => setDivR1k(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            R2 Bottom (kΩ)
            <input className="text-input tabular-nums" value={divR2k} onChange={(e) => setDivR2k(e.target.value)} />
          </label>
        </div>
        {divCalc.valid && (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', fontSize: 12, gap: 10 }}>
            <span className={divCalc.safe3v3 ? 'badge-ok' : 'badge-danger'}>
              Vout: {divCalc.vout!.toFixed(3)} V ({divCalc.safe3v3 ? '3.3V SAFE' : '> 3.3V HAZARD'})
            </span>
            <span>I: {divCalc.currentMa!.toFixed(2)} mA</span>
            <span>Zout: {formatOhms(divCalc.rth!)}</span>
            <span>ESP32 ADC: ~{divCalc.adc12} / 4095</span>
          </div>
        )}
      </div>

      {/* 3. I2C Pull-Up Resistor */}
      <div className="wb-section" data-testid="calc-i2c">
        <div className="wb-section-title">
          <span>3. I2C Pull-Up (UM10204)</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0, flexWrap: 'nowrap' }}>
            <button
              type="button"
              className={i2cMode === 'standard' ? 'btn-sm tab-active' : 'btn-sm'}
              onClick={() => setI2cMode('standard')}
            >
              100 kHz
            </button>
            <button
              type="button"
              className={i2cMode === 'fast' ? 'btn-sm tab-active' : 'btn-sm'}
              onClick={() => setI2cMode('fast')}
            >
              400 kHz
            </button>
          </div>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Bus Vcc (V)
            <input className="text-input tabular-nums" value={i2cVcc} onChange={(e) => setI2cVcc(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            Bus Capacitance Cb (pF)
            <input className="text-input tabular-nums" value={i2cCbPf} onChange={(e) => setI2cCbPf(e.target.value)} />
          </label>
        </div>
        {i2cCalc.valid && (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', fontSize: 12, gap: 10 }}>
            <span className={i2cCalc.feasible ? 'badge-ok' : 'badge-danger'}>
              {i2cCalc.feasible ? `Recommended: ${formatOhms(i2cCalc.recommended!)}` : 'Cb too high for speed'}
            </span>
            <span>Min: {formatOhms(i2cCalc.rMin!)}</span>
            <span>Max: {formatOhms(i2cCalc.rMax!)}</span>
            <span>Sink: {i2cCalc.sinkMa!.toFixed(2)} mA</span>
          </div>
        )}
      </div>

      {/* 4. Battery & Deep-Sleep Runtime */}
      <div className="wb-section" data-testid="calc-battery">
        <div className="wb-section-title">
          <span>4. Battery &amp; Deep-Sleep</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0, flexWrap: 'nowrap' }}>
            <button type="button" className="btn-sm" onClick={() => setBatMah('500')}>
              500mAh LiPo
            </button>
            <button type="button" className="btn-sm" onClick={() => setBatMah('2000')}>
              2000mAh 18650
            </button>
          </div>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Battery (mAh)
            <input className="text-input tabular-nums" value={batMah} onChange={(e) => setBatMah(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            Active (mA)
            <input
              className="text-input tabular-nums"
              value={batActiveMa}
              onChange={(e) => setBatActiveMa(e.target.value)}
            />
          </label>
          <label className="field-label flex-grow">
            Active (s)
            <input
              className="text-input tabular-nums"
              value={batActiveSec}
              onChange={(e) => setBatActiveSec(e.target.value)}
            />
          </label>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Sleep (µA)
            <input
              className="text-input tabular-nums"
              value={batSleepUa}
              onChange={(e) => setBatSleepUa(e.target.value)}
            />
          </label>
          <label className="field-label flex-grow">
            Sleep (s)
            <input
              className="text-input tabular-nums"
              value={batSleepSec}
              onChange={(e) => setBatSleepSec(e.target.value)}
            />
          </label>
          <label className="field-label flex-grow">
            Derating (0-1)
            <input className="text-input tabular-nums" value={batEff} onChange={(e) => setBatEff(e.target.value)} />
          </label>
        </div>
        {batCalc.valid && (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', fontSize: 12, gap: 10 }}>
            <span className="badge-ok">
              Runtime: {batCalc.days!.toFixed(1)} days ({batCalc.hours!.toFixed(0)} h)
            </span>
            <span>Avg: {batCalc.avgMa!.toFixed(2)} mA</span>
            <span>Duty: {batCalc.dutyPct!.toFixed(2)}%</span>
          </div>
        )}
      </div>

      {/* 5. ESP32 LEDC PWM Resolution */}
      <div className="wb-section" data-testid="calc-pwm">
        <div className="wb-section-title">
          <span>5. ESP32 LEDC PWM</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0, flexWrap: 'nowrap' }}>
            <button type="button" className="btn-sm" onClick={() => setPwmFreqHz('50')}>
              50Hz Servo
            </button>
            <button type="button" className="btn-sm" onClick={() => setPwmFreqHz('5000')}>
              5kHz LED
            </button>
            <button type="button" className="btn-sm" onClick={() => setPwmFreqHz('25000')}>
              25kHz Fan
            </button>
          </div>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            APB Clock (MHz)
            <input
              className="text-input tabular-nums"
              value={pwmClockMhz}
              onChange={(e) => setPwmClockMhz(e.target.value)}
            />
          </label>
          <label className="field-label flex-grow">
            PWM Freq (Hz)
            <input
              className="text-input tabular-nums"
              value={pwmFreqHz}
              onChange={(e) => setPwmFreqHz(e.target.value)}
            />
          </label>
        </div>
        {pwmCalc.valid && (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', fontSize: 12, gap: 10 }}>
            <span className="badge-ok">Max Resolution: {pwmCalc.maxBits}-bit</span>
            <span>Steps: {pwmCalc.steps!.toLocaleString()}</span>
            <span>Step: {pwmCalc.stepPct!.toFixed(4)}%</span>
            <span>Period: {pwmCalc.periodUs!.toFixed(1)} µs</span>
          </div>
        )}
      </div>
    </div>
  );
}
