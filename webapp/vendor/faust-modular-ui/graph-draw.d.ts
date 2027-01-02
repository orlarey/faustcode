export type GraphElement = {
    kind: "line";
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    role: LineRole;
} | {
    kind: "curve";
    points: number[];
} | {
    kind: "text";
    x: number;
    y: number;
    align: TextAlign;
    text: string;
} | {
    kind: "dot";
    x: number;
    y: number;
};
export type LineRole = "major" | "minor" | "level";
export type TextAlign = "left" | "center" | "right";
export type TextWidth = (text: string) => number;
/********************************************************************
***************************** THE WAVE ******************************
********************************************************************/
export interface Wave {
    width: number;
    height: number;
    min: number;
    max: number;
    size: number;
    values: ArrayLike<number>;
    sampleRate: number;
    span?: number;
    level?: number;
}
export declare function yOfValue(v: number, { min, max, height }: {
    min: number;
    max: number;
    height: number;
}): number;
export declare function shownValues({ size, span, sampleRate }: Pick<Wave, "size" | "span" | "sampleRate">): number;
export declare function waveElements(wave: Wave): GraphElement[];
/********************************************************************
*************************** THE SPECTRUM ****************************
********************************************************************/
export declare const FFT_SIZE = 8192;
export declare const FLOOR_DB = -110;
export declare class SpectrumAnalysis {
    readonly size: number;
    private readonly fSmoothing;
    private readonly fRing;
    private fAt;
    private fCount;
    private readonly fWindow;
    private readonly fSmoothed;
    private readonly fRe;
    private readonly fIm;
    private readonly fCos;
    private readonly fSin;
    private readonly fReversed;
    constructor(size?: number, fSmoothing?: number);
    push(values: ArrayLike<number>): void;
    cut(): void;
    start(): void;
    get ready(): boolean;
    levels(): Float32Array;
}
export interface Peak {
    freq: number;
    db: number;
}
export interface Spectrum {
    width: number;
    height: number;
    levels: ArrayLike<number> | null;
    sampleRate: number;
    log: boolean;
    textWidth: TextWidth;
}
export declare const xOfFreq: (f: number, { log, width, sampleRate }: Pick<Spectrum, "log" | "width" | "sampleRate">) => number;
export declare const freqOfX: (x: number, { log, width, sampleRate }: Pick<Spectrum, "log" | "width" | "sampleRate">) => number;
export declare function strongestPeak(levels: ArrayLike<number>, sampleRate: number): Peak | null;
export declare function noteOf(f: number): string;
export declare function peakText({ freq, db }: Peak): string;
export declare function columnLevels(levels: ArrayLike<number>, axis: Pick<Spectrum, "log" | "width" | "sampleRate">): Float32Array;
export declare function spectrumElements(spectrum: Spectrum): GraphElement[];
export declare function missingElements(size: number, width: number, height: number, textWidth: TextWidth): GraphElement[];
