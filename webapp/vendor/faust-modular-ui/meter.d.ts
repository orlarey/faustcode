export declare const AMBER: RGB;
export type RGB = [number, number, number];
export declare function decibelScale(dB: number): number;
export declare function levelColor(dB: number): RGB;
export declare const css: (c: RGB, k?: number) => string;
export declare class Meter {
    private readonly min;
    private readonly max;
    private readonly dB;
    private readonly vertical;
    readonly element: HTMLDivElement;
    private fLit;
    private fLength;
    private fLeds;
    private fCount;
    private fValue;
    constructor(min: number, max: number, dB: boolean, vertical: boolean);
    size(): {
        width: number;
        height: number;
        axis: number;
    };
    private signed;
    position(v: number): number;
    private color;
    layout(width: number, height: number): void;
    private scale;
    set(value: number): void;
}
