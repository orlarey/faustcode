/*  meter.ts
    A bargraph as the meters of the Modular look of the Qt applications of Faust (hwMeter, in QTUI.h): a glass
    with LEDs of one colour, or, with [unit:dB], of the colours of the levels; and its scale, with as many
    numbers as there is room for.
*/
const GLASS = 14; // width of the glass
const PITCH = 5, END = 6; // step of the LEDs, margin at both ends
const FONT = '9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'; // modular.css
const MARK = 7, SIGN = 5; // from the glass to the texts, width of a sign
export const AMBER = [255, 176, 40];
// The place of a level in dB, as on the meters of recorders: more room for the high levels.
export function decibelScale(dB) {
    if (dB < -60)
        return (dB + 70) * 0.0025;
    if (dB < -50)
        return (dB + 60) * 0.005 + 0.025;
    if (dB < -40)
        return (dB + 50) * 0.0075 + 0.075;
    if (dB < -30)
        return (dB + 40) * 0.015 + 0.15;
    if (dB < -20)
        return (dB + 30) * 0.02 + 0.3;
    return (dB + 20) * 0.025 + 0.5;
}
export function levelColor(dB) {
    if (dB <= -10)
        return [60, 215, 80];
    if (dB <= -6)
        return [165, 225, 45];
    if (dB <= -3)
        return [245, 215, 40];
    if (dB <= 0)
        return [255, 150, 30];
    return [255, 50, 40];
}
export const css = (c, k = 1) => `rgb(${c.map((v) => Math.min(255, Math.round(v * k))).join(",")})`;
const number = (v) => String(Number(Math.abs(v).toPrecision(4)));
let ruler = null;
function textWidth(text) {
    ruler ??= document.createElement("canvas").getContext("2d");
    if (!ruler)
        return text.length * 5.2;
    ruler.font = FONT;
    return ruler.measureText(text).width;
}
export class Meter {
    min;
    max;
    dB;
    vertical;
    element = document.createElement("div");
    fLit = null;
    fLength = 0;
    fLeds = 0;
    fCount = -1;
    fValue = NaN;
    constructor(min, max, dB, vertical) {
        this.min = min;
        this.max = max;
        this.dB = dB;
        this.vertical = vertical;
        this.element.className = "meter body";
    }
    // The body of the meter: a vertical one is as wide on both sides of its glass, which is on its axis.
    size() {
        if (!this.vertical)
            return { width: 220, height: GLASS + 18, axis: GLASS / 2 };
        const shown = [this.min, this.max, ...(this.dB ? (this.min < -10 ? [-10] : []) : [(this.min + this.max) / 2])];
        const signs = shown.some((v) => this.signed(v)) ? SIGN + 2 : 0;
        const scale = Math.ceil(MARK + signs + Math.max(...shown.map((v) => textWidth(number(v)))) + 1);
        return { width: GLASS + 2 * scale, height: 170, axis: 85 };
    }
    signed(v) {
        return v < 0 || (this.dB && v > 0);
    }
    // The place of a value on the glass, 0 to 1.
    position(v) {
        const at = (x) => this.dB ? decibelScale(x) : x;
        const low = at(this.min), high = at(this.max);
        return high != low ? Math.min(1, Math.max(0, (at(v) - low) / (high - low))) : 0;
    }
    color(x) {
        if (!this.dB)
            return AMBER;
        let low = this.min, high = this.max;
        for (let i = 0; i < 20; i++) {
            const m = (low + high) / 2;
            if (this.position(m) < x)
                low = m;
            else
                high = m;
        }
        return levelColor((low + high) / 2);
    }
    // Draws the glass and the scale, once the size is known.
    layout(width, height) {
        const total = Math.round(this.vertical ? height : width);
        if (total == this.fLength)
            return;
        this.fLength = total;
        const inside = total - 2 * END;
        const n = Math.max(1, Math.floor(inside / PITCH)), step = inside / n;
        this.fLeds = n;
        const left = this.vertical ? (width - GLASS) / 2 : 0;
        const led = (i, d = 0) => {
            const a = END + i * step + 0.5;
            return this.vertical
                ? { x: left + 3 - 1.5 * d, y: total - a - step + 1 - d, w: GLASS - 6 + 3 * d, h: step - 1 + 2 * d }
                : { x: a - d, y: 3 - 1.5 * d, w: step - 1 + 2 * d, h: GLASS - 6 + 3 * d };
        };
        const rect = (r, fill, more = "") => `<rect x="${r.x.toFixed(2)}" y="${r.y.toFixed(2)}" width="${r.w.toFixed(2)}" height="${r.h.toFixed(2)}" fill="${fill}"${more}/>`;
        let off = "", on = "";
        for (let i = 0; i < n; i++) {
            const c = this.color((i + 0.5) / n), r = led(i);
            off += rect(r, css(c, 1 / 5.2));
            const core = this.vertical ? { ...r, x: r.x + 2, w: r.w - 4 } : { ...r, y: r.y + 2, h: r.h - 4 };
            on += rect(led(i, 1), css(c), ' fill-opacity=".24"') + rect(r, css(c)) + rect(core, css(c, 1.3));
        }
        const glass = this.vertical ? `x="${left}" y="0" width="${GLASS}" height="${total}"` : `x="0" y="0" width="${total}" height="${GLASS}"`;
        const inner = this.vertical ? `x="${left + 1}" y="1" width="${GLASS - 2}" height="${total - 2}"` : `x="1" y="1" width="${total - 2}" height="${GLASS - 2}"`;
        const svg = (name, body) => `<svg class="${name}" width="${width}" height="${height}">${body}</svg>`;
        this.element.innerHTML = svg("glass", `<rect ${glass} rx="3" fill="#4a4b50"/><rect ${inner} rx="2.5" fill="#09090a"/>${off}${this.scale(inside, left, total, width)}`) + svg("lit", on);
        this.fLit = this.element.querySelector(".lit");
        this.fCount = -1;
        this.set(this.fValue);
    }
    scale(inside, left, total, width) {
        const used = [];
        let out = "";
        const signs = [this.min, this.max].some((v) => this.signed(v)) ? SIGN + 2 : 0;
        const mark = (v) => {
            const at = this.position(v) * inside, text = number(v), digits = textWidth(text), sign = this.signed(v) ? SIGN + 2 : 0;
            const size = this.vertical ? 10 : digits + 2 * sign + 6;
            if (used.some((u) => Math.abs(u.at - at) < (u.size + size) / 2))
                return;
            used.push({ at, size });
            const write = (x, y, signX) => {
                if (sign > 0)
                    out += `<path d="M${signX} ${y}h${SIGN}${v > 0 ? `M${signX + SIGN / 2} ${y - SIGN / 2}v${SIGN}` : ""}"/>`;
                out += `<text x="${x.toFixed(1)}" y="${y + 3.3}">${text}</text>`;
            };
            if (this.vertical) {
                const y = Math.floor(total - END - at) + 0.5, x = left + GLASS;
                out += `<path d="M${x} ${y}h3"/>`;
                write(x + MARK + signs, y, x + MARK);
            }
            else {
                const x = Math.floor(END + at) + 0.5, from = Math.min(Math.max(sign, x - digits / 2), width - digits), y = GLASS + 11.5;
                out += `<path d="M${x} ${GLASS}v3"/>`;
                write(from, y, Math.floor(from - sign));
            }
        };
        if (this.dB) {
            if (this.min <= 0 && this.max >= 0)
                mark(0);
            mark(this.max);
            mark(this.min);
            for (let v = -10; v > this.min; v -= 10)
                mark(v);
            for (let v = -6; v < this.max; v += 3)
                if (v > this.min)
                    mark(v);
        }
        else {
            mark(this.min);
            mark(this.max);
            mark((this.min + this.max) / 2);
        }
        return `<g class="scale">${out}</g>`;
    }
    // A LED is lit when the value reaches its middle.
    set(value) {
        this.fValue = value;
        if (!this.fLit)
            return;
        const at = value > this.min ? this.position(value) : 0;
        const count = Number.isFinite(value) && value > this.min ? Math.round(at * this.fLeds) : 0;
        if (count == this.fCount)
            return;
        this.fCount = count;
        const hidden = count == 0 ? "100%" : `${(this.fLength - END - count * ((this.fLength - 2 * END) / this.fLeds) - 1).toFixed(1)}px`;
        this.fLit.style.clipPath = this.vertical ? `inset(${hidden} 0 0 0)` : `inset(0 ${hidden} 0 0)`;
    }
}
