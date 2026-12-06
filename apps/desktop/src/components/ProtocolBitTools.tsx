import { useMemo, useState } from 'react';

function parseHexClean(str: string): { ok: true; bytes: number[] } | { ok: false; error: string } {
  const cleaned = str.replace(/0x/gi, '').replace(/[\s,;:-]+/g, '');
  if (!cleaned) return { ok: true, bytes: [] };
  if (cleaned.length % 2 !== 0) return { ok: false, error: 'Hex string must have even number of digits.' };
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) return { ok: false, error: 'Contains non-hex characters.' };
  const out: number[] = [];
  for (let i = 0; i < cleaned.length; i += 2) {
    out.push(parseInt(cleaned.slice(i, i + 2), 16));
  }
  return { ok: true, bytes: out };
}

function crc8Maxim(bytes: number[]): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0x8c : crc >>> 1;
    }
  }
  return crc & 0xff;
}

function crc16Modbus(bytes: number[]): number {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

function crc16CcittFalse(bytes: number[]): number {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

function crc32Ieee(bytes: number[]): number {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function ProtocolBitTools() {
  // 1. 32-bit Register Bitfield Grid
  const [regVal, setRegVal] = useState<number>(0x00000025);

  // 2. CRC & Checksum
  const [crcMode, setCrcMode] = useState<'hex' | 'ascii'>('hex');
  const [crcInput, setCrcInput] = useState('01 03 00 00 00 02');

  // 3. IEEE-754 Float32 <-> Hex
  const [floatInput, setFloatInput] = useState('25.75');

  // 4. Modbus-RTU Frame Builder & Checker
  const [mbSlave, setMbSlave] = useState('1');
  const [mbFc, setMbFc] = useState('3');
  const [mbAddr, setMbAddr] = useState('0');
  const [mbQty, setMbQty] = useState('2');
  const [mbVerifyHex, setMbVerifyHex] = useState('01 03 04 00 FA 01 90 CB A4');

  const toggleBit = (bitIdx: number) => {
    setRegVal((prev) => ((prev ^ (1 << bitIdx)) >>> 0));
  };

  const activeBitExpr = useMemo(() => {
    const parts: string[] = [];
    for (let b = 31; b >= 0; b--) {
      if (((regVal >>> b) & 1) === 1) parts.push(`(1UL << ${b})`);
    }
    return parts.length > 0 ? parts.join(' | ') : '0UL';
  }, [regVal]);

  const crcResult = useMemo(() => {
    let bytes: number[];
    if (crcMode === 'ascii') {
      bytes = Array.from(new TextEncoder().encode(crcInput));
    } else {
      const parsed = parseHexClean(crcInput);
      if (!parsed.ok) return { ok: false as const, error: parsed.error };
      bytes = parsed.bytes;
    }
    const c8 = crc8Maxim(bytes);
    const c16Mb = crc16Modbus(bytes);
    const c16Cc = crc16CcittFalse(bytes);
    const c32 = crc32Ieee(bytes);
    const xor8 = bytes.reduce((a, b) => a ^ b, 0);
    const sum8 = bytes.reduce((a, b) => (a + b) & 0xff, 0);
    const lo = c16Mb & 0xff;
    const hi = (c16Mb >> 8) & 0xff;
    const frameMb = [...bytes, lo, hi].map(hex2).join(' ');
    return {
      ok: true as const,
      len: bytes.length,
      c8: `0x${hex2(c8)}`,
      c16Mb: `0x${c16Mb.toString(16).toUpperCase().padStart(4, '0')}`,
      mbLe: `${hex2(lo)} ${hex2(hi)}`,
      frameMb,
      c16Cc: `0x${c16Cc.toString(16).toUpperCase().padStart(4, '0')}`,
      c32: `0x${c32.toString(16).toUpperCase().padStart(8, '0')}`,
      xor8: `0x${hex2(xor8)}`,
      sum8: `0x${hex2(sum8)}`,
    };
  }, [crcInput, crcMode]);

  const floatInfo = useMemo(() => {
    const val = Number(floatInput);
    if (!Number.isFinite(val)) return null;
    const buf = new ArrayBuffer(4);
    const dv = new DataView(buf);
    dv.setFloat32(0, val, false);
    const u32 = dv.getUint32(0, false);
    const b0 = dv.getUint8(0);
    const b1 = dv.getUint8(1);
    const b2 = dv.getUint8(2);
    const b3 = dv.getUint8(3);
    const sign = (u32 >>> 31) & 1;
    const exp = ((u32 >>> 23) & 0xff) - 127;
    const mant = u32 & 0x7fffff;
    return {
      beHex: `${hex2(b0)} ${hex2(b1)} ${hex2(b2)} ${hex2(b3)}`,
      leHex: `${hex2(b3)} ${hex2(b2)} ${hex2(b1)} ${hex2(b0)}`,
      cdabHex: `${hex2(b2)} ${hex2(b3)} ${hex2(b0)} ${hex2(b1)}`,
      u32Hex: `0x${u32.toString(16).toUpperCase().padStart(8, '0')}`,
      sign,
      exp,
      mantHex: `0x${mant.toString(16).toUpperCase().padStart(6, '0')}`,
    };
  }, [floatInput]);

  const modbusBuilt = useMemo(() => {
    const s = Number(mbSlave);
    const fc = Number(mbFc);
    const addr = Number(mbAddr);
    const qty = Number(mbQty);
    if (
      !Number.isInteger(s) || s < 0 || s > 247 ||
      !Number.isInteger(fc) || fc < 1 || fc > 6 ||
      !Number.isInteger(addr) || addr < 0 || addr > 65535 ||
      !Number.isInteger(qty) || qty < 0 || qty > 65535
    ) {
      return null;
    }
    const pdu = [s, fc, (addr >> 8) & 0xff, addr & 0xff, (qty >> 8) & 0xff, qty & 0xff];
    const crc = crc16Modbus(pdu);
    const frame = [...pdu, crc & 0xff, (crc >> 8) & 0xff];
    return {
      hex: frame.map(hex2).join(' '),
      cArr: `const uint8_t tx[8] = { ${frame.map((b) => `0x${hex2(b)}`).join(', ')} };`,
    };
  }, [mbAddr, mbFc, mbQty, mbSlave]);

  const modbusVerified = useMemo(() => {
    const parsed = parseHexClean(mbVerifyHex);
    if (!parsed.ok) return { ok: false as const, error: parsed.error };
    const raw = parsed.bytes;
    if (raw.length < 4) return { ok: false as const, error: 'Frame requires >= 4 bytes.' };
    const body = raw.slice(0, -2);
    const rxCrc = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
    const calc = crc16Modbus(body);
    const regs: number[] = [];
    if ((raw[1] === 3 || raw[1] === 4) && body.length >= 3) {
      const byteCnt = body[2];
      for (let i = 3; i + 1 < Math.min(body.length, 3 + byteCnt); i += 2) {
        regs.push((body[i] << 8) | body[i + 1]);
      }
    }
    return {
      ok: true as const,
      valid: rxCrc === calc,
      slave: raw[0],
      fc: `0x${hex2(raw[1])}`,
      rxHex: `0x${rxCrc.toString(16).toUpperCase().padStart(4, '0')}`,
      calcHex: `0x${calc.toString(16).toUpperCase().padStart(4, '0')}`,
      regs,
    };
  }, [mbVerifyHex]);

  return (
    <div className="iot-pane" data-testid="protocol-bit-tools" style={{ gap: 12 }}>
      <div className="hint-text">
        Offline embedded protocol tools for I2C/SPI registers, 1-Wire &amp; Modbus-RTU CRCs, and IEEE-754 binary payloads.
      </div>

      {/* 1. 32-bit Register Bitfield Toggle */}
      <div className="wb-section" data-testid="tool-bitfield">
        <div className="wb-section-title">
          <span>1. 32-Bit Register Bitfield</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0 }}>
            <button type="button" className="btn-sm" onClick={() => setRegVal(0)}>
              Clear
            </button>
            <button type="button" className="btn-sm" onClick={() => setRegVal((v) => (~v) >>> 0)}>
              Invert
            </button>
            <button type="button" className="btn-sm" onClick={() => setRegVal((v) => (v << 1) >>> 0)}>
              &lt;&lt; 1
            </button>
            <button type="button" className="btn-sm" onClick={() => setRegVal((v) => v >>> 1)}>
              &gt;&gt; 1
            </button>
          </div>
        </div>
        <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', gap: 10, fontSize: 12 }}>
          <span className="badge-ok">HEX: 0x{regVal.toString(16).toUpperCase().padStart(8, '0')}</span>
          <span>U32: {regVal}</span>
          <span>I32: {regVal | 0}</span>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(16, minmax(0, 1fr))',
            gap: 3,
            marginTop: 6,
          }}
        >
          {Array.from({ length: 32 }, (_, idx) => {
            const bit = 31 - idx;
            const on = ((regVal >>> bit) & 1) === 1;
            return (
              <button
                key={bit}
                type="button"
                data-testid={`bit-toggle-${bit}`}
                onClick={() => toggleBit(bit)}
                style={{
                  padding: '3px 0',
                  borderRadius: 4,
                  fontSize: 10.5,
                  fontFamily: 'var(--font-mono)',
                  border: on ? '1px solid #10b981' : '1px solid #1e293b',
                  background: on ? '#065f46' : '#0b1220',
                  color: on ? '#ecfdf5' : '#64748b',
                  cursor: 'pointer',
                  lineHeight: 1.2,
                }}
                title={`Toggle Bit ${bit} (0x${((1 << bit) >>> 0).toString(16).toUpperCase()})`}
              >
                <div style={{ fontSize: 9, opacity: 0.7 }}>{bit}</div>
                <strong>{on ? '1' : '0'}</strong>
              </button>
            );
          })}
        </div>
        <div className="hint-text mono" style={{ marginTop: 6, fontSize: 11, wordBreak: 'break-all' }}>
          C Mask: <code>{activeBitExpr}</code>
        </div>
      </div>

      {/* 2. CRC & Checksum */}
      <div className="wb-section" data-testid="tool-crc">
        <div className="wb-section-title">
          <span>2. CRC-8 / CRC-16 / CRC-32 Checksum</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={crcMode === 'hex' ? 'btn-sm tab-active' : 'btn-sm'}
              onClick={() => setCrcMode('hex')}
            >
              Hex Bytes
            </button>
            <button
              type="button"
              className={crcMode === 'ascii' ? 'btn-sm tab-active' : 'btn-sm'}
              onClick={() => setCrcMode('ascii')}
            >
              ASCII
            </button>
          </div>
        </div>
        <input
          className="text-input mono"
          data-testid="crc-payload-input"
          value={crcInput}
          onChange={(e) => setCrcInput(e.target.value)}
          placeholder={crcMode === 'hex' ? '01 03 00 00 00 02' : 'AT+GMR'}
        />
        {crcResult.ok ? (
          <div className="stack-col mono tabular-nums" style={{ gap: 5, fontSize: 12, marginTop: 4 }}>
            <div className="inline-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span className="badge-ok">CRC16-Modbus: {crcResult.c16Mb} (LE: {crcResult.mbLe})</span>
              <span className="badge-muted">CRC8-Maxim: {crcResult.c8}</span>
              <span className="badge-muted">CCITT: {crcResult.c16Cc}</span>
            </div>
            <div className="inline-row" style={{ flexWrap: 'wrap', gap: 10 }}>
              <span>CRC32: {crcResult.c32}</span>
              <span>XOR8: {crcResult.xor8}</span>
              <span>Sum8: {crcResult.sum8}</span>
              <span>({crcResult.len} B)</span>
            </div>
            <div className="hint-text">
              Frame + Modbus CRC: <code>{crcResult.frameMb}</code>
            </div>
          </div>
        ) : (
          <div className="diag-item">{crcResult.error}</div>
        )}
      </div>

      {/* 3. IEEE-754 Float32 <-> Hex */}
      <div className="wb-section" data-testid="tool-float32">
        <div className="wb-section-title">
          <span>3. IEEE-754 Float32 Bytes</span>
          <div className="inline-row" style={{ gap: 4, flexShrink: 0 }}>
            <button type="button" className="btn-sm" onClick={() => setFloatInput('3.14159')}>
              π
            </button>
            <button type="button" className="btn-sm" onClick={() => setFloatInput('-12.5')}>
              -12.5
            </button>
          </div>
        </div>
        <input
          className="text-input mono tabular-nums"
          value={floatInput}
          onChange={(e) => setFloatInput(e.target.value)}
          placeholder="Float32 value (e.g. 25.75)"
        />
        {floatInfo && (
          <div className="stack-col mono tabular-nums" style={{ gap: 4, fontSize: 12, marginTop: 4 }}>
            <div className="inline-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span className="badge-ok">BE (ABCD): {floatInfo.beHex}</span>
              <span className="badge-muted">LE (DCBA): {floatInfo.leHex}</span>
              <span className="badge-muted">Modbus (CDAB): {floatInfo.cdabHex}</span>
            </div>
            <div className="hint-text">
              U32: {floatInfo.u32Hex} | Sign: {floatInfo.sign} | Exp: 2^{floatInfo.exp} | Mantissa: {floatInfo.mantHex}
            </div>
          </div>
        )}
      </div>

      {/* 4. Modbus-RTU Frame Builder & Verifier */}
      <div className="wb-section" data-testid="tool-modbus">
        <div className="wb-section-title">
          <span>4. Modbus-RTU Frame Builder &amp; Checker</span>
        </div>
        <div className="inline-row" style={{ flexWrap: 'wrap' }}>
          <label className="field-label flex-grow">
            Slave ID
            <input className="text-input tabular-nums" value={mbSlave} onChange={(e) => setMbSlave(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            FC
            <select className="select-input" value={mbFc} onChange={(e) => setMbFc(e.target.value)}>
              <option value="3">0x03 Read Hold</option>
              <option value="4">0x04 Read Input</option>
              <option value="6">0x06 Write Reg</option>
              <option value="1">0x01 Read Coils</option>
              <option value="5">0x05 Write Coil</option>
            </select>
          </label>
          <label className="field-label flex-grow">
            Start Reg
            <input className="text-input tabular-nums" value={mbAddr} onChange={(e) => setMbAddr(e.target.value)} />
          </label>
          <label className="field-label flex-grow">
            Qty / Val
            <input className="text-input tabular-nums" value={mbQty} onChange={(e) => setMbQty(e.target.value)} />
          </label>
        </div>
        {modbusBuilt && (
          <div className="stack-col mono" style={{ gap: 3, fontSize: 11.5, marginTop: 4 }}>
            <div>
              TX Frame: <strong style={{ color: '#38bdf8' }}>{modbusBuilt.hex}</strong>
            </div>
            <div className="hint-text">{modbusBuilt.cArr}</div>
          </div>
        )}
        <label className="field-label" style={{ marginTop: 8 }}>
          Verify RX Modbus-RTU Hex Frame
          <input
            className="text-input mono"
            value={mbVerifyHex}
            onChange={(e) => setMbVerifyHex(e.target.value)}
          />
        </label>
        {modbusVerified.ok ? (
          <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', gap: 8, fontSize: 11.5, marginTop: 4 }}>
            <span className={modbusVerified.valid ? 'badge-ok' : 'badge-danger'}>
              {modbusVerified.valid ? 'CRC VALID' : `CRC MISMATCH (calc ${modbusVerified.calcHex})`}
            </span>
            <span>Slave {modbusVerified.slave}</span>
            <span>FC {modbusVerified.fc}</span>
            {modbusVerified.regs.length > 0 && <span>Regs: [{modbusVerified.regs.join(', ')}]</span>}
          </div>
        ) : (
          <div className="diag-item">{modbusVerified.error}</div>
        )}
      </div>
    </div>
  );
}
