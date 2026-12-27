export interface SliderRange {
    min: number;
    max: number;
    step: number;
    log: boolean;
}
interface SliderItem {
    min: string | number;
    max: string | number;
    step: string | number;
    meta?: Array<{
        scale?: string;
    }>;
}
export declare function wantsLog(meta: SliderItem["meta"]): boolean;
export declare function sliderRange(item: SliderItem): SliderRange;
export declare function sliderSteps(range: SliderRange): number;
export declare function valueAt(range: SliderRange, position: number): number;
export declare function positionOf(range: SliderRange, value: number): number;
export declare function typedValue(range: SliderRange, value: number): number;
export declare function decimals(step: number | string | undefined): number;
export {};
