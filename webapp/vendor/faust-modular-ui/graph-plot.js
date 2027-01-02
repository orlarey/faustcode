/*  graph-plot.ts
    A graph of a program, read and drawn on a canvas:

    - [style:wave], the default: an image of N values, which the program starts (an oscilloscope); a long one is drawn
      while it fills;
    - [style:spectrum]: the spectrum of the signal, read as it comes.

    Two metadata name a setting of the program that the drawing follows: [span:Time], the duration shown, in ms, and
    [level:Threshold], a level drawn as a dotted line.

    The host calls draw() at each image while the graph is seen, and stop() when it is not: nothing is read then.
*/
import { FFT_SIZE, missingElements, peakText, SpectrumAnalysis, spectrumElements, strongestPeak, waveElements } from "./graph-draw.js";
import { metaValue } from "./ui-tree.js";
export const isGraph = (item) => item.type == "graph";
export const isSpectrum = (item) => metaValue(item, "style")?.trim().toLowerCase() == "spectrum";
const WHITE = (opacity) => `rgba(255, 255, 255, ${opacity})`;
const WAVE_LINES = { major: WHITE(0.08), minor: WHITE(0.03), level: WHITE(0.2) };
const SPECTRUM_LINES = { major: WHITE(0.18), minor: WHITE(0.055), level: WHITE(0.2) };
const GAPS = 4; // pieces of a stream that do not follow each other: the blocks are too large, the page is not late
// Draws the elements on a context set to CSS pixels.
export function paint(g, elements, colors, spectrum) {
    const lines = spectrum ? SPECTRUM_LINES : WAVE_LINES;
    g.save();
    g.font = colors.font;
    g.textBaseline = "middle";
    for (const e of elements) {
        switch (e.kind) {
            case "line":
                g.strokeStyle = lines[e.role];
                g.lineWidth = 1;
                g.setLineDash(e.role == "level" ? [3, 3] : []);
                g.beginPath();
                g.moveTo(e.x0, e.y0);
                g.lineTo(e.x1, e.y1);
                g.stroke();
                break;
            case "curve":
                g.strokeStyle = colors.line;
                g.lineWidth = 1.5;
                g.setLineDash([]);
                g.beginPath();
                for (let i = 0; i < e.points.length; i += 2)
                    g.lineTo(e.points[i], e.points[i + 1]);
                g.stroke();
                break;
            case "text":
                g.fillStyle = colors.text;
                g.textAlign = e.align;
                g.fillText(e.text, e.x, e.y);
                break;
            case "dot":
                g.fillStyle = colors.line;
                g.beginPath();
                g.arc(e.x, e.y, 3, 0, 2 * Math.PI);
                g.fill();
        }
    }
    g.restore();
}
export class GraphPlot {
    item;
    fSource;
    fSetting;
    spectrum;
    peak = null; // of the spectrum drawn
    fAnalysis;
    fImage = null;
    fLevels = null;
    fReading = false;
    fFresh = false;
    fGaps = 0;
    fDrawn = null; // the next image is asked for when this one is drawn
    // setting: the value of the setting of the program with this label, the nearest one in the groups of the graph
    constructor(item, fSource, fSetting) {
        this.item = item;
        this.fSource = fSource;
        this.fSetting = fSetting;
        this.spectrum = isSpectrum(item);
        this.fAnalysis = this.spectrum ? new SpectrumAnalysis(FFT_SIZE) : null;
    }
    // log: the axis of the frequencies of a spectrum
    draw(g, width, height, colors, log) {
        this.read();
        const { item, fSource: { sampleRate } } = this;
        let elements;
        if (!this.fAnalysis) {
            const { min, max, size } = item, values = this.fImage ?? [];
            elements = waveElements({ width, height, min, max, size, values, sampleRate, span: this.followed("span"), level: this.followed("level") });
        }
        else {
            const missing = this.fGaps >= GAPS;
            if (missing)
                this.fLevels = null;
            else if (this.fFresh && this.fAnalysis.ready)
                this.fLevels = this.fAnalysis.levels();
            this.fFresh = false;
            g.font = colors.font;
            const textWidth = (text) => g.measureText(text).width;
            elements = spectrumElements({ width, height, levels: this.fLevels, sampleRate, log, textWidth });
            if (missing)
                elements.push(...missingElements(item.size, width, height, textWidth));
            this.peak = this.fLevels && strongestPeak(this.fLevels, sampleRate);
        }
        paint(g, elements, colors, this.spectrum);
        this.fDrawn?.();
        this.fDrawn = null;
    }
    get peakText() { return this.peak ? peakText(this.peak) : ""; }
    followed(key) {
        const label = metaValue(this.item, key);
        return label ? this.fSetting(label) : undefined;
    }
    read() {
        if (this.fReading)
            return;
        this.fReading = true;
        const analysis = this.fAnalysis, path = this.item.address;
        if (analysis) {
            analysis.start();
            this.fLevels = null;
            this.fGaps = 0;
            this.fSource.setGraphHandler(path, (values, lost) => {
                if (lost)
                    analysis.cut();
                this.fGaps = lost ? this.fGaps + 1 : 0;
                analysis.push(values);
                this.fFresh = true;
            }, "stream");
        }
        else {
            this.fImage = null;
            this.fSource.setGraphHandler(path, (values) => {
                this.fImage = values.slice();
                return new Promise((drawn) => { this.fDrawn = drawn; });
            }, "image");
        }
    }
    // Reads nothing any more: the next draw() starts again, with new values.
    stop() {
        if (!this.fReading)
            return;
        this.fReading = false;
        try {
            this.fSource.setGraphHandler(this.item.address, null);
        }
        catch { /* the source is destroyed */ }
        this.fDrawn?.();
        this.fDrawn = null;
    }
}
