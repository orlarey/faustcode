// graph-source.js — the values of the graphs of a program, for its panel.
//
// graph("label", N, min, max) shows N consecutive values of a signal. The panel
// (vendor/faust-modular-ui) asks for them while a graph is seen; the node of
// faustwasm gives them. The panel lives longer than the node, which is made
// when the audio starts and removed when it stops: what the panel reads is kept
// here, and asked again to each new node.

export class GraphSources {
  constructor() {
    this.node = null;
    this.sampleRate = 48000;
    this.readings = new Map(); // path → { owner, handler, reading }
  }

  /** The node that plays, or null. */
  connect(node, sampleRate) {
    this.node = node && typeof node.setGraphHandler === 'function' ? node : null;
    if (sampleRate) this.sampleRate = sampleRate;
    for (const [path, { handler, reading }] of this.readings) this.node?.setGraphHandler(path, handler, reading);
  }

  /**
   * The source of one panel. While a program is compiled again, the new panel
   * is there before the former one is removed: what this one stops reading must
   * not stop the other.
   */
  panel() {
    const sources = this;
    const owner = {};
    return {
      get sampleRate() {
        return sources.sampleRate;
      },
      setGraphHandler(path, handler, reading) {
        if (handler) sources.readings.set(path, { owner, handler, reading });
        else if (sources.readings.get(path)?.owner === owner) sources.readings.delete(path);
        else return false;
        return sources.node ? sources.node.setGraphHandler(path, handler, reading) : true;
      },
    };
  }
}
