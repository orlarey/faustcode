/**
 * What is drawn on the canvases, with the look of the front panel of a
 * hardware module (the Modular look of faust-modular-ui): marks printed on
 * a light plate, and what can be moved on it, flat dark discs, each with a
 * dot of its colour and an arc around it for its value. The plate itself is
 * the background of the elements (--orbit-plate in the stylesheet).
 */
/** Radius of a cap with its arc, and of the pointer's target around its centre. */
export declare const CAP_RADIUS = 14;
export declare const CAP_HIT_RADIUS = 16;
type Ctx = CanvasRenderingContext2D;
/** Smaller caps when there are too many of them for the circle: down to 60 %. */
export declare function capScale(count: number, outer: number): number;
type Limits = {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
};
/** A grid printed on the plate, very light. */
export declare function drawGrid(ctx: Ctx, origin: {
    x: number;
    y: number;
}, step: number, limits: Limits): void;
/**
 * The marks of the orbit: a thin circle for the lowest values, and dotted
 * circles at the quarters of the way to the centre.
 * `held`: the circle is pointed at or dragged, it can change its radius.
 */
export declare function drawOrbitMarks(ctx: Ctx, x: number, y: number, inner: number, outer: number, held: boolean): void;
/** The centre: a wide cap with a cross, that moves the whole orbit. */
export declare function drawCenter(ctx: Ctx, x: number, y: number, r: number): void;
/**
 * The marker of the presets' map: a ring as wide as a cap, that lets the
 * preset under it be seen.
 */
export declare const MARKER_RADIUS = 20;
export declare function drawMarker(ctx: Ctx, x: number, y: number): void;
export type CapLook = {
    color: string;
    level: number;
    enabled?: boolean;
    selected?: boolean;
    text?: string;
    scale?: number;
};
export declare function drawCap(ctx: Ctx, x: number, y: number, look: CapLook): void;
/** The name of a cap, printed beside it, outwards. */
export declare function drawCapName(ctx: Ctx, text: string, x: number, y: number, left: boolean, enabled: boolean, selected: boolean, scale?: number): void;
/** A hint on a small display, its box inside the given limits. */
export declare function drawHint(ctx: Ctx, text: string, x: number, y: number, limits: Limits, edge?: string): void;
/** A text printed in the middle of the plate. */
export declare function drawMessage(ctx: Ctx, text: string, x: number, y: number): void;
export {};
