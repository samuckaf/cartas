/**
 * Gerador de QR Code SVG 100% Offline (ISO/IEC 18004 — Nível L, Modo Byte UTF-8, Versões 1 a 14)
 * Zero dependências externas e zero chamadas de internet!
 */

(function (global) {
  // Tabela de versões 1..14 para Error Correction Level L (01):
  // [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCodewordsGroup1, numBlocksGroup2, dataCodewordsGroup2]
  const VERSION_TABLE_L = [
    null,
    [26, 7, 1, 19, 0, 0],     // V1  (21x21) - até 17 bytes
    [44, 10, 1, 34, 0, 0],    // V2  (25x25) - até 32 bytes
    [70, 15, 1, 55, 0, 0],    // V3  (29x29) - até 53 bytes
    [100, 20, 1, 80, 0, 0],   // V4  (33x33) - até 78 bytes
    [134, 26, 1, 108, 0, 0],  // V5  (37x37) - até 106 bytes
    [172, 18, 2, 68, 0, 0],   // V6  (41x41) - até 134 bytes
    [196, 20, 2, 78, 0, 0],   // V7  (45x45) - até 154 bytes
    [242, 24, 2, 97, 0, 0],   // V8  (49x49) - até 192 bytes
    [292, 30, 2, 116, 0, 0],  // V9  (53x53) - até 230 bytes
    [346, 18, 2, 68, 2, 69],  // V10 (57x57) - até 271 bytes
    [404, 20, 4, 81, 0, 0],   // V11 (61x61) - até 321 bytes
    [466, 24, 2, 92, 2, 93],  // V12 (65x65) - até 367 bytes
    [532, 26, 4, 107, 0, 0],  // V13 (69x69) - até 425 bytes
    [581, 30, 3, 115, 1, 116] // V14 (73x73) - até 458 bytes
  ];

  const ALIGNMENT_COORDS = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66]
  ];

  // Tabelas GF(256) com polinômio primitivo 0x11d
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) {
      const next = new Uint8Array(poly.length + 1);
      const root = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecLen - 1; j++) {
        rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      rem[ecLen - 1] = gfMul(gen[ecLen], factor);
    }
    return rem;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) out.push(code);
      else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return out;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < VERSION_TABLE_L.length; v++) {
      const info = VERSION_TABLE_L[v];
      const totalDataCw = info[2] * info[3] + info[4] * info[5];
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDataCw * 8) return v;
    }
    throw new Error('Texto muito grande para o QR Code offline (máx ~458 bytes).');
  }

  function buildCodewords(bytes, version) {
    const info = VERSION_TABLE_L[version];
    const totalDataCw = info[2] * info[3] + info[4] * info[5];
    const bits = [];

    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    };

    // Byte mode indicator = 0100
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    // Terminator (até 4 zeros)
    const maxBits = totalDataCw * 8;
    const term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);

    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataCw.push(byte);
    }

    let padToggle = true;
    while (dataCw.length < totalDataCw) {
      dataCw.push(padToggle ? 0xec : 0x11);
      padToggle = !padToggle;
    }

    // Divide em blocos e calcula Reed-Solomon EC
    const ecLen = info[1];
    const blocks = [];
    let offset = 0;
    for (let b = 0; b < info[2]; b++) {
      const slice = Uint8Array.from(dataCw.slice(offset, offset + info[3]));
      offset += info[3];
      blocks.push({ data: slice, ec: rsComputeRemainder(slice, ecLen) });
    }
    for (let b = 0; b < info[4]; b++) {
      const slice = Uint8Array.from(dataCw.slice(offset, offset + info[5]));
      offset += info[5];
      blocks.push({ data: slice, ec: rsComputeRemainder(slice, ecLen) });
    }

    // Interleave data codewords + EC codewords
    const finalCw = [];
    const maxDataLen = Math.max(info[3], info[5]);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) {
        if (i < blk.data.length) finalCw.push(blk.data[i]);
      }
    }
    for (let i = 0; i < ecLen; i++) {
      for (const blk of blocks) {
        finalCw.push(blk.ec[i]);
      }
    }
    return finalCw;
  }

  function createMatrix(version, codewords) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunctionModule = (r, c, dark) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // Finder patterns (7x7 + separador branco)
    const drawFinder = (topR, leftC) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = topR + dr;
          const c = leftC + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunctionModule(r, c, inOuter && (onBorder || inCenter));
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunctionModule(6, i, i % 2 === 0);
      setFunctionModule(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const coords = ALIGNMENT_COORDS[version];
    for (let i = 0; i < coords.length; i++) {
      for (let j = 0; j < coords.length; j++) {
        if (
          (i === 0 && j === 0) ||
          (i === 0 && j === coords.length - 1) ||
          (i === coords.length - 1 && j === 0)
        ) {
          continue;
        }
        const cr = coords[i];
        const cc = coords[j];
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunctionModule(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }

    // Dark module fixo
    setFunctionModule(4 * version + 9, 8, true);

    // Reserva áreas de Format Info
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) setFunctionModule(8, i, false);
        if (!isFunc[i][8]) setFunctionModule(i, 8, false);
      }
      if (i < 8) {
        if (!isFunc[8][size - 1 - i]) setFunctionModule(8, size - 1 - i, false);
      }
      if (i < 7) {
        if (!isFunc[size - 1 - i][8]) setFunctionModule(size - 1 - i, 8, false);
      }
    }

    // Version Info (V7+)
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      }
      const vBits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = Boolean((vBits >>> i) & 1);
        const a = Math.floor(i / 3);
        const b = (i % 3) + size - 11;
        setFunctionModule(b, a, dark);
        setFunctionModule(a, b, dark);
      }
    }

    // Preenche dados em zig-zag da direita para a esquerda
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            let dark = false;
            if (bitIdx < totalBits) {
              const cw = codewords[bitIdx >>> 3];
              dark = Boolean((cw >>> (7 - (bitIdx & 7))) & 1);
              bitIdx++;
            }
            modules[r][c] = dark ? 1 : 0;
          }
        }
      }
    }

    // Escolhe a melhor máscara (0..7) com menor penalidade
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    ];

    const writeFormatBits = (mat, mask) => {
      // EC Level L = 01
      const data = (0b01 << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      }
      const bits = ((data << 10) | rem) ^ 0x5412;

      // Cópia superior esquerda
      for (let i = 0; i <= 5; i++) mat[8][i] = (bits >>> i) & 1;
      mat[8][7] = (bits >>> 6) & 1;
      mat[8][8] = (bits >>> 7) & 1;
      mat[7][8] = (bits >>> 8) & 1;
      for (let i = 9; i < 15; i++) mat[14 - i][8] = (bits >>> i) & 1;

      // Cópia direita e inferior
      for (let i = 0; i < 8; i++) mat[8][size - 1 - i] = (bits >>> i) & 1;
      for (let i = 8; i < 15; i++) mat[size - 15 + i][8] = (bits >>> i) & 1;
    };

    const penaltyScore = (mat) => {
      let score = 0;
      for (let r = 0; r < size; r++) {
        let runColor = mat[r][0];
        let runLen = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === runColor) {
            runLen++;
            if (runLen === 5) score += 3;
            else if (runLen > 5) score += 1;
          } else {
            runColor = mat[r][c];
            runLen = 1;
          }
        }
      }
      for (let c = 0; c < size; c++) {
        let runColor = mat[0][c];
        let runLen = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === runColor) {
            runLen++;
            if (runLen === 5) score += 3;
            else if (runLen > 5) score += 1;
          } else {
            runColor = mat[r][c];
            runLen = 1;
          }
        }
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
            score += 3;
          }
        }
      }
      return score;
    };

    let bestMask = 0;
    let bestScore = Infinity;
    let bestMatrix = null;

    for (let m = 0; m < 8; m++) {
      const candidate = modules.map((row) => Uint8Array.from(row));
      const fn = maskFn[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && fn(r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      writeFormatBits(candidate, m);
      const sc = penaltyScore(candidate);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = m;
        bestMatrix = candidate;
      }
    }

    return { size, matrix: bestMatrix, version, mask: bestMask };
  }

  function generateQRMatrix(text) {
    const bytes = utf8Bytes(String(text || ''));
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    return createMatrix(version, codewords);
  }

  function renderQRCodeSVG(text, options = {}) {
    const qr = generateQRMatrix(text);
    const margin = typeof options.margin === 'number' ? options.margin : 3;
    const darkColor = options.darkColor || '#09090b';
    const lightColor = options.lightColor || '#ffffff';
    const total = qr.size + margin * 2;

    let pathD = '';
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.matrix[r][c]) {
          pathD += `M${c + margin},${r + margin}h1v1h-1z`;
        }
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" rx="1.5" fill="${lightColor}"/><path d="${pathD}" fill="${darkColor}"/></svg>`;
  }

  global.OfflineQR = {
    generateQRMatrix,
    renderQRCodeSVG
  };
})(typeof window !== 'undefined' ? window : globalThis);
