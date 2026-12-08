/* urls.js —— Akari Designer · Shareable Puzzle URL Layer (Web port of akari_urls.py)
 * ====================================================================
 * 「A puzzle as a link」: turn the board into one short URL, and read such a
 * URL back into a puzzle.
 *
 * The URL format is the one used by puzz.link (and by Daily Akari submissions),
 * so a link copied from this programme opens the very same puzzle in the
 * official editor, and a link copied from there opens here:
 *
 *     https://puzz.link/p?akari/<columns>/<rows>/<body>
 *
 * <body> is the 「4-cell」 run-length encoding of the pzpr family: each cell is
 * either
 *
 *     · a Not Wall cell          → qnum -1  (the default, encoded as a run)
 *     · a Wall with the clue k   → qnum 0…4
 *     · a Wall without any clue  → qnum -2  (the character 「.」)
 *
 * and the cells are written in reading order, with a small trick that keeps the
 * string short:
 *
 *     "0"…"4"  the clue of this cell, and the next cell is NOT a Not Wall cell
 *     "5"…"9"  the clue of this cell, and the next cell IS a Not Wall cell
 *     "a"…"e"  the clue of this cell, and the next TWO cells are Not Wall cells
 *     "g"…"z"  a run of that many Not Wall cells (a run of n cells is written
 *              as the base-36 character for n + 15)
 *     "."      a Wall without any clue
 *
 * A puzzle whose shareable link is
 *     https://puzz.link/p?akari/16/13/.r01.h2.i.m6ccj..h5.j.ab.i.hc.hcah1.h00a2.gav1b.akbgbgbg.bbgag.hb6bg.i.hc.j0.500a2bbu
 * draws the 「Ciallo!」 board, and this module reproduces it exactly.
 *
 * Two notes, both worth telling the user honestly:
 *   · A link carries the puzzle, not the answer, so the lights are not sent.
 *   · Holes cannot be described by that format. They are sent as plain walls
 *     (which block the light in exactly the same way), so they come back as
 *     unnumbered walls when the link is opened again.
 *
 * This file is a plain browser script (no modules, no bundler): it attaches
 * `AkariUrls` and the bare function names to the global scope, so it keeps
 * working from a static host such as GitHub Pages and inside a Web Worker.
 */
