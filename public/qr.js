/* Pure JS offline QR Code (ISO/IEC 18004, Byte mode, ECC L) SVG generator */
(function (root) {
  'use strict';

  const EC_L_SPECS = [
    null,
    { ver: 1, total: 26, data: 19, ecPerBlock: 7, blocks: [1] },
    { ver: 2, total: 44, data: 34, ecPerBlock: 10, blocks: [1] },
    { ver: 3, total: 70, data: 55, ecPerBlock: 15, blocks: [1] },
    { ver: 4, total: 100, data: 80, ecPerBlock: 20, blocks: [1] },
    { ver: 5, total: 134, data: 108, ecPerBlock: 26, blocks: [1] },
    { ver: 6, total: 172, data: 136, ecPerBlock: 18, blocks: [2] },
    { ver: 7, total: 196, data: 156, ecPerBlock: 20, blocks: [2] },
    { ver: 8, total: 242, data: 194, ecPerBlock: 24, blocks: [2] },
    { ver: 9, total: 292, data: 232, ecPerBlock: 30, blocks: [2] },
    { ver: 10, total: 346, data: 274, ecPerBlock: 18, blocks: [2, 2] },
  ];

  const ALIGN_POS = [
    [],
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
  ];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  function encodeDataBits(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, spec.ver >= 10 ? 16 : 8);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.data * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      out.push(byte);
    }
    const pads = [0xec, 0x11];
    let p = 0;
    while (out.length < spec.data) {
      out.push(pads[p++ & 1]);
    }
    return new Uint8Array(out);
  }

  function interleaveBlocks(dataBytes, spec) {
    const numBlocks = spec.blocks.length === 1 ? spec.blocks[0] : spec.blocks[0] + spec.blocks[1];
    const shortLen = Math.floor(spec.data / numBlocks);
    const longCount = spec.data % numBlocks;
    const shortCount = numBlocks - longCount;

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = shortLen + (b >= shortCount ? 1 : 0);
      const block = dataBytes.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(block);
      ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    }

    const result = [];
    const maxDataLen = shortLen + (longCount > 0 ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) {
        if (i < blk.length) result.push(blk[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const blk of ecBlocks) result.push(blk[i]);
    }
    return result;
  }

  function makeMatrix(ver) {
    const size = ver * 4 + 17;
    const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const setFixed = (r, c, v) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        grid[r][c] = v ? 1 : 0;
        fixed[r][c] = 1;
      }
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inBox &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFixed(r, c, dark ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setFixed(6, i, i % 2 === 0 ? 1 : 0);
      setFixed(i, 6, i % 2 === 0 ? 1 : 0);
    }

    const pos = ALIGN_POS[ver];
    for (const r of pos) {
      for (const c of pos) {
        if (fixed[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFixed(r + dr, c + dc, dark ? 1 : 0);
          }
        }
      }
    }

    setFixed(size - 8, 8, 1);

    // Reserve format areas
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        if (!fixed[8][i]) fixed[8][i] = 1;
        if (!fixed[i][8]) fixed[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      if (!fixed[8][size - 1 - i]) fixed[8][size - 1 - i] = 1;
      if (!fixed[size - 1 - i][8]) fixed[size - 1 - i][8] = 1;
    }

    // Reserve + write version info for V >= 7
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFixed(a, b, bit);
        setFixed(b, a, bit);
      }
    }

    return { size, grid, fixed };
  }

  function applyFormat(grid, size, mask) {
    // ECC L = 01
    const data = (0b01 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    for (let i = 0; i <= 5; i++) grid[8][i] = (bits >>> (14 - i)) & 1;
    grid[8][7] = (bits >>> 8) & 1;
    grid[8][8] = (bits >>> 7) & 1;
    grid[7][8] = (bits >>> 6) & 1;
    for (let i = 9; i < 15; i++) grid[14 - i][8] = (bits >>> (14 - i)) & 1;

    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = (bits >>> (14 - i)) & 1;
    for (let i = 7; i < 15; i++) grid[8][size - 15 + i] = (bits >>> (14 - i)) & 1;
  }

  function maskFn(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function penaltyScore(grid, size) {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (grid[r][c] === grid[r][c - 1]) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (grid[r][c] === grid[r - 1][c]) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }
    return score;
  }

  function generateMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let spec = null;
    for (let v = 1; v < EC_L_SPECS.length; v++) {
      const cap = EC_L_SPECS[v].data;
      const headerBytes = EC_L_SPECS[v].ver >= 10 ? 3 : 2;
      if (bytes.length + headerBytes <= cap) {
        spec = EC_L_SPECS[v];
        break;
      }
    }
    if (!spec) throw new Error('Text pre QR kód je príliš dlhý.');

    const dataBytes = encodeDataBits(bytes, spec);
    const codewords = interleaveBlocks(dataBytes, spec);
    const { size, grid, fixed } = makeMatrix(spec.ver);

    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const r = upward ? size - 1 - i : i;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (fixed[r][c]) continue;
          const bit = bitIdx < totalBits ? (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
          bitIdx++;
          grid[r][c] = bit;
        }
      }
      upward = !upward;
    }

    let bestMask = 0;
    let bestScore = Infinity;
    let bestGrid = null;

    for (let m = 0; m < 8; m++) {
      const candidate = grid.map((row, r) =>
        row.map((val, c) => (!fixed[r][c] && maskFn(m, r, c) ? val ^ 1 : val))
      );
      applyFormat(candidate, size, m);
      const score = penaltyScore(candidate, size);
      if (score < bestScore) {
        bestScore = score;
        bestMask = m;
        bestGrid = candidate;
      }
    }

    return { size, grid: bestGrid, mask: bestMask, version: spec.ver };
  }

  function renderQrSvg(text, pixelSize = 240) {
    const { size, grid } = generateMatrix(text);
    const quiet = 4;
    const total = size + quiet * 2;
    let paths = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c] === 1) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
      `width="${pixelSize}" height="${pixelSize}" role="img" aria-label="QR kód pre vstup do ScanIn">` +
      `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
      `<path d="${paths}" fill="#17342e"/>` +
      `</svg>`
    );
  }

  const api = { generateMatrix, renderQrSvg };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ScanInQR = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
