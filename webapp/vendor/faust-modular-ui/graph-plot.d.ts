import { GraphElement, Peak } from "./graph-draw.js";
import { UIItem } from "./ui-tree.js";
export interface GraphItem extends UIItem {
    size: number;
    min: number;
    max: number;
}
export type GraphReading = "image" | "stream";
export type GraphHandler = (values: Float32Array, lost: boolean) => void | Promise<unknown>;
export interface GraphSource {
    setGraphHandler(path: string, handler: GraphHandler | null, reading?: GraphReading): boolean;
    readonly sampleRate: number;
}
export interface GraphColors {
    line: string;
    text: string;
    font: string;
}
export declare const isGraph: (item: UIItem) => item is GraphItem;
export declare const isSpectrum: (item: UIItem) => boolean;
export declare function paint(g: CanvasRenderingContext2D, elements: GraphElement[], colors: GraphColors, spectrum: boolean): void;
export declare class GraphPlot {
    readonly item: GraphItem;
    private readonly fSource;
    private readonly fSetting;
    readonly spectrum: boolean;
    peak: Peak | null;
    private readonly fAnalysis;
    private fImage;
    private fLevels;
    private fReading;
    private fFresh;
    private fGaps;
    private fDrawn;
    constructor(item: GraphItem, fSource: GraphSource, fSetting: (label: string) => number | undefined);
    draw(g: CanvasRenderingContext2D, width: number, height: number, colors: GraphColors, log: boolean): void;
    get peakText(): string;
    private followed;
    private read;
    stop(): void;
}
