/* canvas.js —— Akari Designer · Puzzle Board Canvas (Web port of akari_widgets.py)
 * Puzzle board canvas with scrolling and zoom. Mouse/touch events are
 * forwarded to the handler (canvas_press / canvas_drag / canvas_release /
 * canvas_right). Built-in non-blocking animations: conflict flashing, clue
 * shaking, border flashing in red, whole-board color changing.
 */
"use strict";

class BoardView {
    static ZOOM_MIN = 10;
    static ZOOM_MAX = 400;

    constructor(container, handler) {
        this.handler = handler;
        this.puzzle = null;
        this.zoom = 100;
        this.base_cs = 36;
        this.cs = 36;
        this.anchor = null;               // Reference cell (base of inserting/deleting rows/columns)
        // When true, fainter clues are always showed (used by the design
        // canvas under 「Clues First」).
        this.show_inactive = false;
        this._last = { solve_feedback: false, marks: new Set(), alarms: new Set() };
        this._alarms = new Set();
        this._alarmPhase = false;
        this._alarmTimer = null;
        this._flashMap = new Map();       // cell -> color (temporary fill override)
        this._flashTimer = null;
        this._shakeMap = new Map();       // cell -> x offset for clue text
        this._shakeTimer = null;

        this.wrap = container;            // scrollable wrapper (overflow:auto)
        this.wrap.classList.add("board-wrap");
        this.cv = document.createElement("canvas");
        this.cv.classList.add("board-canvas");
        this.wrap.appendChild(this.cv);
        this.ctx = this.cv.getContext("2d");

        // ---------- Pointer events (mouse, pen and touch) ----------
        // v1.3.0: pointer events replace the separate mouse/touch handlers so
        // that holding the right button and dragging can paint a sweep of
        // 「×」 marks (Test Mode) — with a finger, a long press starts that
        // sweep when the handler asks for it (`mark_on_long_press`).
        this._pressCell = undefined;      // cell of the active left press (undefined = none)
        this._rightCell = undefined;      // cell of the active right press
        this._pointers = new Map();       // pointerId -> {x, y, type}
        this._pinch = null;               // {dist, zoom} while two fingers are down
        this._longTimer = null;
        this._longFired = false;
        this._touchStart = null;
        this.mark_on_long_press = false;  // set by the Test Mode window

        const clearLong = () => {
            if (this._longTimer !== null) { clearTimeout(this._longTimer); this._longTimer = null; }
        };

        this.cv.addEventListener("pointerdown", (e) => {
            if (e.pointerType === "touch") {
                this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: "touch" });
                if (this._pointers.size === 2) {
                    // Two fingers: pinch to zoom the board (the page itself
                    // never scrolls, so this is the natural mobile gesture)
                    clearLong();
                    this._pressCell = undefined;
                    this._touchStart = null;
                    const pts = [...this._pointers.values()];
                    this._pinch = {
                        dist: Math.max(1, Math.hypot(pts[0].x - pts[1].x,
                                                    pts[0].y - pts[1].y)),
                        zoom: this.zoom,
                        midX: (pts[0].x + pts[1].x) / 2,
                        midY: (pts[0].y + pts[1].y) / 2,
                        scrollLeft: this.wrap.scrollLeft,
                        scrollTop: this.wrap.scrollTop,
                    };
                    e.preventDefault();
                    return;
                }
                if (this._pointers.size !== 1) return;
                e.preventDefault();
                const cell = this._cellAt(e);
                this._touchStart = { x: e.clientX, y: e.clientY, cell, armed: false,
                                     ev: { clientX: e.clientX, clientY: e.clientY } };
                this._longFired = false;
                this._pressCell = cell;
                // Every touch press waits a moment: a quick second finger then
                // means 「pinch」 instead of accidentally painting a cell.
                const delay = this.mark_on_long_press ? 420 : 120;
                this._longTimer = setTimeout(() => {
                    this._longTimer = null;
                    if (!this._touchStart) return;
                    if (this.mark_on_long_press) {
                        // Long press = right click: start the 「×」 sweep
                        this._longFired = true;
                        this._pressCell = undefined;
                        this._relay("right", this._touchStart.ev);
                    } else {
                        this._touchStart.armed = true;
                        this._relay("press", this._touchStart.ev);
                    }
                }, delay);
                return;
            }
            if (e.button === 0) {
                this._pressCell = this._cellAt(e);
                this._relay("press", e);
            } else if (e.button === 2) {
                this._rightCell = this._cellAt(e);
                this._relay("right", e);
            }
            e.preventDefault();
        });

        this.cv.addEventListener("pointermove", (e) => {
            if (e.pointerType === "touch") {
                const rec = this._pointers.get(e.pointerId);
                if (rec) { rec.x = e.clientX; rec.y = e.clientY; }
                if (this._pinch && this._pointers.size === 2) {
                    const pts = [...this._pointers.values()];
                    const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x,
                                                       pts[0].y - pts[1].y));
                    const midX = (pts[0].x + pts[1].x) / 2;
                    const midY = (pts[0].y + pts[1].y) / 2;
                    // Two fingers: pinch to zoom, and move together to pan the
                    // board (the page itself never scrolls, so this is the
                    // natural mobile gesture for a magnified board).
                    this.wrap.scrollLeft = this._pinch.scrollLeft - (midX - this._pinch.midX);
                    this.wrap.scrollTop = this._pinch.scrollTop - (midY - this._pinch.midY);
                    this.set_zoom(this._pinch.zoom * dist / this._pinch.dist);
                    if (this.onzoom) this.onzoom(this.zoom);
                    e.preventDefault();
                    return;
                }
                if (!this._touchStart) return;
                const moved = Math.hypot(e.clientX - this._touchStart.x,
                                         e.clientY - this._touchStart.y);
                if (this._longFired) {           // the 「×」 sweep keeps going
                    this._relay("right_drag", e);
                    e.preventDefault();
                    return;
                }
                if (this.mark_on_long_press) {
                    if (moved > 8) {
                        // A drag instead of a long press: that is a left drag
                        clearLong();
                        this._touchStart = null;
                        this._pressCell = undefined;
                        this._relay("press", e);
                        this._relay("drag", e);
                    }
                    return;
                }
                if (moved > 2) {
                    if (!this._touchStart.armed) {
                        clearLong();
                        this._touchStart.armed = true;
                        this._relay("press", this._touchStart.ev);
                    }
                    this._relay("drag", e);
                }
                e.preventDefault();
                return;
            }
            if ((e.buttons & 2) && this._rightCell !== undefined) {
                this._relay("right_drag", e);
            } else if ((e.buttons & 1) && this._pressCell !== undefined) {
                this._relay("drag", e);
            }
        });

        const finishPointer = (e, cancelled = false) => {
            if (e.pointerType === "touch") {
                this._pointers.delete(e.pointerId);
                if (this._pinch) {
                    if (this._pointers.size < 2) this._pinch = null;
                    return;
                }
                clearLong();
                if (!cancelled) {
                    if (this._longFired) {
                        this._relay("right_release", e);
                    } else if (this._touchStart) {
                        if (!this._touchStart.armed) this._relay("press", this._touchStart.ev);
                        this._relay("release", e);
                    }
                }
                this._longFired = false;
                this._touchStart = null;
                this._pressCell = undefined;
                return;
            }
            if (e.button === 2 || (this._rightCell !== undefined && !(e.buttons & 2))) {
                this._rightCell = undefined;
                this._relay("right_release", e);
            }
            if (this._pressCell !== undefined) {
                this._relay("release", e);
                this._pressCell = undefined;
            }
        };
        this.cv.addEventListener("pointerup", (e) => finishPointer(e));
        this.cv.addEventListener("pointercancel", (e) => finishPointer(e, true));
        this.cv.addEventListener("pointerleave", (e) => {
            // Touch already goes through pointercancel/pointerup; this only
            // ends a mouse press that left the canvas, like the old window-level
            // mouseup did.
            if (e.pointerType !== "touch") finishPointer(e);
        });
        window.addEventListener("pointerup", (e) => {
            if (e.pointerType !== "touch") finishPointer(e);
        });
        this.cv.addEventListener("contextmenu", (e) => e.preventDefault());
        // Ctrl+wheel = zoom (25% per step), like the desktop version
        this.cv.addEventListener("wheel", (e) => {
            if (e.ctrlKey) {
                e.preventDefault();
                this.set_zoom(this.zoom + (e.deltaY < 0 ? 25 : -25));
                if (this.onzoom) this.onzoom(this.zoom);
            }
        }, { passive: false });
    }

    // ---------- Zoom ----------
    set_zoom(pct) {
        this.zoom = Math.max(BoardView.ZOOM_MIN, Math.min(BoardView.ZOOM_MAX, Math.round(pct)));
        if (this.puzzle !== null) this._rebuild();
        if (this.onzoom) this.onzoom(this.zoom);
    }

    static zoom_for_fit(base_cs, rows, cols, width, height) {
        /* The largest zoom (in %) at which a rows × cols board fits completely
         * inside width × height pixels. Used on the first load, so that a
         * 10 × 10 board plus the status bar is visible on a phone (quest,
         * mobile section), without forcing a desktop down from 100 %. */
        const bw = Math.max(1, cols * base_cs), bh = Math.max(1, rows * base_cs);
        const zx = (Math.max(40, width) - 4) / bw * 100;
        const zy = (Math.max(40, height) - 4) / bh * 100;
        return Math.max(BoardView.ZOOM_MIN,
                        Math.min(BoardView.ZOOM_MAX, Math.floor(Math.min(zx, zy))));
    }

    // ---------- Building ----------
    build(puzzle) {
        this.puzzle = puzzle;
        const m = Math.max(puzzle.rows, puzzle.cols);
        this.base_cs = Math.max(16, Math.min(38, Math.floor(680 / Math.max(m, 1)))); // cell width at 100%
        this._rebuild();
    }

    _rebuild() {
        const p = this.puzzle;
        this.cs = Math.max(6, Math.round(this.base_cs * this.zoom / 100));
        const w = p.cols * this.cs + 2, h = p.rows * this.cs + 2;
        const dpr = window.devicePixelRatio || 1;
        this.cv.style.width = w + "px";
        this.cv.style.height = h + "px";
        this.cv.width = Math.round(w * dpr);
        this.cv.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.redraw();
    }

    apply_theme() {
        this.wrap.style.background = C("bg");
        this._rebuild();
    }

    set_anchor(cell) {
        this.anchor = cell;
        this.redraw();
    }

    // ---------- Redrawing ----------
    redraw(opts = null) {
        /* opts.solve_feedback: feedback in Test Mode (exceeded clues show
         * negative values; unfulfilled clues are marked red according to the
         * setting; when 「Countdown」 is on, the remaining number is showed);
         * opts.marks: the Set of 「×」 marks (cell keys);
         * opts.alarms: the Set of clues that need continuous flashing alarms. */
        if (opts) {
            this._last = {
                solve_feedback: !!opts.solve_feedback,
                marks: opts.marks || new Set(),
                alarms: opts.alarms || new Set(),
            };
        }
        const { solve_feedback, marks, alarms } = this._last;
        this._alarms = new Set(alarms);
        this._sync_alarm_loop();

        const p = this.puzzle;
        if (p === null) return;
        const ctx = this.ctx, cs = this.cs;
        const w = p.cols * cs + 2, h = p.rows * cs + 2;
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = C("bg");
        ctx.fillRect(0, 0, w, h);

        const lit = p.lit_info();
        const hide_off = S.hide_inactive_clues && !this.show_inactive;
        const red_unsat = S.red_unsatisfied;

        // ---- Cells ----
        for (let r = 0; r < p.rows; r++) {
            for (let c = 0; c < p.cols; c++) {
                const key = RC(r, c);
                const t = p.grid[r][c];
                let color;
                if (t === OUTSIDE) color = C("outside");
                else if (t === WALL) color = C("wall");
                else {
                    const n = lit.get(key) || 0;
                    color = n >= 2 ? C("lit2") : (n === 1 ? C("lit1") : C("unlit"));
                }
                if (this._flashMap.has(key)) color = this._flashMap.get(key);
                const x0 = c * cs + 1, y0 = r * cs + 1;
                ctx.fillStyle = color;
                const alpha = (t === WHITE && this._lightAlpha) ? this._lightAlpha(key) : 1;
                if (alpha < 1) {
                    ctx.fillStyle = C("unlit"); ctx.fillRect(x0, y0, cs, cs);
                    ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = color;
                }
                ctx.fillRect(x0, y0, cs, cs);
                if (alpha < 1) ctx.restore();
                ctx.strokeStyle = C("grid");
                ctx.lineWidth = 1;
                ctx.strokeRect(x0 + 0.5, y0 + 0.5, cs - 1, cs - 1);
                if (t === WALL) {
                    // Gallery-wall bevel: light on the upper/left cut edge,
                    // shade on the lower/right edge. Clues are drawn afterwards.
                    ctx.save();
                    ctx.lineWidth = Math.max(1, cs / 24);
                    ctx.strokeStyle = "rgba(255,255,255,.22)";
                    ctx.beginPath(); ctx.moveTo(x0 + 1, y0 + cs - 1);
                    ctx.lineTo(x0 + 1, y0 + 1); ctx.lineTo(x0 + cs - 1, y0 + 1); ctx.stroke();
                    ctx.strokeStyle = "rgba(0,0,0,.36)";
                    ctx.beginPath(); ctx.moveTo(x0 + cs - 1, y0 + 1);
                    ctx.lineTo(x0 + cs - 1, y0 + cs - 1); ctx.lineTo(x0 + 1, y0 + cs - 1); ctx.stroke();
                    ctx.restore();
                }
            }
        }
        // ---- Clues ----
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (const [key, k] of p.clues) {
            const [r, c] = unRC(key);
            if (p.grid[r][c] !== WALL) continue;
            const active = p.clue_active.get(key) !== false;
            if (!active && hide_off) continue;      // clues not used as conditions are directly hidden
            let text = String(k), color = active ? C("clue") : C("clueoff");
            if (solve_feedback && active) {
                const actual = this._adjacent_lights(r, c);
                if (S.clue_countdown) {             // remaining number = clue − adjacent lights
                    const rest = k - actual;
                    text = String(rest);
                    if (rest < 0) color = C("bad"); // too many lights put
                    else if (rest > 0 && red_unsat) color = C("bad");
                } else {
                    if (actual > k) { text = `-${actual - k}`; color = C("bad"); }
                    else if (actual < k && red_unsat) color = C("bad");
                }
            }
            if (this._alarms.has(key) && this._alarmPhase) color = C("bad");
            const dx = this._shakeMap.get(key) || 0;
            ctx.fillStyle = color;
            ctx.font = `bold ${Math.max(9, Math.floor(cs / 2) - 2)}px Arial, sans-serif`;
            ctx.fillText(text, c * cs + 1 + cs / 2 + dx, r * cs + 1 + cs / 2);
        }
        // ---- Lights ----
        for (const key of p.lights) {
            const [r, c] = unRC(key);
            const cx = c * cs + 1 + cs / 2, cy = r * cs + 1 + cs / 2, rad = Math.floor(cs / 3);
            ctx.beginPath();
            ctx.arc(cx, cy, rad, 0, Math.PI * 2);
            ctx.fillStyle = C("bulb");
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = C("bulb_edge");
            ctx.stroke();
        }
        // ---- 「×」 marks ----
        const hide_lit_marks = S.hide_lit_marks;
        ctx.fillStyle = C("mark");
        ctx.font = `bold ${Math.max(8, Math.floor(cs / 2))}px Arial, sans-serif`;
        for (const key of marks) {
            const [r, c] = unRC(key);
            if (hide_lit_marks && (lit.get(key) || 0) > 0) continue; // hidden on lighted cells per setting
            ctx.fillText("×", c * cs + 1 + cs / 2, r * cs + 1 + cs / 2);
        }
        // ---- Reference cell (small triangle at the upper-left corner) ----
        if (this.anchor !== null) {
            const [r, c] = this.anchor;
            if (r >= 0 && r < p.rows && c >= 0 && c < p.cols) {
                const x0 = c * cs + 1, y0 = r * cs + 1;
                const t = Math.max(5, Math.floor(cs / 4));
                ctx.fillStyle = "#1E88E5";
                ctx.beginPath();
                ctx.moveTo(x0 + 1, y0 + 1);
                ctx.lineTo(x0 + t, y0 + 1);
                ctx.lineTo(x0 + 1, y0 + t);
                ctx.closePath();
                ctx.fill();
            }
        }
    }

    // ---------- Continuous Flashing Alarm of Clues (Test Mode) ----------
    _sync_alarm_loop() {
        if (this._alarms.size && this._alarmTimer === null) {
            this._alarmPhase = false;
            this._alarmTimer = setInterval(() => {
                if (!this._alarms.size) { clearInterval(this._alarmTimer); this._alarmTimer = null; return; }
                this._alarmPhase = !this._alarmPhase;
                this.redraw();
            }, 420);
        } else if (!this._alarms.size && this._alarmTimer !== null) {
            clearInterval(this._alarmTimer);
            this._alarmTimer = null;
        }
    }

    _adjacent_lights(r, c) {
        const p = this.puzzle;
        let n = 0;
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const rr = r + dr, cc = c + dc;
            if (rr >= 0 && rr < p.rows && cc >= 0 && cc < p.cols && p.lights.has(RC(rr, cc))) n++;
        }
        return n;
    }

    // ---------- Non-blocking Animations ----------
    flash_cells(cells, color = FLASH_RED, times = 4, interval = 110) {
        /* Let a group of cells flash between the given color and their
         * original colors several times (light-conflict prompts). */
        const p = this.puzzle;
        cells = cells.filter(([r, c]) => r >= 0 && r < p.rows && c >= 0 && c < p.cols);
        clearInterval(this._flashTimer);
        let i = 0;
        const step = () => {
            if (i >= times * 2) {
                this._flashMap.clear();
                this._flashTimer = null;
                this.redraw();
                return;
            }
            this._flashMap.clear();
            if (i % 2 === 0) for (const [r, c] of cells) this._flashMap.set(RC(r, c), color);
            this.redraw();
            i++;
        };
        step();
        this._flashTimer = setInterval(step, interval);
    }

    flash_conflict(cell) {
        /* For light conflicts: flash the cell and the whole line segment
         * between each light lighting it and the cell. */
        const p = this.puzzle;
        const [r, c] = cell;
        const cells = new Set([RC(r, c)]);
        for (const lk of p.lights) {
            const [lr, lc] = unRC(lk);
            if (lr === r) {
                const lo = Math.min(lc, c), hi = Math.max(lc, c);
                let ok = true;
                for (let cc = lo; cc <= hi; cc++) if (p.grid[r][cc] !== WHITE) { ok = false; break; }
                if (ok) for (let cc = lo; cc <= hi; cc++) cells.add(RC(r, cc));
            } else if (lc === c) {
                const lo = Math.min(lr, r), hi = Math.max(lr, r);
                let ok = true;
                for (let rr = lo; rr <= hi; rr++) if (p.grid[rr][c] !== WHITE) { ok = false; break; }
                if (ok) for (let rr = lo; rr <= hi; rr++) cells.add(RC(rr, c));
            }
        }
        this.flash_cells([...cells].map(unRC));
    }

    shake_cell(key, dx = 3, times = 8, interval = 45) {
        /* Let a clue text shake left and right (clue warnings). */
        clearInterval(this._shakeTimer);
        let i = times;
        const step = () => {
            if (i <= 0) {
                this._shakeMap.delete(key);
                this._shakeTimer = null;
                this.redraw();
                return;
            }
            this._shakeMap.set(key, (i % 2 === 0) ? dx : -dx);
            this.redraw();
            i--;
        };
        step();
        this._shakeTimer = setInterval(step, interval);
    }

    flash_border(color = FLASH_RED, times = 3, interval = 130) {
        /* Flash the canvas border in red (「All lighted but some clues
         * unfulfilled」 warning). */
        let i = 0;
        const step = () => {
            if (i >= times * 2) { this.wrap.style.boxShadow = ""; return; }
            this.wrap.style.boxShadow = (i % 2 === 0) ? `inset 0 0 0 5px ${color}` : "";
            i++;
            setTimeout(step, interval);
        };
        step();
    }

    flash_bg(colors = [FLASH_GOOD, FLASH_GOLD], times = 4, interval = 130) {
        /* Flash the whole-board background color (completion celebration). */
        let i = 0;
        const step = () => {
            if (i >= times * 2) { this.wrap.style.background = C("bg"); return; }
            this.wrap.style.background = colors[i % colors.length];
            i++;
            setTimeout(step, interval);
        };
        step();
    }

    // ---------- Event helpers ----------
    _cellAt(e) {
        if (this.puzzle === null) return null;
        const rect = this.cv.getBoundingClientRect();
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        const c = Math.floor(x / this.cs), r = Math.floor(y / this.cs);
        if (r >= 0 && r < this.puzzle.rows && c >= 0 && c < this.puzzle.cols) return [r, c];
        return null;
    }
    _relay(kind, e) {
        const cell = this._cellAt(e);
        const fn = this.handler["canvas_" + kind];
        if (fn) fn.call(this.handler, cell, e);
    }

    static line_cells(a, b) {
        /* An 8-connected interpolation path between two cells (endpoints
         * included), ensuring that dragging a diagonal line can also paint
         * walls continuously. */
        const [[r0, c0], [r1, c1]] = [a, b];
        const dr = r1 - r0, dc = c1 - c0;
        const steps = Math.max(Math.abs(dr), Math.abs(dc));
        if (steps === 0) return [a];
        const out = [];
        for (let i = 0; i <= steps; i++)
            out.push([r0 + Math.floor(dr * i / steps + 0.5),
                      c0 + Math.floor(dc * i / steps + 0.5)]);
        return out;
    }
}
