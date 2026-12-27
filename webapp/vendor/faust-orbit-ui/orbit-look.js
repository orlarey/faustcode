/**
 * What is drawn on the canvases, with the look of the front panel of a
 * hardware module (the Modular look of faust-modular-ui): marks printed on
 * a light plate, and what can be moved on it, flat dark discs, each with a
 * dot of its colour and an arc around it for its value. The plate itself is
 * the background of the elements (--orbit-plate in the stylesheet).
 */
const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif';
const INK = '#222328';
const HALO = 'rgba(221, 221, 219, 0.8)'; // --orbit-plate, around the texts
const FOCUS = '#0076be';
const DARK = '#303136';
const DISC = 'rgba(38, 39, 44, 0.85)'; // the discs: what is printed under them is guessed
const SCREEN = '#121214';
const SCREEN_EDGE = '#3a3a3e';
const LIGHT = '#ffcd28';
const TURN = Math.PI * 2;
/** Radius of a cap with its arc, and of the pointer's target around its centre. */
export const CAP_RADIUS = 14;
export const CAP_HIT_RADIUS = 16;
const DISC_RADIUS = 10.5;
/** Smaller caps when there are too many of them for the circle: down to 60 %. */
export function capScale(count, outer) {
    const room = (TURN * outer) / Math.max(1, count);
    return Math.max(0.6, Math.min(1, room / (2 * CAP_RADIUS + 2)));
}
function disc(ctx, x, y, r, fill) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TURN);
    ctx.fillStyle = fill;
    ctx.fill();
}
function circle(ctx, x, y, r, stroke, width) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TURN);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
}
/** A flat disc of smoked glass, a little above the plate: its shadow is only seen around it. */
function raised(ctx, x, y, r) {
    const below = r > 15 ? 3 : 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 2 * r, y - 2 * r, 4 * r, 4 * r);
    ctx.arc(x, y, r, 0, TURN, true);
    ctx.clip();
    disc(ctx, x, y + below, r + 0.5, 'rgba(0, 0, 0, 0.13)');
    ctx.restore();
    disc(ctx, x, y, r, DISC);
}
/** A grid printed on the plate, very light. */
export function drawGrid(ctx, origin, step, limits) {
    const { minX, minY, maxX, maxY } = limits;
    ctx.beginPath();
    for (let x = origin.x - Math.floor((origin.x - minX) / step) * step; x <= maxX; x += step) {
        ctx.moveTo(Math.round(x) + 0.5, minY);
        ctx.lineTo(Math.round(x) + 0.5, maxY);
    }
    for (let y = origin.y - Math.floor((origin.y - minY) / step) * step; y <= maxY; y += step) {
        ctx.moveTo(minX, Math.round(y) + 0.5);
        ctx.lineTo(maxX, Math.round(y) + 0.5);
    }
    ctx.strokeStyle = 'rgba(34, 35, 40, 0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();
}
/**
 * The marks of the orbit: a thin circle for the lowest values, and dotted
 * circles at the quarters of the way to the centre.
 * `held`: the circle is pointed at or dragged, it can change its radius.
 */
export function drawOrbitMarks(ctx, x, y, inner, outer, held) {
    ctx.save();
    for (const u of [0.25, 0.5, 0.75]) {
        ctx.setLineDash([1, 5]);
        circle(ctx, x, y, outer - u * (outer - inner), 'rgba(34, 35, 40, 0.3)', 1);
    }
    ctx.setLineDash([]);
    circle(ctx, x, y, outer, held ? FOCUS : 'rgba(34, 35, 40, 0.42)', held ? 2 : 1);
    ctx.restore();
}
/** The centre: a wide cap with a cross, that moves the whole orbit. */
export function drawCenter(ctx, x, y, r) {
    ctx.save();
    raised(ctx, x, y, r);
    const half = Math.max(4, Math.min(8, r * 0.28));
    ctx.beginPath();
    ctx.moveTo(x - half, y);
    ctx.lineTo(x + half, y);
    ctx.moveTo(x, y - half);
    ctx.lineTo(x, y + half);
    ctx.strokeStyle = '#fff';
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
}
/**
 * The marker of the presets' map: a ring as wide as a cap, that lets the
 * preset under it be seen.
 */
export const MARKER_RADIUS = 20;
export function drawMarker(ctx, x, y) {
    const r = MARKER_RADIUS - 2;
    circle(ctx, x, y + 1.5, r, 'rgba(0, 0, 0, 0.13)', 4.5);
    circle(ctx, x, y, r, DARK, 4);
}
export function drawCap(ctx, x, y, look) {
    const { color, level, enabled = true, selected = false, text, scale = 1 } = look;
    ctx.save();
    ctx.translate(x * (1 - scale), y * (1 - scale));
    ctx.scale(scale, scale);
    if (selected) {
        ctx.globalAlpha = 0.22;
        disc(ctx, x, y, CAP_RADIUS + 4.5, color);
        ctx.globalAlpha = 1;
    }
    if (!enabled)
        ctx.globalAlpha = 0.4;
    raised(ctx, x, y, DISC_RADIUS);
    circle(ctx, x, y, CAP_RADIUS, 'rgba(34, 35, 40, 0.13)', 2.2);
    if (level > 0.001) {
        ctx.beginPath();
        ctx.arc(x, y, CAP_RADIUS, -Math.PI / 2, -Math.PI / 2 + TURN * Math.min(1, level));
        ctx.strokeStyle = enabled ? color : INK;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.stroke();
    }
    disc(ctx, x, y, text === undefined ? 4 : 7.4, enabled ? color : '#a5a6aa');
    if (text !== undefined) {
        ctx.fillStyle = '#17171a';
        ctx.font = `700 9px ${SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x, y + 0.5);
    }
    ctx.restore();
}
/** The name of a cap, printed beside it, outwards. */
export function drawCapName(ctx, text, x, y, left, enabled, selected, scale = 1) {
    const away = (selected ? 20 : 17) * scale;
    ctx.save();
    ctx.font = `600 11px ${SANS}`;
    ctx.textAlign = left ? 'right' : 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = HALO;
    ctx.globalAlpha = enabled ? 1 : 0.45;
    ctx.strokeText(text, x + (left ? -away : away), y - 10 * scale);
    ctx.fillStyle = INK;
    ctx.fillText(text, x + (left ? -away : away), y - 10 * scale);
    ctx.restore();
}
/** A hint on a small display, its box inside the given limits. */
export function drawHint(ctx, text, x, y, limits, edge = SCREEN_EDGE) {
    ctx.save();
    ctx.font = `700 11px ${SANS}`;
    const w = Math.ceil(ctx.measureText(text).width) + 16;
    const h = 22;
    const left = Math.max(limits.minX + 4, Math.min(limits.maxX - w - 4, x));
    const top = Math.max(limits.minY + 4, Math.min(limits.maxY - h - 4, y));
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 4);
    ctx.fillStyle = SCREEN;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = LIGHT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + 8, top + h / 2 + 0.5);
    ctx.restore();
}
/** A text printed in the middle of the plate. */
export function drawMessage(ctx, text, x, y) {
    ctx.save();
    ctx.fillStyle = '#4c4e56';
    ctx.font = `13px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
}
