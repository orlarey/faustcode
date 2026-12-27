/*  slider-scale.ts
    The scale of a slider: the value of each position of its HTML range input, and back.

    - linear (default): value = min + position·step, positions 0..(max − min)/step;
    - logarithmic ([scale:log], as in faustcode and the Faust UIs), only for positive ranges
      (0 < min < max): value = min·(max/min)^(position/N), on the same number N of positions, rounded
      to the step of the widget and kept in [min, max], so always > 0. With min ≤ 0 the logarithm is
      undefined: the slider stays linear.

    A value set by the program is kept as it is: the position only shows it.
*/
export function wantsLog(meta) {
    return (meta ?? []).some((m) => (m.scale ?? "").trim().toLowerCase() == "log");
}
export function sliderRange(item) {
    const min = Number(item.min), max = Number(item.max);
    const step = Number(item.step) > 0 ? Number(item.step) : (max - min) / 1000 || 1;
    const log = wantsLog(item.meta) && min > 0 && max > min;
    return { min, max, step, log };
}
// Number of positions of the slider (its HTML max).
export function sliderSteps(range) {
    return Math.max(1, Math.round((range.max - range.min) / range.step));
}
const clamp = (range, value) => Math.min(range.max, Math.max(range.min, value));
export function valueAt(range, position) {
    const steps = sliderSteps(range);
    const p = Math.min(steps, Math.max(0, position));
    if (!range.log)
        return clamp(range, range.min + p * range.step);
    const exact = range.min * Math.pow(range.max / range.min, p / steps);
    // on the step of the widget, and never below the minimum (> 0)
    return clamp(range, range.min + Math.round((exact - range.min) / range.step) * range.step);
}
export function positionOf(range, value) {
    const steps = sliderSteps(range);
    if (!Number.isFinite(value))
        return 0;
    const v = clamp(range, value);
    if (!range.log)
        return Math.round((v - range.min) / range.step);
    return Math.round(steps * Math.log(v / range.min) / Math.log(range.max / range.min));
}
// A value typed: kept in the range, on the grid of the step.
export function typedValue(range, value) {
    const v = clamp(range, value);
    return clamp(range, range.min + Math.round((v - range.min) / range.step) * range.step);
}
// The decimals of the step: none for an integer.
export function decimals(step) {
    const text = String(step ?? 1);
    const e = /e-(\d+)$/i.exec(text);
    const digits = text.replace(/e.*$/i, "").split(".")[1]?.length ?? 0;
    return Math.min(20, digits + (e ? Number(e[1]) : 0));
}