(function (_g) {
    "use strict";

    // ============================================================
    // Block 1: Constants
    // ============================================================

    /* A link is the address of THIS page plus a fragment carrying the
     * puzzle: 「…/Akari_Designer/#akari/16/13/<body>」. The puzz.link
     * form is still recognised when reading a link made elsewhere, but
     * it is never written any more. */
    const PUZZLE_PATH = "akari";
    const LEGACY_HOST = "https://puzz.link/p?akari";
    const PUZZLE_ID = "akari";                 // The official identifier of this puzzle
    const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
    const URL_RE = /(?:https?:\/\/[^\/\s]+\/[^\s]*?)?(?:\bp\?)?akari\/(\d+)\/(\d+)\/([0-9a-z.]+)/i;
    const BODY_ONLY_RE = /^(\d+)\/(\d+)\/([0-9a-z.]+)$/;

    const MAX_DIM = (typeof _g.MAX_DIM === "number") ? _g.MAX_DIM : 100;

    /* A wrong piece of text given to readUrl() is shown to the user as-is. */
    class UrlError extends Error {
        constructor(message) { super(message); this.name = "UrlError"; }
    }

    // ============================================================
    // Block 2: A tiny synchronous SHA-1 (only used by puzzleCode)
    // ============================================================
    //   The file name needs the code immediately (no await), and crypto.subtle
    //   is asynchronous, so the 40 lines below are the cheapest correct way to
    //   get the same digest as the desktop implementation.

    function sha1(bytes) {
        const ml = bytes.length;
        const total = (((ml + 9) + 63) >> 6) << 6;
        const buf = new Uint8Array(total);
        buf.set(bytes);
        buf[ml] = 0x80;
        const dv = new DataView(buf.buffer);
        const bitLen = ml * 8;
        dv.setUint32(total - 8, Math.floor(bitLen / 4294967296));
        dv.setUint32(total - 4, bitLen >>> 0);
        let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE,
            h3 = 0x10325476, h4 = 0xC3D2E1F0;
        const w = new Int32Array(80);
        for (let off = 0; off < total; off += 64) {
            for (let i = 0; i < 16; i++) w[i] = dv.getInt32(off + i * 4);
            for (let i = 16; i < 80; i++) {
                const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
                w[i] = (n << 1) | (n >>> 31);
            }
            let a = h0, b = h1, c = h2, d = h3, e = h4;
            for (let i = 0; i < 80; i++) {
                let f, k;
                if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
                else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
                else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
                else { f = b ^ c ^ d; k = 0xCA62C1D6; }
                const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
                e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
            }
            h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0;
            h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
        }
        const out = new Uint8Array(20);
        const odv = new DataView(out.buffer);
        odv.setInt32(0, h0); odv.setInt32(4, h1); odv.setInt32(8, h2);
        odv.setInt32(12, h3); odv.setInt32(16, h4);
        return out;
    }

    function textBytes(text) {
        /* ASCII only in practice (the link body), but stay correct anyway. */
        if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
        const out = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xFF;
        return out;
    }

    // ============================================================
    // Block 3: The 4-cell encoding of the pzpr family
    // ============================================================

    function _b36(n) {
        if (n === 0) return "0";
        let out = "";
        while (n > 0) { out = B36[n % 36] + out; n = Math.floor(n / 36); }
        return out;
    }

    function encodeBody(puzzle) {
        /* Turn a board into the body string of a shareable URL. */
        const cells = [];
        for (let r = 0; r < puzzle.rows; r++) {
            for (let c = 0; c < puzzle.cols; c++) {
                const t = puzzle.grid[r][c];
                if (t === _g.WHITE) cells.push(-1);
                else if (t === _g.WALL) {
                    const key = r + "," + c;
                    cells.push(puzzle.clues.has(key) ? puzzle.clues.get(key) : -2);
                } else cells.push(-2);                 // A hole is sent as a wall
            }
        }
        let cm = "", count = 0;
        const n = cells.length;
        let c = 0;
        while (c < n) {
            const qn = cells[c];
            let pstr = "";
            if (qn >= 0) {
                if (c < n - 1 && cells[c + 1] !== -1) pstr = qn.toString(16);
                else if (c < n - 2 && cells[c + 2] !== -1) { pstr = (5 + qn).toString(16); c += 1; }
                else { pstr = (10 + qn).toString(16); c += 2; }
            } else if (qn === -2) {
                pstr = ".";
            } else {
                count += 1;
            }
            if (count === 0) cm += pstr;
            else if (pstr || count === 20) { cm += _b36(count + 15) + pstr; count = 0; }
            c += 1;
        }
        if (count > 0) cm += _b36(count + 15);
        return cm;
    }

    function decodeBody(body, rows, cols) {
        /* Turn the body of a shareable URL back into a board. */
        const cells = new Array(rows * cols).fill(-1);
        let c = 0, i = 0;
        while (i < body.length && c < rows * cols) {
            const ca = body[i];
            if (ca >= "0" && ca <= "4") {
                cells[c] = parseInt(ca, 16);
            } else if (ca >= "5" && ca <= "9") {
                cells[c] = parseInt(ca, 16) - 5;
                c += 1;
            } else if (ca >= "a" && ca <= "e") {
                cells[c] = parseInt(ca, 16) - 10;
                c += 2;
            } else if (ca >= "g" && ca <= "z") {
                c += parseInt(ca, 36) - 16;
            } else if (ca === ".") {
                cells[c] = -2;
            }
            c += 1;
            i += 1;
        }
        const p = new _g.Puzzle(rows, cols);
        for (let r = 0; r < rows; r++) {
            for (let c2 = 0; c2 < cols; c2++) {
                const v = cells[r * cols + c2];
                if (v === -1) continue;
                p.grid[r][c2] = _g.WALL;
                if (v >= 0) {
                    const key = r + "," + c2;
                    p.clues.set(key, v);
                    p.clue_active.set(key, true);
                }
            }
        }
        return p;
    }

    // ============================================================
    // Block 4: Building and reading the URL
    // ============================================================

    function pageBase() {
        /* The address of this very deployment, without the file name and
         * without any fragment: 「https://…/Akari_Designer/」. */
        try {
            if (typeof location === "undefined") return "";
            let path = location.pathname || "/";
            path = path.replace(/index\.html?$/i, "");
            let base = (location.origin || "") + path;
            if (!/\/$/.test(base)) base += "/";
            return base;
        } catch (e) {
            return "";
        }
    }

    function puzzleUrl(puzzle, base) {
        /* The shareable URL of the current board:
         *     <address of this page>#akari/<cols>/<rows>/<body>
         * so the link opens straight into the puzzle on our own page.
         * An explicit `base` wins; `base = ""` gives the bare fragment
         * 「#akari/…」, which a page can append to itself. */
        const body = encodeBody(puzzle);
        const frag = PUZZLE_PATH + "/" + puzzle.cols + "/" + puzzle.rows + "/" + body;
        if (base === undefined || base === null) base = pageBase();
        let clean = String(base).replace(/[#?].*$/, "").replace(/\/+$/, "");
        return clean ? clean + "/#" + frag : "#" + frag;
    }

    function legacyUrl(puzzle) {
        /* The old puzz.link form, kept for comparisons with that editor and
         * for reading links made by other people. Links written by this
         * programme come from puzzleUrl() instead. */
        return LEGACY_HOST + "/" + puzzle.cols + "/" + puzzle.rows + "/"
            + encodeBody(puzzle);
    }

    function isUrl(text) {
        /* Whether a piece of text looks like a puzzle link (or a bare body). */
        const t = (text || "").trim();
        return URL_RE.test(t) || BODY_ONLY_RE.test(t);
    }

    function readUrl(text) {
        /* Read a shareable URL (or a bare 「columns/rows/body」 triple) and
         * return {puzzle, info}. `info` reports what was recognised, so the
         * interface can tell the user exactly what happened. */
        const t = (text || "").trim();
        if (!t) throw new UrlError("Nothing was given to open.");
        let m = URL_RE.exec(t);
        let cols, rows, body;
        if (m) {
            cols = parseInt(m[1], 10); rows = parseInt(m[2], 10); body = m[3];
        } else {
            m = BODY_ONLY_RE.exec(t);
            if (!m) {
                throw new UrlError(
                    "The text is not an Akari link.\n" +
                    "A link looks like:\n" +
                    "    https://acxis-yqm-ms-17k3.github.io/Akari_Designer/" +
                    "#akari/16/13/.r01.h2.i…\n" +
                    "You can also paste only the 「16/13/.r01…」 part.");
            }
            cols = parseInt(m[1], 10); rows = parseInt(m[2], 10); body = m[3];
        }
        if (!(rows >= 1 && rows <= MAX_DIM && cols >= 1 && cols <= MAX_DIM)) {
            throw new UrlError("The board of this link is " + rows + " × " + cols +
                ", which is outside the size this software supports (up to " +
                MAX_DIM + " × " + MAX_DIM + ").");
        }
        const puzzle = decodeBody(body, rows, cols);
        let walls = 0;
        for (let r = 0; r < rows; r++)
            for (let c = 0; c < cols; c++)
                if (puzzle.grid[r][c] === _g.WALL) walls++;
        const info = { cols: cols, rows: rows, body: body,
                       clues: puzzle.clues.size, walls: walls };
        const result = { puzzle: puzzle, info: info };
        // Also destructurable as [puzzle, info], like the Python tuple.
        result[Symbol.iterator] = function* () { yield puzzle; yield info; };
        return result;
    }

    // ============================================================
    // Block 5: The short code that ties a file name to its link
    // ============================================================

    function puzzleCode(puzzle, length) {
        /* A short, stable code for the board, used in file names so that a
         * puzzle can be found again from its file alone, without the long link.
         * It is not a hash of the file but of the canonical link body, so the
         * same puzzle always gets the same code, whatever the account, the
         * time or the folder is. */
        if (length === undefined || length === null) length = 6;
        const body = puzzle.cols + "x" + puzzle.rows + "/" + encodeBody(puzzle);
        const h = sha1(textBytes(body));
        let n = 0n;                                  // the first 8 bytes, big-endian
        for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(h[i]);
        let out = "";
        while (out.length < length) {
            out += B36[Number(n % 36n)];
            n /= 36n;
        }
        return out.slice(0, length);
    }

    function shortUrl(puzzle) {
        /* A compact form of the link for the status bar and tooltips. */
        const body = encodeBody(puzzle);
        if (body.length <= 24)
            return puzzle.cols + "/" + puzzle.rows + "/" + body;
        return puzzle.cols + "/" + puzzle.rows + "/" + body.slice(0, 20) + "…";
    }

    // ============================================================
    // Block 6: Export (bare globals + one namespace)
    // ============================================================

    const AkariUrls = { LEGACY_HOST: LEGACY_HOST, PUZZLE_ID: PUZZLE_ID,
                        PUZZLE_PATH: PUZZLE_PATH, B36: B36,
                        UrlError: UrlError, MAX_DIM: MAX_DIM,
                        encodeBody: encodeBody, decodeBody: decodeBody,
                        puzzleUrl: puzzleUrl, legacyUrl: legacyUrl,
                        pageBase: pageBase,
                        isUrl: isUrl, readUrl: readUrl,
                        puzzleCode: puzzleCode, shortUrl: shortUrl,
                        sha1: sha1 };
    // The documented API is also available as bare globals (the UI may use
    // either form); `sha1` and the small constants stay on the namespace only.
    Object.assign(_g, { PUZZLE_ID: PUZZLE_ID,
                        UrlError: UrlError,
                        encodeBody: encodeBody, decodeBody: decodeBody,
                        puzzleUrl: puzzleUrl, legacyUrl: legacyUrl,
                        pageBase: pageBase,
                        isUrl: isUrl, readUrl: readUrl,
                        puzzleCode: puzzleCode, shortUrl: shortUrl });
    _g.AkariUrls = AkariUrls;
    if (typeof window !== "undefined" && window !== _g) window.AkariUrls = AkariUrls;
})(typeof self !== "undefined" ? self : window);
