var __typeError = (msg) => {
  throw TypeError(msg);
};
var __accessCheck = (obj, member, msg) => member.has(obj) || __typeError("Cannot " + msg);
var __privateGet = (obj, member, getter) => (__accessCheck(obj, member, "read from private field"), getter ? getter.call(obj) : member.get(obj));
var __privateAdd = (obj, member, value) => member.has(obj) ? __typeError("Cannot add the same private member more than once") : member instanceof WeakSet ? member.add(obj) : member.set(obj, value);
var __privateSet = (obj, member, value, setter) => (__accessCheck(obj, member, "write to private field"), setter ? setter.call(obj, value) : member.set(obj, value), value);

// src/instantiateFaustModuleFromFile.ts
var nodeBuiltin = async (name) => {
  const nodeProcess = globalThis.process;
  if (typeof (nodeProcess == null ? void 0 : nodeProcess.getBuiltinModule) === "function")
    return nodeProcess.getBuiltinModule(name);
  return import(
    /* @vite-ignore */
    /* webpackIgnore: true */
    name
  );
};
var instantiateFaustModuleFromFile = async (jsFile, dataFile = jsFile.replace(/c?js$/, "data"), wasmFile = jsFile.replace(/c?js$/, "wasm")) => {
  var _a, _b;
  let FaustModule;
  let dataBinary;
  let wasmBinary;
  const jsCodeHead = /var (\w+)\s*=\s*\(/;
  if (typeof window === "object") {
    let jsCode = await (await fetch(jsFile)).text();
    jsCode = `${jsCode}
export default ${(_a = jsCode.match(jsCodeHead)) == null ? void 0 : _a[1]};
`;
    const jsFileMod = URL.createObjectURL(
      new Blob([jsCode], { type: "text/javascript" })
    );
    FaustModule = (await import(
      /* webpackIgnore: true */
      jsFileMod
    )).default;
    dataBinary = await (await fetch(dataFile)).arrayBuffer();
    wasmBinary = await (await fetch(wasmFile)).arrayBuffer();
  } else {
    const { promises: fs } = await nodeBuiltin("fs");
    const { pathToFileURL } = await nodeBuiltin("url");
    let jsCode = await fs.readFile(jsFile, { encoding: "utf-8" });
    jsCode = `
import process from "process";
import * as path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const __filename = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);

${jsCode}

export default ${(_b = jsCode.match(jsCodeHead)) == null ? void 0 : _b[1]};
`;
    const unique = `${process.pid.toString(36)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const jsFileMod = jsFile.replace(/c?js$/, `${unique}.mjs`);
    await fs.writeFile(jsFileMod, jsCode);
    try {
      FaustModule = (await import(
        /* webpackIgnore: true */
        pathToFileURL(jsFileMod).href
      )).default;
    } finally {
      await fs.unlink(jsFileMod).catch(() => {
      });
    }
    dataBinary = new Uint8Array(await fs.readFile(dataFile)).buffer;
    wasmBinary = new Uint8Array(await fs.readFile(wasmFile)).buffer;
  }
  const faustModule = await FaustModule({
    wasmBinary,
    getPreloadedPackage: (remotePackageName, remotePackageSize) => {
      if (remotePackageName === "libfaust-wasm.data") return dataBinary;
      return new ArrayBuffer(0);
    }
  });
  return faustModule;
};
var instantiateFaustModuleFromFile_default = instantiateFaustModuleFromFile;

// src/FaustAudioWorkletProcessor.ts
var getFaustAudioWorkletProcessor = (dependencies, faustData, register = true) => {
  const { registerProcessor, AudioWorkletProcessor, sampleRate } = globalThis;
  const audioClock = globalThis;
  const kBlockSize = 128;
  const statusChannel = (status) => status >= 128 && status < 240 ? status & 15 : -1;
  const messageChannel = (msg) => {
    switch (msg.type) {
      case "midi":
        return statusChannel(msg.data[0]);
      case "wam-midi":
        return statusChannel(msg.data.bytes[0]);
      case "ctrlChange":
      case "pitchWheel":
      case "keyOn":
      case "keyOff":
        return msg.data[0];
      default:
        return -1;
    }
  };
  const kFromAutomation = -2;
  const kFromSensors = -1;
  const kCancelled = () => {
  };
  const kRampChanges = 16;
  const kRampStride = 16;
  const {
    FaustBaseWebAudioDsp: FaustBaseWebAudioDsp2,
    FaustWasmInstantiator: FaustWasmInstantiator2,
    FaustAudioWorkletProcessorCommunicator: FaustAudioWorkletProcessorCommunicator2
  } = dependencies;
  const { processorName, dspName, dspMeta, effectMeta, poly } = faustData;
  const analysePolyParameters = (item) => {
    const polyKeywords = [
      "/gate",
      "/freq",
      "/gain",
      "/key",
      "/vel",
      "/velocity"
    ];
    const isPolyReserved = "address" in item && !!polyKeywords.find((k) => item.address.endsWith(k));
    if (poly && isPolyReserved) return null;
    if (item.type === "vslider" || item.type === "hslider" || item.type === "nentry") {
      return {
        name: item.address,
        defaultValue: item.init || 0,
        minValue: item.min || 0,
        maxValue: item.max || 0
      };
    } else if (item.type === "button" || item.type === "checkbox") {
      return {
        name: item.address,
        defaultValue: item.init || 0,
        minValue: 0,
        maxValue: 1
      };
    }
    return null;
  };
  class FaustAudioWorkletProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super(options);
      this.paramValuesCache = {};
      /**
       * Set while the DSP applies a write that came from the node -- a
       * `param` message or an `AudioParam` -- so that its `in-param` echo
       * can say so. Writes made here on their own (a sensor mapping, a
       * MIDI controller) are the ones the node cannot know about.
       */
      this.fNodeWrite = false;
      /**
       * Port messages waiting for the block they were timestamped for.
       *
       * Sorted by frame, then by arrival. `process` drains everything up to
       * the end of the block it is about to render; the rest waits.
       */
      this.fEventQueue = [];
      this.fEventSeq = 0;
      /**
       * The events of the block about to be rendered.
       *
       * Refilled rather than reallocated, so a quiet block allocates
       * nothing.
       */
      this.fBlockEvents = [];
      /**
       * Scratch space for the frames one control's automation changed on.
       * Reused for the same reason as `fBlockEvents`.
       */
      this.fChangedFrames = [];
      this.fCommunicator = new FaustAudioWorkletProcessorCommunicator2(
        this.port
      );
      const { parameterDescriptors } = this.constructor;
      parameterDescriptors.forEach((pd) => {
        this.paramValuesCache[pd.name] = pd.defaultValue || 0;
      });
      const { moduleId, instanceId } = options.processorOptions;
      if (!moduleId || !instanceId) return;
      this.wamInfo = { moduleId, instanceId };
    }
    static get parameterDescriptors() {
      const params = [];
      const origin = /* @__PURE__ */ new Map();
      const collect = (side) => (item) => {
        const param = analysePolyParameters(item);
        if (!param) return;
        const previous = origin.get(param.name);
        if (previous === side) {
          throw new Error(
            `Faust: control "${param.name}" is declared twice in the ${side}. Two widgets resolved to the same path, so one of them would be unreachable. Give them distinct labels or groups.`
          );
        }
        if (previous !== void 0) {
          throw new Error(
            `Faust: control "${param.name}" is declared both in the ${previous} and in the ${side}. A polyphonic DSP cannot share a control path between \`process\` and \`effect\`: setParamValue routes a path to one side only, so the other would keep its default. Declare it under a distinct path on each side and have the host write both.`
          );
        }
        origin.set(param.name, side);
        params.push(param);
      };
      FaustBaseWebAudioDsp2.parseUI(dspMeta.ui, collect("voice"));
      if (effectMeta)
        FaustBaseWebAudioDsp2.parseUI(effectMeta.ui, collect("effect"));
      return params;
    }
    setupWamEventHandler() {
      var _a;
      if (!this.wamInfo) return;
      const { moduleId, instanceId } = this.wamInfo;
      const { webAudioModules } = globalThis;
      const ModuleScope = webAudioModules.getModuleScope(
        moduleId
      );
      const paramMgrProcessor = (_a = ModuleScope == null ? void 0 : ModuleScope.paramMgrProcessors) == null ? void 0 : _a[instanceId];
      if (!paramMgrProcessor) return;
      if (paramMgrProcessor.handleEvent) return;
      paramMgrProcessor.handleEvent = (event) => {
        if (event.type === "wam-midi")
          this.atTime(
            event,
            () => this.midiMessage(event.data.bytes)
          );
      };
    }
    /**
     * Read a message's timestamp as a whole frame on the audio clock.
     * Null if it carries none, meaning now.
     *
     * Both routes round, and both reject anything non-finite. A fraction
     * would become a fractional slice count and a channel pointer partway
     * through a sample. A NaN compares false against every frame, so a
     * queued one would stay at the head of the queue and block every event
     * behind it.
     */
    messageFrame(msg) {
      const frame = Number.isFinite(msg.frame) ? msg.frame : Number.isFinite(msg.time) ? msg.time * sampleRate : null;
      return frame === null ? null : Math.round(frame);
    }
    /**
     * Apply `apply` now, or queue it for the frame the sender asked for.
     *
     * Untimed messages are applied on arrival, between two blocks, which
     * is equivalent to frame 0 of the next one. A throw from one of those
     * escapes the port handler and costs that message, as it always did.
     *
     * Timed ones have to catch. They run from inside `process`, and the
     * Web Audio spec's response to a `process` that throws is to fire
     * `processorerror` and stop calling the node -- so one bad message
     * would silence the device permanently.
     */
    atTime(msg, apply) {
      const frame = this.messageFrame(msg);
      if (frame === null) {
        apply();
        return;
      }
      const event = {
        frame,
        seq: this.fEventSeq++,
        channel: messageChannel(msg),
        apply: () => {
          try {
            apply();
          } catch (error) {
            console.error(
              `Faust: a message timed for frame ${frame} threw and was dropped`,
              error
            );
          }
        }
      };
      let i = this.fEventQueue.length;
      while (i > 0 && this.fEventQueue[i - 1].frame > frame) i--;
      this.fEventQueue.splice(i, 0, event);
    }
    /**
     * Cancel everything scheduled and not yet performed.
     *
     * A panic, or the end of the DSP's life, has to reach the notes that
     * have not sounded yet as well as the ones that have -- otherwise they
     * play afterwards, over a device that was told to be quiet.
     *
     * That means the queue and the rest of the block being rendered, whose
     * events have already left the queue. Messages only: automation and
     * sensor writes are the state of the controls through the block, and
     * an all-notes-off should not stop a filter sweep.
     */
    flushEvents() {
      this.fEventQueue.length = 0;
      for (const event of this.fBlockEvents) {
        if (event.seq >= 0) event.apply = kCancelled;
      }
    }
    /**
     * Cancel the MIDI messages of one channel scheduled and not yet
     * performed: what CC 120/123 on that channel asks for.
     *
     * All Notes Off and All Sound Off are channel mode messages, and the
     * polyphonic DSP only ends the voices of their channel: the notes
     * waiting on other channels, and the control messages, are left alone.
     *
     * @param channel - the MIDI channel, 0..15
     */
    flushChannelEvents(channel) {
      const queue = this.fEventQueue;
      let kept = 0;
      for (let i = 0; i < queue.length; i++) {
        if (queue[i].channel !== channel) queue[kept++] = queue[i];
      }
      queue.length = kept;
      for (const event of this.fBlockEvents) {
        if (event.seq >= 0 && event.channel === channel)
          event.apply = kCancelled;
      }
    }
    /** Whether the DSP receives raw MIDI on `channel`, 0..15. */
    acceptsMidiChannel(channel) {
      const received = this.fDSPCode.getMidiChannel();
      return received === 0 || channel === received - 1;
    }
    /**
     * Whether a controller number silences the instrument.
     *
     * Exactly the two `FaustPolyWebAudioDsp.ctrlChange` treats as
     * all-notes-off for their channel. Not 121, which resets controllers
     * without ending a note, and not 122, which is a keyboard's local
     * control.
     */
    isPanic(ctrl) {
      return ctrl === 120 || ctrl === 123;
    }
    /**
     * One control's automation for the block, as events.
     *
     * A control that holds arrives as a single value, worth an event only
     * if it differs from what the DSP has. A control that moves arrives as
     * 128, and each change is an edge due on its own frame.
     *
     * Reading only `[0]`, as this used to, pushes every `setValueAtTime`
     * out to the next block boundary and misses a `1 -> 0 -> 1` inside one
     * block completely -- a gate that never retriggers.
     *
     * Above `kRampChanges` the control is ramping rather than stepping,
     * and is followed at `kRampStride`. See the constants.
     */
    collectAutomation(path, automation, events) {
      const changes = this.fChangedFrames;
      changes.length = 0;
      let last = this.paramValuesCache[path];
      for (let i = 0; i < automation.length; i++) {
        if (automation[i] === last) continue;
        last = automation[i];
        changes.push(i);
      }
      if (changes.length === 0) return;
      const stride = changes.length > kRampChanges ? kRampStride : 1;
      for (let n = 0; n < changes.length; n += stride) {
        const frame = changes[n];
        events.push(this.paramEvent(path, automation[frame], frame));
      }
      const lastChange = changes.length - 1;
      if (lastChange % stride) {
        const frame = changes[lastChange];
        events.push(this.paramEvent(path, automation[frame], frame));
      }
    }
    paramEvent(path, value, frame) {
      return {
        frame,
        seq: kFromAutomation,
        apply: () => this.setParamValue(path, value)
      };
    }
    /**
     * Everything due inside the block starting at `start`.
     *
     * Three sources: the automation each `AudioParam` handed over, any new
     * sensor readings, and the port messages timestamped for a frame
     * inside the block.
     *
     * Sorted by frame, and on a tie by source -- see `FaustTimedEventSeq`.
     */
    collectEvents(parameters, start) {
      const events = this.fBlockEvents;
      events.length = 0;
      for (const path in parameters) {
        this.collectAutomation(path, parameters[path], events);
      }
      if (this.fCommunicator.getNewAccDataAvailable()) {
        const acc = this.fCommunicator.getAcc();
        if (acc) {
          this.fCommunicator.setNewAccDataAvailable(false);
          const { invert, ...data } = acc;
          events.push({
            frame: 0,
            seq: kFromSensors,
            apply: () => this.propagateAcc(data, invert)
          });
        }
      }
      if (this.fCommunicator.getNewGyrDataAvailable()) {
        const gyr = this.fCommunicator.getGyr();
        if (gyr) {
          this.fCommunicator.setNewGyrDataAvailable(false);
          events.push({
            frame: 0,
            seq: kFromSensors,
            apply: () => this.propagateGyr(gyr)
          });
        }
      }
      const end = start + kBlockSize;
      let ordinal = 0;
      while (this.fEventQueue.length && this.fEventQueue[0].frame < end) {
        const event = this.fEventQueue.shift();
        event.frame = Math.max(0, event.frame - start);
        event.seq = ordinal++;
        events.push(event);
      }
      if (events.length > 1) {
        events.sort((a, b) => a.frame - b.frame || a.seq - b.seq);
      }
      return events;
    }
    process(inputs, outputs, parameters) {
      const events = this.collectEvents(
        parameters,
        audioClock.currentFrame
      );
      return this.fDSPCode.compute(inputs[0], outputs[0], events);
    }
    handleMessageAux(e) {
      const msg = e.data;
      switch (msg.type) {
        // Generic MIDI message
        case "midi": {
          this.atTime(msg, () => {
            const channel = msg.data[0] & 15;
            if (msg.data[0] >> 4 === 11 && this.isPanic(msg.data[1]) && this.acceptsMidiChannel(channel))
              this.flushChannelEvents(channel);
            this.midiMessage(msg.data);
          });
          break;
        }
        // Typed MIDI message
        case "ctrlChange": {
          this.atTime(msg, () => {
            if (this.isPanic(msg.data[1]))
              this.flushChannelEvents(msg.data[0]);
            this.ctrlChange(msg.data[0], msg.data[1], msg.data[2]);
          });
          break;
        }
        // Received MIDI channel, applied on arrival like the other
        // settings of the DSP
        case "midiChannel": {
          this.fDSPCode.setMidiChannel(msg.data);
          break;
        }
        case "pitchWheel": {
          this.atTime(
            msg,
            () => this.pitchWheel(msg.data[0], msg.data[1])
          );
          break;
        }
        case "keyOn": {
          this.atTime(
            msg,
            () => this.keyOn(msg.data[0], msg.data[1], msg.data[2])
          );
          break;
        }
        case "keyOff": {
          this.atTime(
            msg,
            () => this.keyOff(msg.data[0], msg.data[1], msg.data[2])
          );
          break;
        }
        // Generic data message
        case "param": {
          this.atTime(
            msg,
            () => this.setParamValue(msg.data.path, msg.data.value)
          );
          break;
        }
        // Plot handler set on demand
        case "setPlotHandler": {
          if (msg.data) {
            this.fDSPCode.setPlotHandler(
              (output, index, events) => this.port.postMessage({
                type: "plot",
                value: output,
                index,
                events
              })
            );
          } else {
            this.fDSPCode.setPlotHandler(null);
          }
          break;
        }
        // Non-finite guard set on demand
        case "setNonFiniteHandler": {
          this.fDSPCode.setNonFiniteHandler(
            msg.data ? () => this.port.postMessage({ type: "nonfinite" }) : null
          );
          break;
        }
        case "setupWamEventHandler": {
          this.setupWamEventHandler();
          break;
        }
        case "init": {
          this.fDSPCode.init();
          break;
        }
        case "instanceInit": {
          this.fDSPCode.instanceInit();
          break;
        }
        case "instanceClear": {
          this.flushEvents();
          this.fDSPCode.instanceClear();
          break;
        }
        case "instanceConstants": {
          this.fDSPCode.instanceConstants();
          break;
        }
        case "instanceResetUserInterface": {
          this.fDSPCode.instanceResetUserInterface();
          break;
        }
        case "start": {
          this.fDSPCode.start();
          break;
        }
        case "stop": {
          this.flushEvents();
          this.fDSPCode.stop();
          break;
        }
        case "destroy": {
          this.flushEvents();
          this.port.close();
          this.fDSPCode.destroy();
          break;
        }
        default:
          break;
      }
    }
    setParamValue(path, value) {
      this.fNodeWrite = true;
      this.fDSPCode.setParamValue(path, value);
      this.fNodeWrite = false;
      this.paramValuesCache[path] = value;
    }
    midiMessage(data) {
      this.fDSPCode.midiMessage(data);
    }
    ctrlChange(channel, ctrl, value) {
      this.fDSPCode.ctrlChange(channel, ctrl, value);
    }
    pitchWheel(channel, wheel) {
      this.fDSPCode.pitchWheel(channel, wheel);
    }
    keyOn(channel, pitch, velocity) {
      this.fDSPCode.keyOn(channel, pitch, velocity);
    }
    keyOff(channel, pitch, velocity) {
      this.fDSPCode.keyOff(channel, pitch, velocity);
    }
    propagateAcc(accelerationIncludingGravity, invert = false) {
      this.fDSPCode.propagateAcc(accelerationIncludingGravity, invert);
    }
    propagateGyr(event) {
      this.fDSPCode.propagateGyr(event);
    }
  }
  class FaustMonoAudioWorkletProcessor extends FaustAudioWorkletProcessor {
    constructor(options) {
      super(options);
      this.handleMessageAux = (e) => {
        super.handleMessageAux(e);
      };
      const { FaustMonoWebAudioDsp: FaustMonoWebAudioDsp2 } = dependencies;
      const { factory, sampleSize } = options.processorOptions;
      const instance = FaustWasmInstantiator2.createSyncMonoDSPInstance(factory);
      this.fDSPCode = new FaustMonoWebAudioDsp2(
        instance,
        sampleRate,
        sampleSize,
        128,
        factory.soundfiles
      );
      this.port.addEventListener("message", this.handleMessageAux);
      this.port.start();
      this.fDSPCode.setOutputParamHandler(
        (path, value) => this.port.postMessage({ path, value, type: "out-param" })
      );
      this.fDSPCode.setInputParamHandler(
        (path, value) => this.port.postMessage({
          path,
          value,
          type: "in-param",
          fromNode: this.fNodeWrite
        })
      );
      this.fDSPCode.start();
    }
  }
  class FaustPolyAudioWorkletProcessor extends FaustAudioWorkletProcessor {
    constructor(options) {
      super(options);
      // Raw MIDI goes to `FaustPolyWebAudioDsp.midiMessage`, which applies
      // the received channel before decoding notes. The base switch already
      // routes 'keyOn' and 'keyOff' through `this.keyOn` / `this.keyOff`,
      // overridden below.
      this.handleMessageAux = (e) => {
        if (e.data.type === "allNotesOff") {
          this.flushEvents();
          this.allNotesOff(e.data.data);
          return;
        }
        super.handleMessageAux(e);
      };
      const { FaustPolyWebAudioDsp: FaustPolyWebAudioDsp3 } = dependencies;
      const {
        voiceFactory,
        mixerModule,
        voices,
        effectFactory,
        sampleSize,
        stopLevel
      } = options.processorOptions;
      const instance = FaustWasmInstantiator2.createSyncPolyDSPInstance(
        voiceFactory,
        mixerModule,
        voices,
        effectFactory
      );
      const soundfiles = {
        ...effectFactory == null ? void 0 : effectFactory.soundfiles,
        ...voiceFactory.soundfiles
      };
      this.fDSPCode = new FaustPolyWebAudioDsp3(
        instance,
        sampleRate,
        sampleSize,
        128,
        soundfiles,
        stopLevel
      );
      this.port.addEventListener("message", this.handleMessageAux);
      this.port.start();
      this.fDSPCode.setOutputParamHandler(
        (path, value) => this.port.postMessage({ path, value, type: "out-param" })
      );
      this.fDSPCode.setInputParamHandler(
        (path, value) => this.port.postMessage({
          path,
          value,
          type: "in-param",
          fromNode: this.fNodeWrite
        })
      );
      this.fDSPCode.setActiveVoicesHandler(
        (count) => this.port.postMessage({ value: count, type: "active-voices" })
      );
      this.fDSPCode.start();
    }
    // Public API
    keyOn(channel, pitch, velocity) {
      this.fDSPCode.keyOn(channel, pitch, velocity);
    }
    keyOff(channel, pitch, velocity) {
      this.fDSPCode.keyOff(channel, pitch, velocity);
    }
    allNotesOff(hard) {
      this.fDSPCode.allNotesOff(hard);
    }
  }
  const Processor = poly ? FaustPolyAudioWorkletProcessor : FaustMonoAudioWorkletProcessor;
  if (register) {
    const name = processorName || dspName || (poly ? "mydsp_poly" : "mydsp");
    const scope = globalThis;
    if (!scope.__faustRegisteredProcessors) {
      scope.__faustRegisteredProcessors = /* @__PURE__ */ new Set();
    }
    if (!scope.__faustRegisteredProcessors.has(name)) {
      registerProcessor(name, Processor);
      scope.__faustRegisteredProcessors.add(name);
    }
  }
  return poly ? FaustPolyAudioWorkletProcessor : FaustMonoAudioWorkletProcessor;
};
var FaustAudioWorkletProcessor_default = getFaustAudioWorkletProcessor;

// src/FaustFFTAudioWorkletProcessor.ts
var getFaustFFTAudioWorkletProcessor = (dependencies, faustData, register = true) => {
  const { registerProcessor, AudioWorkletProcessor, sampleRate } = globalThis;
  const audioClock = globalThis;
  const kBlockSize = 128;
  const {
    FaustBaseWebAudioDsp: FaustBaseWebAudioDsp2,
    FaustWasmInstantiator: FaustWasmInstantiator2,
    FaustMonoWebAudioDsp: FaustMonoWebAudioDsp2,
    FaustAudioWorkletProcessorCommunicator: FaustAudioWorkletProcessorCommunicator2,
    FFTUtils
  } = dependencies;
  const { processorName, dspName, dspMeta, fftOptions } = faustData;
  const { windowFunctions, getFFT, fftToSignal, signalToFFT, signalToNoFFT } = FFTUtils;
  const ceil = (x, to) => Math.abs(to) < 1 ? Math.ceil(x * (1 / to)) / (1 / to) : Math.ceil(x / to) * to;
  const mod = (x, y) => (x % y + y) % y;
  const apply = (array, windowFunction) => {
    for (let i = 0; i < array.length; i++) {
      array[i] *= windowFunction(i, array.length);
    }
  };
  const fftParamKeywords = [
    "/fftSize",
    "/fftHopSize",
    "/fftOverlap",
    "/windowFunction",
    "/noIFFT"
  ];
  const setTypedArray = (to, from, offsetTo = 0, offsetFrom = 0) => {
    const toLength = to.length;
    const fromLength = from.length;
    const spillLength = Math.min(toLength, fromLength);
    let spilled = 0;
    let $to = mod(offsetTo, toLength) || 0;
    let $from = mod(offsetFrom, fromLength) || 0;
    while (spilled < spillLength) {
      const $spillLength = Math.min(
        spillLength - spilled,
        toLength - $to,
        fromLength - $from
      );
      const $fromEnd = $from + $spillLength;
      if ($from === 0 && $fromEnd === fromLength) to.set(from, $to);
      else to.set(from.subarray($from, $fromEnd), $to);
      $to = ($to + $spillLength) % toLength;
      $from = $fromEnd % fromLength;
      spilled += $spillLength;
    }
    return $to;
  };
  const analyseParameters = (item) => {
    const isFFTReserved = "address" in item && !!fftParamKeywords.find((k) => item.address.endsWith(k));
    if (isFFTReserved) return null;
    if (item.type === "vslider" || item.type === "hslider" || item.type === "nentry") {
      return {
        name: item.address,
        defaultValue: item.init || 0,
        minValue: item.min || 0,
        maxValue: item.max || 0
      };
    } else if (item.type === "button" || item.type === "checkbox") {
      return {
        name: item.address,
        defaultValue: item.init || 0,
        minValue: 0,
        maxValue: 1
      };
    }
    return null;
  };
  class FaustFFTAudioWorkletProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super(options);
      this.paramValuesCache = {};
      /**
       * Port messages waiting for the block they were timestamped for.
       *
       * The node puts a `time` on every control it sends. This processor
       * used to ignore it, which mattered most for MIDI messages: nothing
       * mirrors those onto an `AudioParam`, so the timestamp did nothing and
       * the message landed whenever it was posted.
       *
       * They now wait here and are applied at the top of the block that
       * contains the instant. Two limits:
       *
       * Block, not sample. This processor buffers input into an FFT window
       * and hands the DSP whole frames of spectrum, so a control write
       * partway through what it computes has no meaning.
       *
       * A `param` still resolves one block later than that. The
       * `[0]`-against-cache sync below reads the AudioParam at the start of
       * the block and writes the pre-`time` value back over it; the intended
       * value arrives with the next block. Nothing is computed in between,
       * so there is no artefact.
       */
      this.fEventQueue = [];
      this.destroyed = false;
      /** Pointer of next start sample to write of the FFT input window */
      this.$inputWrite = 0;
      /** Pointer of next start sample to read of the FFT input window */
      this.$inputRead = 0;
      /** Pointer of next start sample to write of the FFT output window */
      this.$outputWrite = 0;
      /** Pointer of next start sample to read of the FFT output window */
      this.$outputRead = 0;
      /** Not perform in IFFT when reconstruct the audio signal */
      this.noIFFT = false;
      /** audio data from input, array of channels */
      this.fftInput = [];
      /** audio data for output, array of channels */
      this.fftOutput = [];
      /** FFT Overlaps, 1 means no overlap */
      this.fftOverlap = 0;
      this.fftHopSize = 0;
      this.fftSize = 0;
      this.fftBufferSize = 0;
      this.fPlotHandler = null;
      this.fNonFiniteHandler = null;
      this.fCachedEvents = [];
      this.fBufferNum = 0;
      this.soundfiles = {};
      this.windowFunction = null;
      this.handleMessageAux = (e) => {
        var _a, _b, _c, _d;
        const msg = e.data;
        switch (msg.type) {
          // Generic MIDI message
          case "midi":
            this.atTime(msg, () => this.midiMessage(msg.data));
            break;
          // Typed MIDI message
          case "ctrlChange":
            this.atTime(
              msg,
              () => this.ctrlChange(msg.data[0], msg.data[1], msg.data[2])
            );
            break;
          case "pitchWheel":
            this.atTime(
              msg,
              () => this.pitchWheel(msg.data[0], msg.data[1])
            );
            break;
          // Generic data message
          case "param":
            this.atTime(
              msg,
              () => this.setParamValue(msg.data.path, msg.data.value)
            );
            break;
          // Plot handler set on demand
          case "setPlotHandler": {
            if (msg.data) {
              this.fPlotHandler = (output, index, events) => {
                if (events) this.fCachedEvents.push(...events);
              };
            } else {
              this.fPlotHandler = null;
            }
            (_a = this.fDSPCode) == null ? void 0 : _a.setPlotHandler(this.fPlotHandler);
            break;
          }
          // Non-finite guard set on demand
          case "setNonFiniteHandler": {
            this.fNonFiniteHandler = msg.data ? () => this.port.postMessage({ type: "nonfinite" }) : null;
            (_b = this.fDSPCode) == null ? void 0 : _b.setNonFiniteHandler(this.fNonFiniteHandler);
            break;
          }
          case "setupWamEventHandler": {
            this.setupWamEventHandler();
            break;
          }
          case "start": {
            (_c = this.fDSPCode) == null ? void 0 : _c.start();
            break;
          }
          case "stop": {
            this.fEventQueue.length = 0;
            (_d = this.fDSPCode) == null ? void 0 : _d.stop();
            break;
          }
          case "destroy": {
            this.fEventQueue.length = 0;
            this.port.close();
            this.destroy();
            break;
          }
          default:
            break;
        }
      };
      this.port.addEventListener("message", this.handleMessageAux);
      this.port.start();
      this.communicator = new FaustAudioWorkletProcessorCommunicator2(
        this.port
      );
      const { parameterDescriptors } = this.constructor;
      parameterDescriptors.forEach((pd) => {
        this.paramValuesCache[pd.name] = pd.defaultValue || 0;
      });
      const { factory, sampleSize } = options.processorOptions;
      this.dspInstance = FaustWasmInstantiator2.createSyncMonoDSPInstance(factory);
      this.sampleSize = sampleSize;
      this.soundfiles = factory.soundfiles;
      this.initFFT();
      const { moduleId, instanceId } = options.processorOptions;
      if (!moduleId || !instanceId) return;
      this.wamInfo = { moduleId, instanceId };
    }
    get fftProcessorBufferSize() {
      return this.fftSize / 2 + 1;
    }
    async initFFT() {
      this.FFT = await getFFT();
      await this.createFFTProcessor();
      return true;
    }
    static get parameterDescriptors() {
      const params = [];
      const callback = (item) => {
        const param = analyseParameters(item);
        if (param) params.push(param);
      };
      FaustBaseWebAudioDsp2.parseUI(dspMeta.ui, callback);
      return [
        ...params,
        {
          defaultValue: (fftOptions == null ? void 0 : fftOptions.fftSize) || 1024,
          maxValue: 2 ** 32,
          minValue: 2,
          name: "fftSize"
        },
        {
          defaultValue: (fftOptions == null ? void 0 : fftOptions.fftOverlap) || 2,
          maxValue: 32,
          minValue: 1,
          name: "fftOverlap"
        },
        {
          defaultValue: typeof (fftOptions == null ? void 0 : fftOptions.defaultWindowFunction) === "number" ? fftOptions.defaultWindowFunction + 1 : 0,
          maxValue: (windowFunctions == null ? void 0 : windowFunctions.length) || 0,
          minValue: 0,
          name: "windowFunction"
        },
        {
          defaultValue: +!!(fftOptions == null ? void 0 : fftOptions.noIFFT) || 0,
          maxValue: 1,
          minValue: 0,
          name: "noIFFT"
        }
      ];
    }
    setupWamEventHandler() {
      var _a;
      if (!this.wamInfo) return;
      const { moduleId, instanceId } = this.wamInfo;
      const { webAudioModules } = globalThis;
      const ModuleScope = webAudioModules.getModuleScope(
        moduleId
      );
      const paramMgrProcessor = (_a = ModuleScope == null ? void 0 : ModuleScope.paramMgrProcessors) == null ? void 0 : _a[instanceId];
      if (!paramMgrProcessor) return;
      if (paramMgrProcessor.handleEvent) return;
      paramMgrProcessor.handleEvent = (event) => {
        if (event.type === "wam-midi")
          this.atTime(
            event,
            () => this.midiMessage(event.data.bytes)
          );
      };
    }
    processFFT() {
      let samplesForFFT = mod(this.$inputWrite - this.$inputRead, this.fftBufferSize) || this.fftBufferSize;
      while (samplesForFFT >= this.fftSize) {
        let fftProcessorOutputs = [];
        this.fDSPCode.compute(
          (inputs) => {
            for (let i = 0; i < Math.min(
              this.fftInput.length,
              Math.ceil(inputs.length / 3)
            ); i++) {
              const ffted = this.rfft.forward((fftBuffer) => {
                setTypedArray(
                  fftBuffer,
                  this.fftInput[i],
                  0,
                  this.$inputRead
                );
                for (let j = 0; j < fftBuffer.length; j++) {
                  fftBuffer[j] *= this.window[j];
                }
              });
              fftToSignal(
                ffted,
                inputs[i * 3],
                inputs[i * 3 + 1],
                inputs[i * 3 + 2]
              );
            }
            for (let i = this.fftInput.length * 3; i < inputs.length; i++) {
              if (i % 3 === 2)
                inputs[i].forEach((v, j) => inputs[i][j] = j);
              else inputs[i].fill(0);
            }
          },
          (outputs) => {
            fftProcessorOutputs = outputs;
          }
        );
        this.$inputRead += this.fftHopSize;
        this.$inputRead %= this.fftBufferSize;
        samplesForFFT -= this.fftHopSize;
        for (let i = 0; i < this.fftOutput.length; i++) {
          let iffted;
          if (this.noIFFT) {
            iffted = this.noIFFTBuffer;
            signalToNoFFT(
              fftProcessorOutputs[i * 2] || this.fftProcessorZeros,
              fftProcessorOutputs[i * 2 + 1] || this.fftProcessorZeros,
              iffted
            );
          } else {
            iffted = this.rfft.inverse((ifftBuffer) => {
              signalToFFT(
                fftProcessorOutputs[i * 2] || this.fftProcessorZeros,
                fftProcessorOutputs[i * 2 + 1] || this.fftProcessorZeros,
                ifftBuffer
              );
            });
          }
          for (let j = 0; j < iffted.length; j++) {
            iffted[j] *= this.window[j];
          }
          let $;
          for (let j = 0; j < iffted.length - this.fftHopSize; j++) {
            $ = mod(this.$outputWrite + j, this.fftBufferSize);
            this.fftOutput[i][$] += iffted[j];
            if (i === 0)
              this.windowSumSquare[$] += this.noIFFT ? this.window[j] : this.window[j] ** 2;
          }
          for (let j = iffted.length - this.fftHopSize; j < iffted.length; j++) {
            $ = mod(this.$outputWrite + j, this.fftBufferSize);
            this.fftOutput[i][$] = iffted[j];
            if (i === 0)
              this.windowSumSquare[$] = this.noIFFT ? this.window[j] : this.window[j] ** 2;
          }
        }
        this.$outputWrite += this.fftHopSize;
        this.$outputWrite %= this.fftBufferSize;
      }
    }
    process(inputs, outputs, parameters) {
      if (this.destroyed) return false;
      if (!this.FFT) return true;
      const input = inputs[0];
      const output = outputs[0];
      const inputChannels = (input == null ? void 0 : input.length) || 0;
      const outputChannels = (output == null ? void 0 : output.length) || 0;
      const bufferSize = (input == null ? void 0 : input.length) ? Math.max(...input.map((c) => c.length)) || 128 : 128;
      this.noIFFT = !!parameters.noIFFT[0];
      this.resetFFT(
        ~~parameters.fftSize[0],
        ~~parameters.fftOverlap[0],
        ~~parameters.windowFunction[0],
        inputChannels,
        outputChannels,
        bufferSize
      );
      if (!this.fDSPCode) return true;
      this.applyDueEvents(audioClock.currentFrame);
      for (const path in parameters) {
        if (fftParamKeywords.find((k) => `/${path}`.endsWith(k)))
          continue;
        const [paramValue] = parameters[path];
        if (paramValue !== this.paramValuesCache[path]) {
          this.setParamValue(path, paramValue);
        }
      }
      if (this.communicator.getNewAccDataAvailable()) {
        const acc = this.communicator.getAcc();
        if (acc) {
          this.communicator.setNewAccDataAvailable(false);
          const { invert, ...data } = acc;
          this.propagateAcc(data, invert);
        }
      }
      if (this.communicator.getNewGyrDataAvailable()) {
        const gyr = this.communicator.getGyr();
        if (gyr) {
          this.communicator.setNewGyrDataAvailable(false);
          this.propagateGyr(gyr);
        }
      }
      if (input == null ? void 0 : input.length) {
        let $inputWrite = 0;
        for (let i = 0; i < input.length; i++) {
          const inputWindow = this.fftInput[i];
          const channel = input[i].length ? input[i] : new Float32Array(bufferSize);
          $inputWrite = setTypedArray(
            inputWindow,
            channel,
            this.$inputWrite
          );
        }
        this.$inputWrite = $inputWrite;
      } else {
        this.$inputWrite += bufferSize;
        this.$inputWrite %= this.fftBufferSize;
      }
      this.processFFT();
      for (let i = 0; i < output.length; i++) {
        setTypedArray(
          output[i],
          this.fftOutput[i],
          0,
          this.$outputRead
        );
        let div = 0;
        for (let j = 0; j < bufferSize; j++) {
          div = this.windowSumSquare[mod(this.$outputRead + j, this.fftBufferSize)];
          output[i][j] /= div < 1e-8 ? 1 : div;
        }
      }
      this.$outputRead += bufferSize;
      this.$outputRead %= this.fftBufferSize;
      if (this.fPlotHandler) {
        this.port.postMessage({
          type: "plot",
          value: output,
          index: this.fBufferNum++,
          events: this.fCachedEvents
        });
        this.fCachedEvents = [];
      }
      return true;
    }
    /**
     * Read a message's timestamp as a whole frame on the audio clock.
     * Null if it carries none, meaning now.
     *
     * Rounded, and non-finite values rejected: a NaN compares false
     * against every frame and would block the queue behind it.
     */
    messageFrame(msg) {
      const frame = Number.isFinite(msg.frame) ? msg.frame : Number.isFinite(msg.time) ? msg.time * sampleRate : null;
      return frame === null ? null : Math.round(frame);
    }
    /**
     * Apply `apply` now, or at the top of the block containing the frame
     * the sender asked for.
     *
     * Queued ones catch: a throw would otherwise escape `process`, and the
     * spec's response is to stop calling the node permanently.
     */
    atTime(msg, apply2) {
      const frame = this.messageFrame(msg);
      if (frame === null) {
        apply2();
        return;
      }
      const guarded = () => {
        try {
          apply2();
        } catch (error) {
          console.error(
            `Faust: a message timed for frame ${frame} threw and was dropped`,
            error
          );
        }
      };
      let i = this.fEventQueue.length;
      while (i > 0 && this.fEventQueue[i - 1].frame > frame) i--;
      this.fEventQueue.splice(i, 0, { frame, apply: guarded });
    }
    /** Apply everything due by the end of the block starting at `start`. */
    applyDueEvents(start) {
      const end = start + kBlockSize;
      while (this.fEventQueue.length && this.fEventQueue[0].frame < end) {
        this.fEventQueue.shift().apply();
      }
    }
    setParamValue(path, value) {
      var _a;
      (_a = this.fDSPCode) == null ? void 0 : _a.setParamValue(path, value);
      this.paramValuesCache[path] = value;
    }
    midiMessage(data) {
      var _a;
      (_a = this.fDSPCode) == null ? void 0 : _a.midiMessage(data);
    }
    ctrlChange(channel, ctrl, value) {
      var _a;
      (_a = this.fDSPCode) == null ? void 0 : _a.ctrlChange(channel, ctrl, value);
    }
    pitchWheel(channel, wheel) {
      var _a;
      (_a = this.fDSPCode) == null ? void 0 : _a.pitchWheel(channel, wheel);
    }
    propagateAcc(accelerationIncludingGravity, invert = false) {
      this.fDSPCode.propagateAcc(accelerationIncludingGravity, invert);
    }
    propagateGyr(event) {
      this.fDSPCode.propagateGyr(event);
    }
    resetFFT(sizeIn, overlapIn, windowFunctionIn, inputChannels, outputChannels, bufferSize) {
      var _a, _b;
      const fftSize = ~~ceil(Math.max(2, sizeIn || 1024), 2);
      const fftOverlap = ~~Math.min(fftSize, Math.max(1, overlapIn));
      const fftHopSize = ~~Math.max(1, fftSize / fftOverlap);
      const latency = fftSize - Math.min(fftHopSize, bufferSize);
      let windowFunction = null;
      if (windowFunctionIn !== 0) {
        windowFunction = typeof windowFunctions === "object" ? windowFunctions[~~windowFunctionIn - 1] || null : null;
      }
      const fftSizeChanged = fftSize !== this.fftSize;
      const fftOverlapChanged = fftOverlap !== this.fftOverlap;
      if (fftSizeChanged || fftOverlapChanged) {
        this.fftSize = fftSize;
        this.fftOverlap = fftOverlap;
        this.fftHopSize = fftHopSize;
        this.$inputWrite = 0;
        this.$inputRead = 0;
        this.$outputWrite = 0;
        this.$outputRead = -latency;
        this.fftBufferSize = Math.max(
          fftSize * 2 - this.fftHopSize,
          bufferSize * 2
        );
        if (!fftSizeChanged && this.fftHopSizeParam)
          (_a = this.fDSPCode) == null ? void 0 : _a.setParamValue(
            this.fftHopSizeParam,
            this.fftHopSize
          );
      }
      if (fftSizeChanged) {
        (_b = this.rfft) == null ? void 0 : _b.dispose();
        this.rfft = new this.FFT(fftSize);
        this.noIFFTBuffer = new Float32Array(this.fftSize);
        this.createFFTProcessor();
      }
      if (fftSizeChanged || fftOverlapChanged || windowFunction !== this.windowFunction) {
        this.windowFunction = windowFunction;
        this.window = new Float32Array(fftSize);
        this.window.fill(1);
        if (windowFunction) apply(this.window, windowFunction);
        this.windowSumSquare = new Float32Array(this.fftBufferSize);
      }
      if (this.fftInput.length > inputChannels) {
        this.fftInput.splice(inputChannels);
      }
      if (this.fftOutput.length > outputChannels) {
        this.fftOutput.splice(outputChannels);
      }
      if (fftSizeChanged || fftOverlapChanged) {
        for (let i = 0; i < inputChannels; i++) {
          this.fftInput[i] = new Float32Array(this.fftBufferSize);
        }
        for (let i = 0; i < outputChannels; i++) {
          this.fftOutput[i] = new Float32Array(this.fftBufferSize);
        }
      } else {
        if (this.fftInput.length < inputChannels) {
          for (let i = this.fftInput.length; i < inputChannels; i++) {
            this.fftInput[i] = new Float32Array(this.fftBufferSize);
          }
        }
        if (this.fftOutput.length < outputChannels) {
          for (let i = this.fftOutput.length; i < outputChannels; i++) {
            this.fftOutput[i] = new Float32Array(
              this.fftBufferSize
            );
          }
        }
      }
    }
    async createFFTProcessor() {
      var _a, _b;
      (_a = this.fDSPCode) == null ? void 0 : _a.stop();
      (_b = this.fDSPCode) == null ? void 0 : _b.destroy();
      this.fDSPCode = new FaustMonoWebAudioDsp2(
        this.dspInstance,
        sampleRate,
        this.sampleSize,
        this.fftProcessorBufferSize,
        this.soundfiles
      );
      this.fDSPCode.setOutputParamHandler(
        (path, value) => this.port.postMessage({ path, value, type: "out-param" })
      );
      this.fDSPCode.setInputParamHandler(
        (path, value) => this.port.postMessage({ path, value, type: "in-param" })
      );
      this.fDSPCode.setNonFiniteHandler(this.fNonFiniteHandler);
      this.fDSPCode.setPlotHandler(this.fPlotHandler);
      const params = this.fDSPCode.getParams();
      this.fDSPCode.start();
      for (const path in this.paramValuesCache) {
        if (fftParamKeywords.find((k) => `/${path}`.endsWith(k)))
          continue;
        this.fDSPCode.setParamValue(path, this.paramValuesCache[path]);
      }
      const fftSizeParam = params.find((s) => s.endsWith("/fftSize"));
      if (fftSizeParam)
        this.fDSPCode.setParamValue(fftSizeParam, this.fftSize);
      this.fftHopSizeParam = params.find(
        (s) => s.endsWith("/fftHopSize")
      );
      if (this.fftHopSizeParam)
        this.fDSPCode.setParamValue(
          this.fftHopSizeParam,
          this.fftHopSize
        );
      this.fftProcessorZeros = new Float32Array(
        this.fftProcessorBufferSize
      );
    }
    destroy() {
      var _a, _b, _c;
      (_a = this.fDSPCode) == null ? void 0 : _a.stop();
      (_b = this.fDSPCode) == null ? void 0 : _b.destroy();
      (_c = this.rfft) == null ? void 0 : _c.dispose();
      this.destroyed = true;
    }
  }
  const Processor = FaustFFTAudioWorkletProcessor;
  if (register) {
    const name = processorName || dspName || "myfftdsp";
    const scope = globalThis;
    if (!scope.__faustRegisteredProcessors) {
      scope.__faustRegisteredProcessors = /* @__PURE__ */ new Set();
    }
    if (!scope.__faustRegisteredProcessors.has(name)) {
      registerProcessor(name, Processor);
      scope.__faustRegisteredProcessors.add(name);
    }
  }
  return FaustFFTAudioWorkletProcessor;
};
var FaustFFTAudioWorkletProcessor_default = getFaustFFTAudioWorkletProcessor;

// node_modules/tslib/tslib.es6.mjs
function __awaiter(thisArg, _arguments, P, generator) {
  function adopt(value) {
    return value instanceof P ? value : new P(function(resolve) {
      resolve(value);
    });
  }
  return new (P || (P = Promise))(function(resolve, reject) {
    function fulfilled(value) {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    }
    function rejected(value) {
      try {
        step(generator["throw"](value));
      } catch (e) {
        reject(e);
      }
    }
    function step(result) {
      result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected);
    }
    step((generator = generator.apply(thisArg, _arguments || [])).next());
  });
}
function __generator(thisArg, body) {
  var _ = { label: 0, sent: function() {
    if (t[0] & 1) throw t[1];
    return t[1];
  }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
  return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() {
    return this;
  }), g;
  function verb(n) {
    return function(v) {
      return step([n, v]);
    };
  }
  function step(op) {
    if (f) throw new TypeError("Generator is already executing.");
    while (g && (g = 0, op[0] && (_ = 0)), _) try {
      if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
      if (y = 0, t) op = [op[0] & 2, t.value];
      switch (op[0]) {
        case 0:
        case 1:
          t = op;
          break;
        case 4:
          _.label++;
          return { value: op[1], done: false };
        case 5:
          _.label++;
          y = op[1];
          op = [0];
          continue;
        case 7:
          op = _.ops.pop();
          _.trys.pop();
          continue;
        default:
          if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) {
            _ = 0;
            continue;
          }
          if (op[0] === 3 && (!t || op[1] > t[0] && op[1] < t[3])) {
            _.label = op[1];
            break;
          }
          if (op[0] === 6 && _.label < t[1]) {
            _.label = t[1];
            t = op;
            break;
          }
          if (t && _.label < t[2]) {
            _.label = t[2];
            _.ops.push(op);
            break;
          }
          if (t[2]) _.ops.pop();
          _.trys.pop();
          continue;
      }
      op = body.call(thisArg, _);
    } catch (e) {
      op = [6, e];
      y = 0;
    } finally {
      f = t = 0;
    }
    if (op[0] & 5) throw op[1];
    return { value: op[0] ? op[1] : void 0, done: true };
  }
}

// node_modules/@aws-crypto/sha256-js/build/module/constants.js
var BLOCK_SIZE = 64;
var DIGEST_LENGTH = 32;
var KEY = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var INIT = [
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
];
var MAX_HASHABLE_LENGTH = Math.pow(2, 53) - 1;

// node_modules/@aws-crypto/sha256-js/build/module/RawSha256.js
var RawSha256 = (
  /** @class */
  (function() {
    function RawSha2562() {
      this.state = Int32Array.from(INIT);
      this.temp = new Int32Array(64);
      this.buffer = new Uint8Array(64);
      this.bufferLength = 0;
      this.bytesHashed = 0;
      this.finished = false;
    }
    RawSha2562.prototype.update = function(data) {
      if (this.finished) {
        throw new Error("Attempted to update an already finished hash.");
      }
      var position = 0;
      var byteLength = data.byteLength;
      this.bytesHashed += byteLength;
      if (this.bytesHashed * 8 > MAX_HASHABLE_LENGTH) {
        throw new Error("Cannot hash more than 2^53 - 1 bits");
      }
      while (byteLength > 0) {
        this.buffer[this.bufferLength++] = data[position++];
        byteLength--;
        if (this.bufferLength === BLOCK_SIZE) {
          this.hashBuffer();
          this.bufferLength = 0;
        }
      }
    };
    RawSha2562.prototype.digest = function() {
      if (!this.finished) {
        var bitsHashed = this.bytesHashed * 8;
        var bufferView = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength);
        var undecoratedLength = this.bufferLength;
        bufferView.setUint8(this.bufferLength++, 128);
        if (undecoratedLength % BLOCK_SIZE >= BLOCK_SIZE - 8) {
          for (var i = this.bufferLength; i < BLOCK_SIZE; i++) {
            bufferView.setUint8(i, 0);
          }
          this.hashBuffer();
          this.bufferLength = 0;
        }
        for (var i = this.bufferLength; i < BLOCK_SIZE - 8; i++) {
          bufferView.setUint8(i, 0);
        }
        bufferView.setUint32(BLOCK_SIZE - 8, Math.floor(bitsHashed / 4294967296), true);
        bufferView.setUint32(BLOCK_SIZE - 4, bitsHashed);
        this.hashBuffer();
        this.finished = true;
      }
      var out = new Uint8Array(DIGEST_LENGTH);
      for (var i = 0; i < 8; i++) {
        out[i * 4] = this.state[i] >>> 24 & 255;
        out[i * 4 + 1] = this.state[i] >>> 16 & 255;
        out[i * 4 + 2] = this.state[i] >>> 8 & 255;
        out[i * 4 + 3] = this.state[i] >>> 0 & 255;
      }
      return out;
    };
    RawSha2562.prototype.hashBuffer = function() {
      var _a = this, buffer = _a.buffer, state = _a.state;
      var state0 = state[0], state1 = state[1], state2 = state[2], state3 = state[3], state4 = state[4], state5 = state[5], state6 = state[6], state7 = state[7];
      for (var i = 0; i < BLOCK_SIZE; i++) {
        if (i < 16) {
          this.temp[i] = (buffer[i * 4] & 255) << 24 | (buffer[i * 4 + 1] & 255) << 16 | (buffer[i * 4 + 2] & 255) << 8 | buffer[i * 4 + 3] & 255;
        } else {
          var u = this.temp[i - 2];
          var t1_1 = (u >>> 17 | u << 15) ^ (u >>> 19 | u << 13) ^ u >>> 10;
          u = this.temp[i - 15];
          var t2_1 = (u >>> 7 | u << 25) ^ (u >>> 18 | u << 14) ^ u >>> 3;
          this.temp[i] = (t1_1 + this.temp[i - 7] | 0) + (t2_1 + this.temp[i - 16] | 0);
        }
        var t1 = (((state4 >>> 6 | state4 << 26) ^ (state4 >>> 11 | state4 << 21) ^ (state4 >>> 25 | state4 << 7)) + (state4 & state5 ^ ~state4 & state6) | 0) + (state7 + (KEY[i] + this.temp[i] | 0) | 0) | 0;
        var t2 = ((state0 >>> 2 | state0 << 30) ^ (state0 >>> 13 | state0 << 19) ^ (state0 >>> 22 | state0 << 10)) + (state0 & state1 ^ state0 & state2 ^ state1 & state2) | 0;
        state7 = state6;
        state6 = state5;
        state5 = state4;
        state4 = state3 + t1 | 0;
        state3 = state2;
        state2 = state1;
        state1 = state0;
        state0 = t1 + t2 | 0;
      }
      state[0] += state0;
      state[1] += state1;
      state[2] += state2;
      state[3] += state3;
      state[4] += state4;
      state[5] += state5;
      state[6] += state6;
      state[7] += state7;
    };
    return RawSha2562;
  })()
);

// node_modules/@smithy/util-utf8/dist-es/fromUtf8.browser.js
var fromUtf8 = (input) => new TextEncoder().encode(input);

// node_modules/@aws-crypto/util/build/module/convertToBuffer.js
var fromUtf82 = typeof Buffer !== "undefined" && Buffer.from ? function(input) {
  return Buffer.from(input, "utf8");
} : fromUtf8;
function convertToBuffer(data) {
  if (data instanceof Uint8Array)
    return data;
  if (typeof data === "string") {
    return fromUtf82(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength / Uint8Array.BYTES_PER_ELEMENT);
  }
  return new Uint8Array(data);
}

// node_modules/@aws-crypto/util/build/module/isEmptyData.js
function isEmptyData(data) {
  if (typeof data === "string") {
    return data.length === 0;
  }
  return data.byteLength === 0;
}

// node_modules/@aws-crypto/sha256-js/build/module/jsSha256.js
var Sha256 = (
  /** @class */
  (function() {
    function Sha2562(secret) {
      this.secret = secret;
      this.hash = new RawSha256();
      this.reset();
    }
    Sha2562.prototype.update = function(toHash) {
      if (isEmptyData(toHash) || this.error) {
        return;
      }
      try {
        this.hash.update(convertToBuffer(toHash));
      } catch (e) {
        this.error = e;
      }
    };
    Sha2562.prototype.digestSync = function() {
      if (this.error) {
        throw this.error;
      }
      if (this.outer) {
        if (!this.outer.finished) {
          this.outer.update(this.hash.digest());
        }
        return this.outer.digest();
      }
      return this.hash.digest();
    };
    Sha2562.prototype.digest = function() {
      return __awaiter(this, void 0, void 0, function() {
        return __generator(this, function(_a) {
          return [2, this.digestSync()];
        });
      });
    };
    Sha2562.prototype.reset = function() {
      this.hash = new RawSha256();
      if (this.secret) {
        this.outer = new RawSha256();
        var inner = bufferFromSecret(this.secret);
        var outer = new Uint8Array(BLOCK_SIZE);
        outer.set(inner);
        for (var i = 0; i < BLOCK_SIZE; i++) {
          inner[i] ^= 54;
          outer[i] ^= 92;
        }
        this.hash.update(inner);
        this.outer.update(outer);
        for (var i = 0; i < inner.byteLength; i++) {
          inner[i] = 0;
        }
      }
    };
    return Sha2562;
  })()
);
function bufferFromSecret(secret) {
  var input = convertToBuffer(secret);
  if (input.byteLength > BLOCK_SIZE) {
    var bufferHash = new RawSha256();
    bufferHash.update(input);
    input = bufferHash.digest();
  }
  var buffer = new Uint8Array(BLOCK_SIZE);
  buffer.set(input);
  return buffer;
}

// src/FaustCompiler.ts
var ab2str = (buf) => String.fromCharCode.apply(null, Array.from(buf));
var str2ab = (str) => {
  const buf = new ArrayBuffer(str.length);
  const bufView = new Uint8Array(buf);
  for (let i = 0, strLen = str.length; i < strLen; i++) {
    bufView[i] = str.charCodeAt(i);
  }
  return bufView;
};
var sha256 = async (str) => {
  const sha2562 = new Sha256();
  sha2562.update(str);
  const hashArray = Array.from(await sha2562.digest());
  const hashHex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return hashHex;
};
var _FaustCompiler = class _FaustCompiler {
  /**
   * Get a stringified DSP factories table
   */
  static serializeDSPFactories() {
    const table = {};
    this.gFactories.forEach((factory, shaKey) => {
      const { code, json, poly } = factory;
      table[shaKey] = {
        code: btoa(ab2str(code)),
        json: JSON.parse(json),
        poly
      };
    });
    return table;
  }
  /**
   * Get a stringified DSP factories table as string
   */
  static stringifyDSPFactories() {
    return JSON.stringify(this.serializeDSPFactories());
  }
  /**
   * Import a DSP factories table
   */
  static deserializeDSPFactories(table) {
    const awaited = [];
    for (const shaKey in table) {
      const factory = table[shaKey];
      const { code, json, poly } = factory;
      const ab = str2ab(atob(code));
      awaited.push(
        WebAssembly.compile(ab).then(
          (module) => this.gFactories.set(shaKey, {
            shaKey,
            cfactory: 0,
            code: ab,
            module,
            json: JSON.stringify(json),
            poly,
            soundfiles: {}
          })
        )
      );
    }
    return Promise.all(awaited);
  }
  /**
   * Import a stringified DSP factories table
   */
  static importDSPFactories(tableStr) {
    const table = JSON.parse(tableStr);
    return this.deserializeDSPFactories(table);
  }
  constructor(libFaust) {
    this.fLibFaust = libFaust;
    this.fErrorMessage = "";
  }
  intVec2intArray(vec) {
    const size = vec.size();
    const ui8Code = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      ui8Code[i] = vec.get(i);
    }
    return ui8Code;
  }
  async createDSPFactory(name, code, args, poly) {
    if (_FaustCompiler.gFactories.size > 10) {
      _FaustCompiler.gFactories.clear();
    }
    const shaKey = await sha256(JSON.stringify([name, code, args, poly]));
    if (_FaustCompiler.gFactories.has(shaKey)) {
      return _FaustCompiler.gFactories.get(shaKey) || null;
    } else {
      try {
        const faustDspWasm = this.fLibFaust.createDSPFactory(
          name,
          code,
          args,
          !poly
        );
        const ui8Code = this.intVec2intArray(faustDspWasm.data);
        faustDspWasm.data.delete();
        const module = await WebAssembly.compile(ui8Code);
        const factory = {
          shaKey,
          cfactory: faustDspWasm.cfactory,
          code: ui8Code,
          module,
          json: faustDspWasm.json,
          poly,
          soundfiles: {}
        };
        this.deleteDSPFactory(factory);
        _FaustCompiler.gFactories.set(shaKey, factory);
        return factory;
      } catch (e) {
        this.fErrorMessage = this.fLibFaust.getErrorAfterException();
        this.fLibFaust.cleanupAfterException();
        throw this.fErrorMessage ? new Error(this.fErrorMessage) : e;
      }
    }
  }
  version() {
    return this.fLibFaust.version();
  }
  getErrorMessage() {
    return this.fErrorMessage;
  }
  async createMonoDSPFactory(name, code, args) {
    return this.createDSPFactory(name, code, args, false);
  }
  async createPolyDSPFactory(name, code, args) {
    return this.createDSPFactory(name, code, args, true);
  }
  deleteDSPFactory(factory) {
    this.fLibFaust.deleteDSPFactory(factory.cfactory);
    factory.cfactory = 0;
  }
  expandDSP(code, args) {
    try {
      return this.fLibFaust.expandDSP("FaustDSP", code, args);
    } catch (e) {
      this.fErrorMessage = this.fLibFaust.getErrorAfterException();
      this.fLibFaust.cleanupAfterException();
      throw this.fErrorMessage ? new Error(this.fErrorMessage) : e;
    }
  }
  generateAuxFiles(name, code, args) {
    try {
      return this.fLibFaust.generateAuxFiles(name, code, args);
    } catch (e) {
      this.fErrorMessage = this.fLibFaust.getErrorAfterException();
      this.fLibFaust.cleanupAfterException();
      throw this.fErrorMessage ? new Error(this.fErrorMessage) : e;
    }
  }
  deleteAllDSPFactories() {
    this.fLibFaust.deleteAllDSPFactories();
  }
  fs() {
    return this.fLibFaust.fs();
  }
  async getAsyncInternalMixerModule(isDouble = false) {
    const bufferKey = isDouble ? "mixer64Buffer" : "mixer32Buffer";
    const moduleKey = isDouble ? "mixer64Module" : "mixer32Module";
    if (this[moduleKey])
      return {
        mixerBuffer: this[bufferKey],
        mixerModule: this[moduleKey]
      };
    const path = isDouble ? "/usr/rsrc/mixer64.wasm" : "/usr/rsrc/mixer32.wasm";
    const mixerBuffer = this.fs().readFile(path, { encoding: "binary" });
    this[bufferKey] = mixerBuffer;
    const mixerModule = await WebAssembly.compile(
      new Uint8Array(mixerBuffer)
    );
    this[moduleKey] = mixerModule;
    return { mixerBuffer, mixerModule };
  }
  getSyncInternalMixerModule(isDouble = false) {
    const bufferKey = isDouble ? "mixer64Buffer" : "mixer32Buffer";
    const moduleKey = isDouble ? "mixer64Module" : "mixer32Module";
    if (this[moduleKey])
      return {
        mixerBuffer: this[bufferKey],
        mixerModule: this[moduleKey]
      };
    const path = isDouble ? "/usr/rsrc/mixer64.wasm" : "/usr/rsrc/mixer32.wasm";
    const mixerBuffer = this.fs().readFile(path, { encoding: "binary" });
    this[bufferKey] = mixerBuffer;
    const mixerModule = new WebAssembly.Module(new Uint8Array(mixerBuffer));
    this[moduleKey] = mixerModule;
    return { mixerBuffer, mixerModule };
  }
};
_FaustCompiler.gFactories = /* @__PURE__ */ new Map();
var FaustCompiler = _FaustCompiler;
var FaustCompiler_default = FaustCompiler;

// src/FaustDspInstance.ts
var FaustDspInstance = class {
  constructor(exports) {
    this.fExports = exports;
  }
  compute($dsp, count, $input, $output) {
    this.fExports.compute($dsp, count, $input, $output);
  }
  getNumInputs($dsp) {
    return this.fExports.getNumInputs($dsp);
  }
  getNumOutputs($dsp) {
    return this.fExports.getNumOutputs($dsp);
  }
  getParamValue($dsp, index) {
    return this.fExports.getParamValue($dsp, index);
  }
  getSampleRate($dsp) {
    return this.fExports.getSampleRate($dsp);
  }
  init($dsp, sampleRate) {
    this.fExports.init($dsp, sampleRate);
  }
  instanceClear($dsp) {
    this.fExports.instanceClear($dsp);
  }
  instanceConstants($dsp, sampleRate) {
    this.fExports.instanceConstants($dsp, sampleRate);
  }
  instanceInit($dsp, sampleRate) {
    this.fExports.instanceInit($dsp, sampleRate);
  }
  instanceResetUserInterface($dsp) {
    this.fExports.instanceResetUserInterface($dsp);
  }
  prepare($dsp, index, $coefficients, $data) {
    var _a, _b, _c;
    return (_c = (_b = (_a = this.fExports).prepare) == null ? void 0 : _b.call(_a, $dsp, index, $coefficients, $data)) != null ? _c : 0;
  }
  setParamValue($dsp, index, value) {
    this.fExports.setParamValue($dsp, index, value);
  }
};

// src/FaustWasmInstantiator.ts
var FaustWasmInstantiator = class {
  static createWasmImport(memory) {
    return {
      env: {
        memory: memory || new WebAssembly.Memory({ initial: 100 }),
        memoryBase: 0,
        tableBase: 0,
        // Integer version
        _abs: Math.abs,
        // Float version
        _acosf: Math.acos,
        _asinf: Math.asin,
        _atanf: Math.atan,
        _atan2f: Math.atan2,
        _ceilf: Math.ceil,
        _cosf: Math.cos,
        _expf: Math.exp,
        _floorf: Math.floor,
        _fmodf: (x, y) => x % y,
        _logf: Math.log,
        _log10f: Math.log10,
        _max_f: Math.max,
        _min_f: Math.min,
        _remainderf: (x, y) => x - Math.round(x / y) * y,
        _powf: Math.pow,
        _roundf: Math.round,
        _sinf: Math.sin,
        _sqrtf: Math.sqrt,
        _tanf: Math.tan,
        _acoshf: Math.acosh,
        _asinhf: Math.asinh,
        _atanhf: Math.atanh,
        _coshf: Math.cosh,
        _sinhf: Math.sinh,
        _tanhf: Math.tanh,
        _isnanf: Number.isNaN,
        _isinff: (x) => !isFinite(x),
        _copysignf: (x, y) => Math.sign(x) === Math.sign(y) ? x : -x,
        // Double version
        _acos: Math.acos,
        _asin: Math.asin,
        _atan: Math.atan,
        _atan2: Math.atan2,
        _ceil: Math.ceil,
        _cos: Math.cos,
        _exp: Math.exp,
        _floor: Math.floor,
        _fmod: (x, y) => x % y,
        _log: Math.log,
        _log10: Math.log10,
        _max_: Math.max,
        _min_: Math.min,
        _remainder: (x, y) => x - Math.round(x / y) * y,
        _pow: Math.pow,
        _round: Math.round,
        _sin: Math.sin,
        _sqrt: Math.sqrt,
        _tan: Math.tan,
        _acosh: Math.acosh,
        _asinh: Math.asinh,
        _atanh: Math.atanh,
        _cosh: Math.cosh,
        _sinh: Math.sinh,
        _tanh: Math.tanh,
        _isnan: Number.isNaN,
        _isinf: (x) => !isFinite(x),
        _copysign: (x, y) => Math.sign(x) === Math.sign(y) ? x : -x,
        table: new WebAssembly.Table({ initial: 0, element: "anyfunc" })
      }
    };
  }
  static createWasmMemoryPoly(voicesIn, sampleSize, dspMeta, effectMeta, bufferSize) {
    const voices = Math.max(4, voicesIn);
    const ptrSize = sampleSize;
    const pow2limit = (x) => {
      let n = 65536;
      while (n < x) {
        n *= 2;
      }
      return n;
    };
    const effectSize = effectMeta ? effectMeta.size : 0;
    let memorySize = pow2limit(
      effectSize + dspMeta.size * voices + (dspMeta.inputs + dspMeta.outputs * 2) * // + 2 for effect
      (ptrSize + bufferSize * sampleSize)
    ) / 65536;
    memorySize = Math.max(2, memorySize);
    return new WebAssembly.Memory({ initial: memorySize });
  }
  static createWasmMemoryMono(sampleSize, dspMeta, bufferSize) {
    const ptrSize = sampleSize;
    const memorySize = (dspMeta.size + (dspMeta.inputs + dspMeta.outputs) * (ptrSize + bufferSize * sampleSize)) / 65536;
    return new WebAssembly.Memory({ initial: memorySize * 2 });
  }
  static createMonoDSPInstanceAux(instance, json, mem = null) {
    const functions = instance.exports;
    const api = new FaustDspInstance(functions);
    const memory = mem ? mem : instance.exports.memory;
    return { memory, api, json };
  }
  static createMemoryMono(monoFactory) {
    const monoMeta = JSON.parse(monoFactory.json);
    const sampleSize = monoMeta.compile_options.match("-double") ? 8 : 4;
    return this.createWasmMemoryMono(sampleSize, monoMeta, 8192);
  }
  static createMemoryPoly(voices, voiceFactory, effectFactory) {
    const voiceMeta = JSON.parse(voiceFactory.json);
    const effectMeta = effectFactory && effectFactory.json ? JSON.parse(effectFactory.json) : null;
    const sampleSize = voiceMeta.compile_options.match("-double") ? 8 : 4;
    return this.createWasmMemoryPoly(
      voices,
      sampleSize,
      voiceMeta,
      effectMeta,
      8192
    );
  }
  static createMixerAux(mixerModule, memory) {
    const mixerImport = {
      imports: { print: console.log },
      memory: { memory }
    };
    const mixerInstance = new WebAssembly.Instance(
      mixerModule,
      mixerImport
    );
    const mixerFunctions = mixerInstance.exports;
    return mixerFunctions;
  }
  // Public API
  static async loadDSPFactory(wasmPath, jsonPath) {
    const wasmFile = await fetch(wasmPath);
    if (!wasmFile.ok) {
      throw new Error(
        `=> exception raised while running loadDSPFactory, file not found: ${wasmPath}`
      );
    }
    const wasmBuffer = await wasmFile.arrayBuffer();
    const module = await WebAssembly.compile(wasmBuffer);
    const jsonFile = await fetch(jsonPath);
    const json = await jsonFile.text();
    const meta = JSON.parse(json);
    const cOptions = meta.compile_options;
    const poly = cOptions.indexOf("wasm-e") !== -1;
    return {
      cfactory: 0,
      code: new Uint8Array(wasmBuffer),
      module,
      json,
      poly
    };
  }
  static async loadDSPMixer(mixerPath, fs) {
    let mixerBuffer = null;
    if (fs) {
      mixerBuffer = new Uint8Array(
        fs.readFile(mixerPath, { encoding: "binary" })
      );
    } else {
      const mixerFile = await fetch(mixerPath);
      mixerBuffer = await mixerFile.arrayBuffer();
    }
    return WebAssembly.compile(mixerBuffer);
  }
  static async createAsyncMonoDSPInstance(factory) {
    const pattern = /"type":\s*"soundfile"/;
    const isDetected = pattern.test(factory.json);
    if (isDetected) {
      const memory = this.createMemoryMono(factory);
      const instance = await WebAssembly.instantiate(
        factory.module,
        this.createWasmImport(memory)
      );
      return this.createMonoDSPInstanceAux(
        instance,
        factory.json,
        memory
      );
    } else {
      const instance = await WebAssembly.instantiate(
        factory.module,
        this.createWasmImport()
      );
      return this.createMonoDSPInstanceAux(instance, factory.json);
    }
  }
  static createSyncMonoDSPInstance(factory) {
    const pattern = /"type":\s*"soundfile"/;
    const isDetected = pattern.test(factory.json);
    if (isDetected) {
      const memory = this.createMemoryMono(factory);
      const instance = new WebAssembly.Instance(
        factory.module,
        this.createWasmImport(memory)
      );
      return this.createMonoDSPInstanceAux(
        instance,
        factory.json,
        memory
      );
    } else {
      const instance = new WebAssembly.Instance(
        factory.module,
        this.createWasmImport()
      );
      return this.createMonoDSPInstanceAux(instance, factory.json);
    }
  }
  static async createAsyncPolyDSPInstance(voiceFactory, mixerModule, voices, effectFactory) {
    const memory = this.createMemoryPoly(
      voices,
      voiceFactory,
      effectFactory
    );
    const voiceInstance = await WebAssembly.instantiate(
      voiceFactory.module,
      this.createWasmImport(memory)
    );
    const voiceFunctions = voiceInstance.exports;
    const voiceAPI = new FaustDspInstance(voiceFunctions);
    const mixerAPI = this.createMixerAux(mixerModule, memory);
    if (effectFactory) {
      const effectInstance = await WebAssembly.instantiate(
        effectFactory.module,
        this.createWasmImport(memory)
      );
      const effectFunctions = effectInstance.exports;
      const effectAPI = new FaustDspInstance(effectFunctions);
      return {
        memory,
        voices,
        voiceAPI,
        effectAPI,
        mixerAPI,
        voiceJSON: voiceFactory.json,
        effectJSON: effectFactory.json
      };
    } else {
      return {
        memory,
        voices,
        voiceAPI,
        mixerAPI,
        voiceJSON: voiceFactory.json
      };
    }
  }
  static createSyncPolyDSPInstance(voiceFactory, mixerModule, voices, effectFactory) {
    const memory = this.createMemoryPoly(
      voices,
      voiceFactory,
      effectFactory
    );
    const voiceInstance = new WebAssembly.Instance(
      voiceFactory.module,
      this.createWasmImport(memory)
    );
    const voiceFunctions = voiceInstance.exports;
    const voiceAPI = new FaustDspInstance(voiceFunctions);
    const mixerAPI = this.createMixerAux(mixerModule, memory);
    if (effectFactory) {
      const effectInstance = new WebAssembly.Instance(
        effectFactory.module,
        this.createWasmImport(memory)
      );
      const effectFunctions = effectInstance.exports;
      const effectAPI = new FaustDspInstance(effectFunctions);
      return {
        memory,
        voices,
        voiceAPI,
        effectAPI,
        mixerAPI,
        voiceJSON: voiceFactory.json,
        effectJSON: effectFactory.json
      };
    } else {
      return {
        memory,
        voices,
        voiceAPI,
        mixerAPI,
        voiceJSON: voiceFactory.json
      };
    }
  }
};
var FaustWasmInstantiator_default = FaustWasmInstantiator;

// src/ConvolveResponses.ts
function resample(x, from, to) {
  if (from === to || x.length === 0) return x;
  const ratio = to / from;
  const fc = Math.min(1, ratio) * 0.97;
  const half = 32 / fc;
  const beta = 8.6;
  const bessel = (v) => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 64; k++) {
      term *= v / (2 * k) * (v / (2 * k));
      sum += term;
      if (term < 1e-17 * sum) break;
    }
    return sum;
  };
  const i0beta = bessel(beta);
  const y = new Float32Array(Math.ceil(x.length * ratio));
  for (let n = 0; n < y.length; n++) {
    const t = n / ratio;
    const k0 = Math.max(0, Math.ceil(t - half));
    const k1 = Math.min(x.length - 1, Math.floor(t + half));
    let sum = 0;
    for (let k = k0; k <= k1; k++) {
      const arg = Math.PI * fc * (t - k);
      const r = (t - k) / half;
      if (Math.abs(r) >= 1) continue;
      sum += x[k] * (arg === 0 ? 1 : Math.sin(arg) / arg) * bessel(beta * Math.sqrt(1 - r * r)) / i0beta;
    }
    y[n] = sum * fc;
  }
  return y;
}
function convolveCoefficients(sound, channels, length, rate) {
  const coefficients = new Float64Array(channels * length);
  if (!sound || sound.audioBuffer.length === 0) return coefficients;
  const scale = sound.sampleRate / rate;
  const fade = Math.max(1, Math.min(length, Math.floor(rate / 1e3)));
  const resampled = sound.audioBuffer.map(
    (channel) => resample(channel, sound.sampleRate, rate)
  );
  for (let c = 0; c < channels; c++) {
    const h = resampled[c % resampled.length];
    const count = Math.min(h.length, length);
    for (let k = 0; k < count; k++) {
      const late = k - (length - fade);
      const gain = h.length > length && late >= 0 ? 0.5 * (1 + Math.cos(Math.PI * (late + 1) / fade)) : 1;
      coefficients[c * length + k] = h[k] * scale * gain;
    }
  }
  return coefficients;
}

// src/FaustSensors.ts
var FaustSensors = class _FaustSensors {
  /**
   * Function to convert a number to an axis type
   *
   * @param value number
   * @returns axis type
   */
  static convertToAxis(value) {
    switch (value) {
      case 0:
        return 0 /* x */;
      case 1:
        return 1 /* y */;
      case 2:
        return 2 /* z */;
      default:
        console.error("Error: Axis not found value: " + value);
        return 0 /* x */;
    }
  }
  /**
   * Function to convert a number to a curve type
   *
   * @param value number
   * @returns curve type
   */
  static convertToCurve(value) {
    switch (value) {
      case 0:
        return 0 /* Up */;
      case 1:
        return 1 /* Down */;
      case 2:
        return 2 /* UpDown */;
      case 3:
        return 3 /* DownUp */;
      default:
        console.error("Error: Curve not found value: " + value);
        return 0 /* Up */;
    }
  }
  static get Range() {
    if (!this._Range) {
      this._Range = class {
        constructor(x, y) {
          this.fLo = Math.min(x, y);
          this.fHi = Math.max(x, y);
        }
        clip(x) {
          if (x < this.fLo) return this.fLo;
          if (x > this.fHi) return this.fHi;
          return x;
        }
      };
    }
    return this._Range;
  }
  /**
   * Interpolator class
   */
  static get Interpolator() {
    if (!this._Interpolator) {
      this._Interpolator = class {
        constructor(lo, hi, v1, v2) {
          this.fRange = new _FaustSensors.Range(lo, hi);
          if (hi !== lo) {
            this.fCoef = (v2 - v1) / (hi - lo);
            this.fOffset = v1 - lo * this.fCoef;
          } else {
            this.fCoef = 0;
            this.fOffset = (v1 + v2) / 2;
          }
        }
        returnMappedValue(v) {
          const x = this.fRange.clip(v);
          return this.fOffset + x * this.fCoef;
        }
        getLowHigh(amin, amax) {
          return { amin: this.fRange.fLo, amax: this.fRange.fHi };
        }
      };
    }
    return this._Interpolator;
  }
  /**
   * Interpolator3pt class, combine two interpolators
   */
  static get Interpolator3pt() {
    if (!this._Interpolator3pt) {
      this._Interpolator3pt = class {
        constructor(lo, mid, hi, v1, vMid, v2) {
          this.fSegment1 = new _FaustSensors.Interpolator(
            lo,
            mid,
            v1,
            vMid
          );
          this.fSegment2 = new _FaustSensors.Interpolator(
            mid,
            hi,
            vMid,
            v2
          );
          this.fMid = mid;
        }
        returnMappedValue(x) {
          return x < this.fMid ? this.fSegment1.returnMappedValue(x) : this.fSegment2.returnMappedValue(x);
        }
        getMappingValues(amin, amid, amax) {
          const lowHighSegment1 = this.fSegment1.getLowHigh(
            amin,
            amid
          );
          const lowHighSegment2 = this.fSegment2.getLowHigh(
            amid,
            amax
          );
          return {
            amin: lowHighSegment1.amin,
            amid: lowHighSegment2.amin,
            amax: lowHighSegment2.amax
          };
        }
      };
    }
    return this._Interpolator3pt;
  }
  /**
   * UpConverter class, convert accelerometer value to Faust value
   */
  static get UpConverter() {
    if (!this._UpConverter) {
      this._UpConverter = class {
        constructor(amin, amid, amax, fmin, fmid, fmax) {
          this.fActive = true;
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            fmin,
            fmid,
            fmax
          );
          this.fF2A = new _FaustSensors.Interpolator3pt(
            fmin,
            fmid,
            fmax,
            amin,
            amid,
            amax
          );
        }
        uiToFaust(x) {
          return this.fA2F.returnMappedValue(x);
        }
        faustToUi(x) {
          return this.fF2A.returnMappedValue(x);
        }
        setMappingValues(amin, amid, amax, min, init, max) {
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            min,
            init,
            max
          );
          this.fF2A = new _FaustSensors.Interpolator3pt(
            min,
            init,
            max,
            amin,
            amid,
            amax
          );
        }
        getMappingValues(amin, amid, amax) {
          return this.fA2F.getMappingValues(amin, amid, amax);
        }
        setActive(onOff) {
          this.fActive = onOff;
        }
        getActive() {
          return this.fActive;
        }
      };
    }
    return this._UpConverter;
  }
  /**
   * DownConverter class, convert accelerometer value to Faust value
   */
  static get DownConverter() {
    if (!this._DownConverter) {
      this._DownConverter = class {
        constructor(amin, amid, amax, fmin, fmid, fmax) {
          this.fActive = true;
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            fmax,
            fmid,
            fmin
          );
          this.fF2A = new _FaustSensors.Interpolator3pt(
            fmin,
            fmid,
            fmax,
            amax,
            amid,
            amin
          );
        }
        uiToFaust(x) {
          return this.fA2F.returnMappedValue(x);
        }
        faustToUi(x) {
          return this.fF2A.returnMappedValue(x);
        }
        setMappingValues(amin, amid, amax, min, init, max) {
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            max,
            init,
            min
          );
          this.fF2A = new _FaustSensors.Interpolator3pt(
            min,
            init,
            max,
            amax,
            amid,
            amin
          );
        }
        getMappingValues(amin, amid, amax) {
          return this.fA2F.getMappingValues(amin, amid, amax);
        }
        setActive(onOff) {
          this.fActive = onOff;
        }
        getActive() {
          return this.fActive;
        }
      };
    }
    return this._DownConverter;
  }
  /**
   * UpDownConverter class, convert accelerometer value to Faust value
   */
  static get UpDownConverter() {
    if (!this._UpDownConverter) {
      this._UpDownConverter = class {
        constructor(amin, amid, amax, fmin, fmid, fmax) {
          this.fActive = true;
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            fmin,
            fmax,
            fmin
          );
          this.fF2A = new _FaustSensors.Interpolator(
            fmin,
            fmax,
            amin,
            amax
          );
        }
        uiToFaust(x) {
          return this.fA2F.returnMappedValue(x);
        }
        faustToUi(x) {
          return this.fF2A.returnMappedValue(x);
        }
        setMappingValues(amin, amid, amax, min, init, max) {
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            min,
            max,
            min
          );
          this.fF2A = new _FaustSensors.Interpolator(
            min,
            max,
            amin,
            amax
          );
        }
        getMappingValues(amin, amid, amax) {
          return this.fA2F.getMappingValues(amin, amid, amax);
        }
        setActive(onOff) {
          this.fActive = onOff;
        }
        getActive() {
          return this.fActive;
        }
      };
    }
    return this._UpDownConverter;
  }
  static get DownUpConverter() {
    if (!this._DownUpConverter) {
      this._DownUpConverter = class {
        constructor(amin, amid, amax, fmin, fmid, fmax) {
          this.fActive = true;
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            fmax,
            fmin,
            fmax
          );
          this.fF2A = new _FaustSensors.Interpolator(
            fmin,
            fmax,
            amin,
            amax
          );
        }
        uiToFaust(x) {
          return this.fA2F.returnMappedValue(x);
        }
        faustToUi(x) {
          return this.fF2A.returnMappedValue(x);
        }
        setMappingValues(amin, amid, amax, min, init, max) {
          this.fA2F = new _FaustSensors.Interpolator3pt(
            amin,
            amid,
            amax,
            max,
            min,
            max
          );
          this.fF2A = new _FaustSensors.Interpolator(
            min,
            max,
            amin,
            amax
          );
        }
        getMappingValues(amin, amid, amax) {
          return this.fA2F.getMappingValues(amin, amid, amax);
        }
        setActive(onOff) {
          this.fActive = onOff;
        }
        getActive() {
          return this.fActive;
        }
      };
    }
    return this._DownUpConverter;
  }
  /**
   * Public function to build the accelerometer handler
   *
   * @returns `UpdatableValueConverter` built for the given curve
   */
  static buildHandler(curve, amin, amid, amax, min, init, max) {
    switch (curve) {
      case 0 /* Up */:
        return new _FaustSensors.UpConverter(
          amin,
          amid,
          amax,
          min,
          init,
          max
        );
      case 1 /* Down */:
        return new _FaustSensors.DownConverter(
          amin,
          amid,
          amax,
          min,
          init,
          max
        );
      case 2 /* UpDown */:
        return new _FaustSensors.UpDownConverter(
          amin,
          amid,
          amax,
          min,
          init,
          max
        );
      case 3 /* DownUp */:
        return new _FaustSensors.DownUpConverter(
          amin,
          amid,
          amax,
          min,
          init,
          max
        );
      default:
        return new _FaustSensors.UpConverter(
          amin,
          amid,
          amax,
          min,
          init,
          max
        );
    }
  }
};

// src/FaustWebAudioDsp.ts
function debugLog(...args) {
  if (FaustBaseWebAudioDsp.gDebug) console.log(...args);
}
var WasmAllocator = class {
  constructor(memory, offset) {
    this.memory = memory;
    this.allocatedBytes = offset;
  }
  /**
   * Allocates a block of memory of the specified size, returning the pointer to the
   * beginning of the block. The block is allocated at the current offset, aligned on
   * 8 bytes, and the offset is incremented by the size of the block.
   *
   * @param sizeInBytes The size of the block to allocate in bytes.
   * @returns The offset (pointer) to the beginning of the allocated block.
   */
  alloc(sizeInBytes) {
    const currentOffset = this.allocatedBytes + 7 & ~7;
    const newOffset = currentOffset + sizeInBytes;
    const totalMemoryBytes = this.memory.buffer.byteLength;
    if (newOffset > totalMemoryBytes) {
      const neededPages = Math.ceil(
        (newOffset - totalMemoryBytes) / 65536
      );
      debugLog(`GROW: ${neededPages} pages`);
      this.memory.grow(neededPages);
    }
    this.allocatedBytes = newOffset;
    return currentOffset;
  }
  /**
   * Returns the underlying buffer object.
   *
   * @returns The buffer object.
   */
  getBuffer() {
    return this.memory.buffer;
  }
  /**
   * Returns the Int32 view of the underlying buffer object.
   *
   * @returns The view of the memory buffer as Int32Array.
   */
  getInt32Array() {
    return new Int32Array(this.memory.buffer);
  }
  /**
   * Returns the Int64 view of the underlying buffer object.
   *
   * @returns The view of the memory buffer as BigInt64Array.
   */
  getInt64Array() {
    return new BigInt64Array(this.memory.buffer);
  }
  /**
   * Returns the Float32 view of the underlying buffer object.
   *
   * @returns The view of the memory buffer as Float32Array.
   */
  getFloat32Array() {
    return new Float32Array(this.memory.buffer);
  }
  /**
   * Returns the Float64 view of the underlying buffer object..
   *
   * @returns The view of the memory buffer as Float64Array.
   */
  getFloat64Array() {
    return new Float64Array(this.memory.buffer);
  }
};
var Soundfile = class _Soundfile {
  /** Maximum number of soundfile parts. */
  static get MAX_SOUNDFILE_PARTS() {
    return 256;
  }
  /**
   * @deprecated channels are no more duplicated up to MAX_CHAN: the generated code
   * reads channel 'chan % fChannels'.
   */
  static get MAX_CHAN() {
    return 64;
  }
  /** Maximum buffer size in frames. */
  static get BUFFER_SIZE() {
    return 1024;
  }
  /** Default sample rate. */
  static get SAMPLE_RATE() {
    return 44100;
  }
  /**
   * @param _maxChan - deprecated and ignored: only the curChan real channels are allocated
   */
  constructor(allocator, sampleSize, curChan, length, _maxChan, totalParts) {
    this.fSampleSize = sampleSize;
    this.fIntSize = this.fSampleSize;
    this.fPtrSize = 4;
    this.fAllocator = allocator;
    debugLog(
      `Soundfile constructor: curChan: ${curChan}, length: ${length}, totalParts: ${totalParts}`
    );
    this.fPtr = allocator.alloc(4 * this.fPtrSize + 3 * 4);
    this.fLength = allocator.alloc(
      _Soundfile.MAX_SOUNDFILE_PARTS * this.fIntSize
    );
    this.fSR = allocator.alloc(
      _Soundfile.MAX_SOUNDFILE_PARTS * this.fIntSize
    );
    this.fOffset = allocator.alloc(
      _Soundfile.MAX_SOUNDFILE_PARTS * this.fIntSize
    );
    this.fBuffers = this.allocBuffers(curChan, length);
    const HEAP32 = this.fAllocator.getInt32Array();
    HEAP32[this.fPtr >> 2] = this.fBuffers;
    HEAP32[this.fPtr + this.fPtrSize >> 2] = this.fLength;
    HEAP32[this.fPtr + 2 * this.fPtrSize >> 2] = this.fSR;
    HEAP32[this.fPtr + 3 * this.fPtrSize >> 2] = this.fOffset;
    HEAP32[this.fPtr + 4 * this.fPtrSize >> 2] = curChan;
    HEAP32[this.fPtr + 4 * this.fPtrSize + 4 >> 2] = totalParts;
    HEAP32[this.fPtr + 4 * this.fPtrSize + 8 >> 2] = this.fSampleSize === 8 ? 1 : 0;
    for (let chan = 0; chan < curChan; chan++) {
      const buffer = HEAP32[(this.fBuffers >> 2) + chan];
      debugLog(`allocBuffers AFTER: ${chan} - ${buffer}`);
    }
  }
  allocBuffers(curChan, length) {
    const buffers = this.fAllocator.alloc(curChan * this.fPtrSize);
    debugLog(`allocBuffers buffers: ${buffers}`);
    for (let chan = 0; chan < curChan; chan++) {
      const buffer = this.fAllocator.alloc(
        length * this.fSampleSize
      );
      const HEAP32 = this.fAllocator.getInt32Array();
      HEAP32[(buffers >> 2) + chan] = buffer;
    }
    return buffers;
  }
  copyToOut(part, maxChannels, offset, audioData) {
    if (this.fIntSize === 4) {
      const HEAP32 = this.fAllocator.getInt32Array();
      HEAP32[(this.fLength >> Math.log2(this.fIntSize)) + part] = audioData.audioBuffer[0].length;
      HEAP32[(this.fSR >> Math.log2(this.fIntSize)) + part] = audioData.sampleRate;
      HEAP32[(this.fOffset >> Math.log2(this.fIntSize)) + part] = offset;
    } else {
      const HEAP64 = this.fAllocator.getInt64Array();
      HEAP64[(this.fLength >> Math.log2(this.fIntSize)) + part] = BigInt(
        audioData.audioBuffer[0].length
      );
      HEAP64[(this.fSR >> Math.log2(this.fIntSize)) + part] = BigInt(
        audioData.sampleRate
      );
      HEAP64[(this.fOffset >> Math.log2(this.fIntSize)) + part] = BigInt(offset);
    }
    debugLog(
      `copyToOut: part: ${part}, maxChannels: ${maxChannels}, offset: ${offset}, buffer: ${audioData}`
    );
    if (this.fSampleSize === 8) {
      this.copyToOutReal64(maxChannels, offset, audioData);
    } else {
      this.copyToOutReal32(maxChannels, offset, audioData);
    }
  }
  copyToOutReal32(maxChannels, offset, audioData) {
    const HEAP32 = this.fAllocator.getInt32Array();
    const HEAPF = this.fAllocator.getFloat32Array();
    for (let chan = 0; chan < audioData.audioBuffer.length; chan++) {
      const input = audioData.audioBuffer[chan];
      const output = HEAP32[(this.fBuffers >> 2) + chan];
      const begin = output + offset * this.fSampleSize >> Math.log2(this.fSampleSize);
      const end = output + (offset + input.length) * this.fSampleSize >> Math.log2(this.fSampleSize);
      debugLog(
        `copyToOutReal32 begin: ${begin}, end: ${end}, delta: ${end - begin}`
      );
      const outputReal = HEAPF.subarray(
        output + offset * this.fSampleSize >> Math.log2(this.fSampleSize),
        output + (offset + input.length) * this.fSampleSize >> Math.log2(this.fSampleSize)
      );
      for (let sample = 0; sample < input.length; sample++) {
        outputReal[sample] = input[sample];
      }
    }
  }
  copyToOutReal64(maxChannels, offset, audioData) {
    const HEAP32 = this.fAllocator.getInt32Array();
    const HEAPF = this.fAllocator.getFloat64Array();
    for (let chan = 0; chan < audioData.audioBuffer.length; chan++) {
      const input = audioData.audioBuffer[chan];
      const output = HEAP32[(this.fBuffers >> 2) + chan];
      const begin = output + offset * this.fSampleSize >> Math.log2(this.fSampleSize);
      const end = output + (offset + input.length) * this.fSampleSize >> Math.log2(this.fSampleSize);
      debugLog(
        `copyToOutReal64 begin: ${begin}, end: ${end}, delta: ${end - begin}`
      );
      const outputReal = HEAPF.subarray(
        output + offset * this.fSampleSize >> Math.log2(this.fSampleSize),
        output + (offset + input.length) * this.fSampleSize >> Math.log2(this.fSampleSize)
      );
      for (let sample = 0; sample < input.length; sample++) {
        outputReal[sample] = input[sample];
      }
    }
  }
  emptyFile(part, offset) {
    if (this.fIntSize === 4) {
      const HEAP32 = this.fAllocator.getInt32Array();
      HEAP32[(this.fLength >> Math.log2(this.fIntSize)) + part] = _Soundfile.BUFFER_SIZE;
      HEAP32[(this.fSR >> Math.log2(this.fIntSize)) + part] = _Soundfile.SAMPLE_RATE;
      HEAP32[(this.fOffset >> Math.log2(this.fIntSize)) + part] = offset;
    } else {
      const HEAP64 = this.fAllocator.getInt64Array();
      HEAP64[(this.fLength >> Math.log2(this.fIntSize)) + part] = BigInt(
        _Soundfile.BUFFER_SIZE
      );
      HEAP64[(this.fSR >> Math.log2(this.fIntSize)) + part] = BigInt(
        _Soundfile.SAMPLE_RATE
      );
      HEAP64[(this.fOffset >> Math.log2(this.fIntSize)) + part] = BigInt(offset);
    }
    return offset + _Soundfile.BUFFER_SIZE;
  }
  displayMemory(where = "", mem = false) {
    console.log("Soundfile memory: " + where);
    console.log(`fPtr: ${this.fPtr}`);
    console.log(`fBuffers: ${this.fBuffers}`);
    console.log(`fLength: ${this.fLength}`);
    console.log(`fSR: ${this.fSR}`);
    console.log(`fOffset: ${this.fOffset}`);
    const HEAP32 = this.fAllocator.getInt32Array();
    if (mem) console.log(`HEAP32: ${HEAP32}`);
    console.log(`HEAP32[this.fPtr >> 2]: ${HEAP32[this.fPtr >> 2]}`);
    console.log(
      `HEAP32[(this.fPtr + ptrSize) >> 2]: ${HEAP32[this.fPtr + this.fPtrSize >> 2]}`
    );
    console.log(
      `HEAP32[(this.fPtr + 2 * ptrSize) >> 2]: ${HEAP32[this.fPtr + 2 * this.fPtrSize >> 2]}`
    );
    console.log(
      `HEAP32[(this.fPtr + 3 * ptrSize) >> 2]: ${HEAP32[this.fPtr + 3 * this.fPtrSize >> 2]}`
    );
  }
  // Return the pointer to the soundfile structure in wasm memory
  getPtr() {
    return this.fPtr;
  }
  getHEAP32() {
    return this.fAllocator.getInt32Array();
  }
  getHEAPFloat32() {
    return this.fAllocator.getFloat32Array();
  }
  getHEAPFloat64() {
    return this.fAllocator.getFloat64Array();
  }
};
var _FaustBaseWebAudioDsp = class _FaustBaseWebAudioDsp {
  constructor(sampleSize, bufferSize, soundfiles) {
    this.fOutputHandler = null;
    this.fInputHandler = null;
    this.fComputeHandler = null;
    // Told once when the DSP first produces a non-finite output sample
    this.fNonFiniteHandler = null;
    this.fNonFiniteReported = false;
    // To handle MIDI events plot
    this.fPlotHandler = null;
    this.fCachedEvents = [];
    this.fBufferNum = 0;
    this.fInChannels = [];
    this.fOutChannels = [];
    this.fOutputsTimer = 5;
    // UI items path
    this.fInputsItems = [];
    this.fOutputsItems = [];
    this.fDescriptor = [];
    // Soundfile handling
    this.fSoundfiles = [];
    this.fSoundfileBuffers = {};
    // Responses of the convolutions
    this.fConvolves = [];
    /**
     * Block-start address of every wasm audio channel, plus the heap view
     * holding the pointer tables.
     *
     * Rendering a slice means giving wasm a channel pointer to the slice's
     * first frame, so `setBufferOffset` rewrites the tables and needs these
     * unmoved addresses to offset from. Only the tables move; the
     * `fInChannels` / `fOutChannels` views from `initMemory` still span the
     * whole block and stay valid.
     */
    this.fInBase = [];
    this.fOutBase = [];
    // MIDI handling
    this.fPitchwheelLabel = [];
    this.fCtrlLabel = new Array(128).fill(null).map(() => []);
    // array of MIDI key handlers; array index is the MIDI note number
    this.fMidiKeyLabel = new Array(128).fill(null).map(() => []);
    this.fMidiKeyOnLabel = new Array(128).fill(null).map(() => []);
    this.fMidiKeyOffLabel = new Array(128).fill(null).map(() => []);
    // Received MIDI channel in 1..16, 0 for all channels (see setMidiChannel)
    this.fMidiChannel = 0;
    this.fPathTable = {};
    /** Paths already complained about, so the warning is not repeated. */
    this.fUnknownPaths = /* @__PURE__ */ new Set();
    this.fUICallback = (item) => {
      var _a, _b, _c;
      if (item.type === "hbargraph" || item.type === "vbargraph") {
        const registerPath = (alias) => {
          if (this.fPathTable[alias] === void 0) {
            this.fPathTable[alias] = item.index;
          }
        };
        this.fOutputsItems.push(item.address);
        registerPath(item.address);
        registerPath(item.shortname);
        registerPath(item.label);
      } else if (item.type === "vslider" || item.type === "hslider" || item.type === "button" || item.type === "checkbox" || item.type === "nentry") {
        const registerPath = (alias) => {
          if (this.fPathTable[alias] === void 0) {
            this.fPathTable[alias] = item.index;
          }
        };
        this.fInputsItems.push(item.address);
        registerPath(item.address);
        registerPath(item.shortname);
        registerPath(item.label);
        this.fDescriptor.push(item);
        if (!item.meta) return;
        const min = (_a = item.min) != null ? _a : 0;
        const max = (_b = item.max) != null ? _b : 1;
        item.meta.forEach((meta) => {
          const { midi, acc, gyr } = meta;
          if (midi) {
            const strMidi = midi.trim();
            if (strMidi === "pitchwheel") {
              const matched = strMidi.match(/^pitchwheel\s(\d+)/);
              if (matched) {
                this.fPitchwheelLabel.push({
                  path: item.address,
                  chan: parseInt(matched[1]),
                  min,
                  max
                });
              } else {
                this.fPitchwheelLabel.push({
                  path: item.address,
                  chan: 0,
                  min,
                  max
                });
              }
            } else {
              const matched2 = strMidi.match(/^ctrl\s(\d+)\s(\d+)/);
              const matched1 = strMidi.match(/^ctrl\s(\d+)/);
              const matchedKey = strMidi.match(
                /^key\s+(\d+)(?:\s+(\d+))?$/
              );
              const matchedKeyOn = strMidi.match(
                /^keyon\s+(\d+)(?:\s+(\d+))?$/
              );
              const matchedKeyOff = strMidi.match(
                /^keyoff\s+(\d+)(?:\s+(\d+))?$/
              );
              if (matched2) {
                this.fCtrlLabel[parseInt(matched2[1])].push({
                  path: item.address,
                  chan: parseInt(matched2[2]),
                  min,
                  max
                });
              } else if (matched1) {
                this.fCtrlLabel[parseInt(matched1[1])].push({
                  path: item.address,
                  chan: 0,
                  min,
                  max
                });
              } else if (matchedKey) {
                const note = parseInt(matchedKey[1]);
                const channel = matchedKey[2] ? parseInt(matchedKey[2]) : 0;
                this.fMidiKeyLabel[note].push({
                  path: item.address,
                  chan: channel,
                  min,
                  max
                });
              } else if (matchedKeyOn) {
                const note = parseInt(matchedKeyOn[1]);
                const channel = matchedKeyOn[2] ? parseInt(matchedKeyOn[2]) : 0;
                this.fMidiKeyOnLabel[note].push({
                  path: item.address,
                  chan: channel,
                  min,
                  max
                });
              } else if (matchedKeyOff) {
                const note = parseInt(matchedKeyOff[1]);
                const channel = matchedKeyOff[2] ? parseInt(matchedKeyOff[2]) : 0;
                this.fMidiKeyOffLabel[note].push({
                  path: item.address,
                  chan: channel,
                  min,
                  max
                });
              }
            }
          }
          if (acc) {
            const numAcc = acc.trim().split(" ").map(Number);
            this.setupAccHandler(
              item.address,
              FaustSensors.convertToAxis(numAcc[0]),
              FaustSensors.convertToCurve(numAcc[1]),
              numAcc[2],
              numAcc[3],
              numAcc[4],
              item.min,
              item.init,
              item.max
            );
          }
          if (gyr) {
            const numAcc = gyr.trim().split(" ").map(Number);
            this.setupGyrHandler(
              item.address,
              FaustSensors.convertToAxis(numAcc[0]),
              FaustSensors.convertToCurve(numAcc[1]),
              numAcc[2],
              numAcc[3],
              numAcc[4],
              item.min,
              item.init,
              item.max
            );
          }
        });
      } else if (item.type === "soundfile") {
        this.fSoundfiles.push({
          name: item.label,
          url: item.url,
          index: item.index,
          basePtr: -1
        });
      } else if (item.type === "convolve") {
        const ratio = (_c = item.meta) == null ? void 0 : _c.find((meta) => meta.clock_ratio);
        this.fConvolves.push({
          paths: [item.address, item.shortname, item.label],
          files: _FaustBaseWebAudioDsp.splitSoundfileNames(item.url),
          channels: item.channels,
          length: item.length,
          dataBytes: item.data_bytes,
          index: item.index,
          ratio: ratio ? Number(ratio.clock_ratio) : 1,
          data: 0,
          current: 0
        });
      }
    };
    // Audio callback
    this.fProcessing = false;
    this.fDestroyed = false;
    this.fFirstCall = true;
    this.fBufferSize = bufferSize;
    this.fPtrSize = sampleSize;
    this.fSampleSize = sampleSize;
    this.fSoundfileBuffers = soundfiles;
    this.fAcc = { x: [], y: [], z: [] };
    this.fGyr = { x: [], y: [], z: [] };
  }
  /**
   * Report a parameter path that is in no control's alias list.
   *
   * Silence here is expensive: the path is a typo, or one kept from an
   * older version of the DSP, and without a word the control simply does
   * nothing while the caller believes it worked. But this can be reached
   * from the audio thread, at the rate a host moves a slider, so each path
   * is reported once and then let through quietly.
   *
   * @param path - the path that was not found
   * @param action - what was done instead
   */
  warnUnknownPath(path, action) {
    if (this.fUnknownPaths.has(path)) return;
    this.fUnknownPaths.add(path);
    console.warn(
      `Faust: unknown parameter path "${path}", ${action}. Use getParams() for the list of valid paths.`
    );
  }
  /**
   * Render a whole block through `render`, stopping at each event.
   *
   * Render up to the next event's frame, apply it, continue. Living in the
   * base class means mono and poly only have to supply what rendering a
   * slice means.
   *
   * With no events the block is one slice, which is what every caller that
   * passes no events gets.
   */
  renderBlock(events, render, frames = this.fBufferSize) {
    if (!events || events.length === 0) {
      if (frames > 0) render(0, frames);
      return;
    }
    let frame = 0;
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const at = Math.min(Math.max(event.frame, 0), frames);
      if (at > frame) {
        render(frame, at - frame);
        frame = at;
      }
      event.apply();
    }
    if (frame < frames) {
      render(frame, frames - frame);
    }
  }
  /**
   * Apply every event without rendering.
   *
   * For the blocks `compute` returns early from: stopped, or an input or
   * output not connected yet. The events have already left the processor's
   * queue, so dropping them here loses them permanently -- a `keyOn` that
   * never sounds, or a parameter the DSP and the host disagree about from
   * then on.
   *
   * A destroyed DSP is the exception, and does drop them.
   */
  applyEvents(events) {
    if (!events) return;
    for (let i = 0; i < events.length; i++) events[i].apply();
  }
  /**
   * Point the wasm channel tables at frame `offset` of the block.
   *
   * Each slice sets this before rendering, so nothing outside `compute`
   * depends on where the previous slice left the tables.
   */
  /** Point the input channel table alone at frame `offset` of the block. */
  setInputOffset(offset) {
    const bytes = offset * this.fSampleSize;
    for (let chan = 0; chan < this.fInBase.length; chan++) {
      this.fHEAP32[(this.fAudioInputs >> 2) + chan] = this.fInBase[chan] + bytes;
    }
  }
  setBufferOffset(offset) {
    const bytes = offset * this.fSampleSize;
    for (let chan = 0; chan < this.fInBase.length; chan++) {
      this.fHEAP32[(this.fAudioInputs >> 2) + chan] = this.fInBase[chan] + bytes;
    }
    for (let chan = 0; chan < this.fOutBase.length; chan++) {
      this.fHEAP32[(this.fAudioOutputs >> 2) + chan] = this.fOutBase[chan] + bytes;
    }
  }
  // Tools
  static remap(v, mn0, mx0, mn1, mx1) {
    return (v - mn0) / (mx0 - mn0) * (mx1 - mn1) + mn1;
  }
  // JSON parsing functions
  static parseUI(ui, callback) {
    ui.forEach((group) => this.parseGroup(group, callback));
  }
  static parseGroup(group, callback) {
    if (group.items) {
      this.parseItems(group.items, callback);
    }
  }
  static parseItems(items, callback) {
    items.forEach((item) => this.parseItem(item, callback));
  }
  static parseItem(item, callback) {
    if (item.type === "vgroup" || item.type === "hgroup" || item.type === "tgroup") {
      this.parseItems(item.items, callback);
    } else {
      callback(item);
    }
  }
  /** Split the soundfile names and return an array of names */
  static splitSoundfileNames(input) {
    const trimmed = input.replace(/^\{|\}$/g, "");
    return trimmed.split(";").map(
      (str) => str.length <= 2 ? "" : str.substring(1, str.length - 1)
    ).map((str) => str.trim()).filter((str) => str.length > 0);
  }
  get hasAccInput() {
    return this.fAcc.x.length + this.fAcc.y.length + this.fAcc.z.length > 0;
  }
  propagateAcc(accelerationIncludingGravity, invert = false) {
    const { x, y, z } = accelerationIncludingGravity;
    if (invert) {
      if (x !== null) this.fAcc.x.forEach((handler) => handler(-x));
      if (y !== null) this.fAcc.y.forEach((handler) => handler(-y));
      if (z !== null) this.fAcc.z.forEach((handler) => handler(-z));
    } else {
      if (x !== null) this.fAcc.x.forEach((handler) => handler(x));
      if (y !== null) this.fAcc.y.forEach((handler) => handler(y));
      if (z !== null) this.fAcc.z.forEach((handler) => handler(z));
    }
  }
  get hasGyrInput() {
    return this.fGyr.x.length + this.fGyr.y.length + this.fGyr.z.length > 0;
  }
  propagateGyr(event) {
    const { alpha, beta, gamma } = event;
    if (alpha !== null) this.fGyr.x.forEach((handler) => handler(alpha));
    if (beta !== null) this.fGyr.y.forEach((handler) => handler(beta));
    if (gamma !== null) this.fGyr.z.forEach((handler) => handler(gamma));
  }
  /** Build the accelerometer handler */
  setupAccHandler(path, axis, curve, amin, amid, amax, min, init, max) {
    const handler = FaustSensors.buildHandler(
      curve,
      amin,
      amid,
      amax,
      min,
      init,
      max
    );
    switch (axis) {
      case 0 /* x */:
        this.fAcc.x.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
      case 1 /* y */:
        this.fAcc.y.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
      case 2 /* z */:
        this.fAcc.z.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
    }
  }
  /** Build the gyroscope handler */
  setupGyrHandler(path, axis, curve, amin, amid, amax, min, init, max) {
    const handler = FaustSensors.buildHandler(
      curve,
      amin,
      amid,
      amax,
      min,
      init,
      max
    );
    switch (axis) {
      case 0 /* x */:
        this.fGyr.x.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
      case 1 /* y */:
        this.fGyr.y.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
      case 2 /* z */:
        this.fGyr.z.push(
          (val) => this.setParamValue(path, handler.uiToFaust(val))
        );
        break;
    }
  }
  static extractUrlsFromMeta(dspMeta) {
    const soundfilesEntry = dspMeta.meta.find(
      (entry) => entry.soundfiles !== void 0
    );
    if (soundfilesEntry) {
      return soundfilesEntry.soundfiles.split(";").filter((url) => url !== "");
    } else {
      return [];
    }
  }
  /**
   * Load a soundfile possibly containing several parts in the DSP struct.
   * Soundfile pointers are located at 'index' offset, to be read in the JSON file.
   * The DSP struct is located at baseDSP in the wasm memory,
   * either a monophonic DSP, or a voice in a polyphonic context.
   *
   * @param allocator : the wasm memory allocator
   * @param baseDSP : the base DSP in the wasm memory
   * @param name : the name of the soundfile
   * @param url : the url of the soundfile
   */
  loadSoundfile(allocator, baseDSP, name, url) {
    debugLog(`Soundfile ${name} paths: ${url}`);
    const soundfileIds = _FaustBaseWebAudioDsp.splitSoundfileNames(url);
    const item = this.fSoundfiles.find((item2) => item2.url === url);
    if (!item) throw new Error(`Soundfile with ${url} cannot be found !}`);
    if (item.basePtr !== -1) {
      const HEAP32 = allocator.getInt32Array();
      debugLog(
        `Soundfile CACHE ${url}} : ${name} loaded at ${item.basePtr} in wasm memory with index ${item.index}`
      );
      HEAP32[baseDSP + item.index >> 2] = item.basePtr;
    } else {
      const soundfile = this.createSoundfile(
        allocator,
        soundfileIds,
        this.fSoundfileBuffers
      );
      if (soundfile) {
        const HEAP32 = soundfile.getHEAP32();
        item.basePtr = soundfile.getPtr();
        debugLog(
          `Soundfile ${name} loaded at ${item.basePtr} in wasm memory with index ${item.index}`
        );
        HEAP32[baseDSP + item.index >> 2] = item.basePtr;
      } else {
        console.log(
          `Soundfile ${name} for ${url} cannot be created !}`
        );
      }
    }
  }
  /**
   * Create a soundfile holding the max number of channels of all its parts.
   *
   * @param _maxChan - deprecated and ignored
   */
  createSoundfile(allocator, soundfileIdList, soundfiles, _maxChan) {
    let curChan = 1;
    let totalLength = 0;
    for (const soundfileId of soundfileIdList) {
      let chan = 0;
      let len = 0;
      const audioData = soundfiles == null ? void 0 : soundfiles[soundfileId];
      if (audioData) {
        chan = audioData.audioBuffer.length;
        len = audioData.audioBuffer[0].length;
      } else {
        len = Soundfile.BUFFER_SIZE;
        chan = 1;
      }
      curChan = Math.max(curChan, chan);
      totalLength += len;
    }
    totalLength += (Soundfile.MAX_SOUNDFILE_PARTS - soundfileIdList.length) * Soundfile.BUFFER_SIZE;
    const soundfile = new Soundfile(
      allocator,
      this.fSampleSize,
      curChan,
      totalLength,
      curChan,
      soundfileIdList.length
    );
    let offset = 0;
    for (let part = 0; part < soundfileIdList.length; part++) {
      const soundfileId = soundfileIdList[part];
      const audioData = soundfiles == null ? void 0 : soundfiles[soundfileId];
      if (audioData) {
        soundfile.copyToOut(part, curChan, offset, audioData);
        offset += audioData.audioBuffer[0].length;
      } else {
        offset = soundfile.emptyFile(part, offset);
      }
    }
    for (let part = soundfileIdList.length; part < Soundfile.MAX_SOUNDFILE_PARTS; part++) {
      offset = soundfile.emptyFile(part, offset);
    }
    return soundfile;
  }
  /**
   * Init soundfiles memory.
   *
   * @param allocator : the wasm memory allocator
   * @param baseDSP : the DSP struct (either a monophonic DSP of polyphonic voice) base DSP in the wasm memory
   */
  initSoundfileMemory(allocator, baseDSP) {
    for (const { name, url } of this.fSoundfiles) {
      this.loadSoundfile(allocator, baseDSP, name, url);
    }
  }
  /**
   * Prepare the responses of the convolutions, once: every voice reads the same ones.
   *
   * @param items : the convolutions of a program
   * @param allocator : the wasm memory allocator
   * @param memory : the wasm memory
   * @param api : the instance that prepares them
   * @param sampleRate : the rate of the context
   */
  prepareConvolves(items, allocator, memory, api, sampleRate) {
    for (const item of items) {
      const { channels, length, dataBytes, files } = item;
      const coefficients = allocator.alloc(8 * channels * length);
      const block = allocator.alloc(dataBytes * files.length + 56);
      item.data = block + 63 & ~63;
      files.forEach((file, response) => {
        var _a, _b;
        new Float64Array(
          memory.buffer,
          coefficients,
          channels * length
        ).set(
          convolveCoefficients(
            (_a = this.fSoundfileBuffers) == null ? void 0 : _a[file],
            channels,
            length,
            sampleRate * item.ratio
          )
        );
        const done = (_b = api.prepare) == null ? void 0 : _b.call(
          api,
          0,
          item.index,
          coefficients,
          item.data + response * dataBytes
        );
        if (!done)
          throw new Error(`Response ${file} cannot be prepared !`);
      });
    }
  }
  /**
   * Give the responses to a DSP: `init` leaves its convolutions without any.
   *
   * @param items : the convolutions of its program
   * @param memory : the wasm memory
   * @param baseDSP : the DSP struct (either a monophonic DSP or a polyphonic voice) in the wasm memory
   */
  installConvolves(items, memory, baseDSP) {
    if (items.length === 0) return;
    const HEAP32 = new Int32Array(memory.buffer);
    for (const { index, data, files, current } of items) {
      HEAP32.set([current, files.length, data], baseDSP + index >> 2);
    }
  }
  /** The convolution that a path names */
  findConvolve(path) {
    return this.fConvolves.find((item) => item.paths.includes(path));
  }
  updateOutputs() {
    if (this.fOutputsItems.length > 0 && this.fOutputHandler && this.fOutputsTimer-- === 0) {
      this.fOutputsTimer = 5;
      this.fOutputsItems.forEach(
        (item) => {
          var _a;
          return (_a = this.fOutputHandler) == null ? void 0 : _a.call(this, item, this.getParamValue(item));
        }
      );
    }
  }
  // Public API
  metadata(handler) {
    if (this.fJSONDsp.meta) {
      this.fJSONDsp.meta.forEach(
        (meta) => handler(Object.keys(meta)[0], meta[Object.keys(meta)[0]])
      );
    }
  }
  compute(input, output, events, count) {
    return false;
  }
  /**
   * Grow `memory` so that it holds at least `end` bytes.
   *
   * The audio buffers are laid out after the DSP structure, in a memory
   * that the instance was given for the DSP, or for a buffer of 8192 frames
   * when it holds soundfiles: a larger buffer ran off its end ("memory
   * access out of bounds" at the first `compute`, for a block of 16384).
   */
  static growMemoryTo(memory, end) {
    const have = memory.buffer.byteLength;
    if (end > have) memory.grow(Math.ceil((end - have) / 65536));
  }
  /**
   * The frames a `compute` renders: `count`, or the whole buffer.
   *
   * @throws RangeError when `count` is not a whole number in [0, buffer size]
   */
  blockFrames(count) {
    if (count === void 0) return this.fBufferSize;
    if (!Number.isInteger(count) || count < 0 || count > this.fBufferSize)
      throw new RangeError(
        `compute: count must be a whole number of frames in [0, ${this.fBufferSize}], not ${count}`
      );
    return count;
  }
  setOutputParamHandler(handler) {
    this.fOutputHandler = handler;
  }
  getOutputParamHandler() {
    return this.fOutputHandler;
  }
  callOutputParamHandler(path, value) {
    if (this.fOutputHandler) {
      this.fOutputHandler(path, value);
    }
  }
  setInputParamHandler(handler) {
    this.fInputHandler = handler;
  }
  getInputParamHandler() {
    return this.fInputHandler;
  }
  callInputParamHandler(path, value) {
    if (this.fInputHandler) {
      this.fInputHandler(path, value);
    }
  }
  setComputeHandler(handler) {
    this.fComputeHandler = handler;
  }
  getComputeHandler() {
    return this.fComputeHandler;
  }
  setPlotHandler(handler) {
    this.fPlotHandler = handler;
  }
  getPlotHandler() {
    return this.fPlotHandler;
  }
  setNonFiniteHandler(handler) {
    this.fNonFiniteHandler = handler;
  }
  getNonFiniteHandler() {
    return this.fNonFiniteHandler;
  }
  /**
   * With a non-finite handler set, replace every non-finite sample of the block
   * just computed with 0, and report the first one to the handler.
   *
   * A control the compiler cannot know -- a Q, a divisor -- can make Faust code
   * divide by zero. The NaN stays in the DSP's recursive state for good, and
   * handed on it would poison every stateful node after this one for good too.
   * Called on the DSP's own output channels, before they are copied or handed
   * to an output callback, so every path out of 'compute' is covered.
   */
  clearNonFinite() {
    if (!this.fNonFiniteHandler) return;
    let found = false;
    const outputs = this.getNumOutputs();
    for (let chan = 0; chan < outputs; chan++) {
      const dspOutput = this.fOutChannels[chan];
      let sum = 0;
      for (let frame = 0; frame < dspOutput.length; frame++) {
        sum += dspOutput[frame];
      }
      if (sum - sum === 0) continue;
      for (let frame = 0; frame < dspOutput.length; frame++) {
        const sample = dspOutput[frame];
        if (sample - sample !== 0) {
          dspOutput[frame] = 0;
          found = true;
        }
      }
    }
    if (found && !this.fNonFiniteReported) {
      this.fNonFiniteReported = true;
      this.fNonFiniteHandler();
    }
  }
  getNumInputs() {
    return -1;
  }
  getNumOutputs() {
    return -1;
  }
  /**
   * Read the received MIDI channel from the DSP metadata:
   * `declare options "[midichannel:N]";` or `declare midichannel "N";`.
   *
   * Same rules as `MidiMeta::getChannel` in the C++ architecture files: an
   * invalid value is reported and means all channels.
   *
   * @param meta - the `meta` array of the DSP JSON
   * @returns the channel in 1..16, or 0 for all channels
   */
  static parseMidiChannel(meta) {
    if (!meta) return 0;
    let value;
    let source = "";
    for (const item of meta) {
      if (typeof item.options === "string") {
        const match = item.options.match(/\[midichannel:([^\]]*)\]/);
        if (match) {
          value = match[1];
          source = "[midichannel] option";
        }
      }
    }
    if (value === void 0) {
      for (const item of meta) {
        if (typeof item.midichannel === "string") {
          value = item.midichannel;
          source = "midichannel metadata";
        }
      }
    }
    if (value === void 0 || value.trim() === "") return 0;
    const channel = /^\s*\d+\s*$/.test(value) ? Number(value) : NaN;
    if (!(channel >= 0 && channel <= 16)) {
      console.warn(
        `Faust: invalid MIDI channel '${value}' in ${source}: should be in 1..16, or 0 for all channels`
      );
      return 0;
    }
    return channel;
  }
  setMidiChannel(channel) {
    this.fMidiChannel = Number.isInteger(channel) && channel >= 0 && channel <= 16 ? channel : 0;
  }
  getMidiChannel() {
    return this.fMidiChannel;
  }
  /**
   * Whether `midiMessage` receives the channel voice message whose status
   * byte is `status`. Real-time and SysEx messages (0xF0..0xFF) always are.
   */
  acceptMidiStatus(status) {
    return this.fMidiChannel === 0 || status >= 240 || (status & 15) === this.fMidiChannel - 1;
  }
  midiMessage(data) {
    if (!this.acceptMidiStatus(data[0])) return;
    if (this.fPlotHandler) this.fCachedEvents.push({ data, type: "midi" });
    const cmd = data[0] >> 4;
    const channel = data[0] & 15;
    const data1 = data[1];
    const data2 = data[2];
    if (cmd === 11) return this.ctrlChange(channel, data1, data2);
    if (cmd === 14) return this.pitchWheel(channel, data2 * 128 + data1);
    if (cmd === 9) {
      if (data2 > 0) return this.keyOn(channel, data1, data2);
      else return this.keyOff(channel, data1, data2);
    }
    if (cmd === 8) {
      return this.keyOff(channel, data1, data2);
    }
  }
  ctrlChange(channel, ctrl, value) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "ctrlChange",
        data: [channel, ctrl, value]
      });
    if (this.fCtrlLabel[ctrl].length) {
      this.fCtrlLabel[ctrl].forEach((ctrl2) => {
        const { path, chan } = ctrl2;
        if (chan === 0 || channel === chan - 1) {
          this.setParamValue(
            path,
            _FaustBaseWebAudioDsp.remap(
              value,
              0,
              127,
              ctrl2.min,
              ctrl2.max
            )
          );
          if (this.fOutputHandler)
            this.fOutputHandler(path, this.getParamValue(path));
        }
      });
    }
  }
  keyOn(channel, pitch, velocity) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "keyOn",
        data: [channel, pitch, velocity]
      });
    this.fMidiKeyOnLabel[pitch].forEach((key) => {
      const { path, chan } = key;
      if (chan === 0 || channel === chan - 1) {
        this.setParamValue(
          path,
          _FaustBaseWebAudioDsp.remap(
            velocity,
            0,
            127,
            key.min,
            key.max
          )
        );
        if (this.fOutputHandler)
          this.fOutputHandler(path, this.getParamValue(path));
      }
    });
    this.fMidiKeyLabel[pitch].forEach((key) => {
      const { path, chan } = key;
      if (chan === 0 || channel === chan - 1) {
        this.setParamValue(
          path,
          _FaustBaseWebAudioDsp.remap(
            velocity,
            0,
            127,
            key.min,
            key.max
          )
        );
        if (this.fOutputHandler)
          this.fOutputHandler(path, this.getParamValue(path));
      }
    });
  }
  keyOff(channel, pitch, velocity) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "keyOff",
        data: [channel, pitch, velocity]
      });
    this.fMidiKeyOffLabel[pitch].forEach((key) => {
      const { path, chan } = key;
      if (chan === 0 || channel === chan - 1) {
        this.setParamValue(
          path,
          _FaustBaseWebAudioDsp.remap(
            velocity,
            0,
            127,
            key.min,
            key.max
          )
        );
        if (this.fOutputHandler)
          this.fOutputHandler(path, this.getParamValue(path));
      }
    });
    this.fMidiKeyLabel[pitch].forEach((key) => {
      const { path, chan } = key;
      if (chan === 0 || channel === chan - 1) {
        this.setParamValue(path, 0);
        if (this.fOutputHandler)
          this.fOutputHandler(path, this.getParamValue(path));
      }
    });
  }
  pitchWheel(channel, wheel) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "pitchWheel",
        data: [channel, wheel]
      });
    this.fPitchwheelLabel.forEach((pw) => {
      const { path, chan } = pw;
      if (chan === 0 || channel === chan - 1) {
        this.setParamValue(
          path,
          _FaustBaseWebAudioDsp.remap(wheel, 0, 16383, pw.min, pw.max)
        );
        if (this.fOutputHandler)
          this.fOutputHandler(path, this.getParamValue(path));
      }
    });
  }
  setParamValue(path, value) {
  }
  getParamValue(path) {
    return 0;
  }
  getParams() {
    return this.fInputsItems;
  }
  getMeta() {
    return this.fJSONDsp;
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.fJSONDsp.ui;
  }
  getDescriptors() {
    return this.fDescriptor;
  }
  hasSoundfiles() {
    return this.fSoundfiles.length > 0;
  }
  startSensors() {
    this.startSensors();
  }
  stopSensors() {
    this.stopSensors();
  }
  init() {
  }
  instanceInit() {
  }
  instanceClear() {
  }
  instanceConstants() {
  }
  instanceResetUserInterface() {
  }
  start() {
    this.fProcessing = true;
  }
  stop() {
    this.fProcessing = false;
  }
  destroy() {
    this.fDestroyed = true;
    this.fOutputHandler = null;
    this.fInputHandler = null;
    this.fComputeHandler = null;
    this.fPlotHandler = null;
  }
};
/**
 * Print the diagnostics of the soundfile loader and of the voice
 * allocator (steals, a `keyOff` without a playing note) on `console.log`.
 * Off by default, as poly-dsp.h prints them only when compiled with
 * `POLY_DSP_DEBUG`.
 */
_FaustBaseWebAudioDsp.gDebug = false;
var FaustBaseWebAudioDsp = _FaustBaseWebAudioDsp;
var FaustMonoWebAudioDsp = class extends FaustBaseWebAudioDsp {
  constructor(instance, sampleRate, sampleSize, bufferSize, soundfiles) {
    super(sampleSize, bufferSize, soundfiles);
    /**
     * Render one slice, for `renderBlock`.
     *
     * A field rather than an inline closure so it is allocated once instead of
     * on every `compute` call.
     */
    this.fRenderSlice = (offset, count) => {
      this.setBufferOffset(offset);
      this.fInstance.api.compute(
        this.fDSP,
        count,
        this.fAudioInputs,
        this.fAudioOutputs
      );
    };
    this.fInstance = instance;
    this.fSampleRate = sampleRate;
    this.fJSONDsp = JSON.parse(this.fInstance.json);
    this.fMidiChannel = FaustBaseWebAudioDsp.parseMidiChannel(
      this.fJSONDsp.meta
    );
    FaustBaseWebAudioDsp.parseUI(this.fJSONDsp.ui, this.fUICallback);
    this.fEndMemory = this.initMemory();
    this.fInstance.api.init(this.fDSP, sampleRate);
    if (this.fSoundfiles.length > 0) {
      const allocator = new WasmAllocator(
        this.fInstance.memory,
        this.fEndMemory
      );
      this.initSoundfileMemory(allocator, this.fDSP);
    }
    if (this.fConvolves.length > 0) {
      const allocator = new WasmAllocator(
        this.fInstance.memory,
        this.fSoundfiles.length > 0 ? this.fInstance.memory.buffer.byteLength : this.fEndMemory
      );
      this.prepareConvolves(
        this.fConvolves,
        allocator,
        this.fInstance.memory,
        this.fInstance.api,
        sampleRate
      );
      this.installConvolves(
        this.fConvolves,
        this.fInstance.memory,
        this.fDSP
      );
    }
  }
  init() {
    this.fInstance.api.init(this.fDSP, this.fSampleRate);
    this.installConvolves(
      this.fConvolves,
      this.fInstance.memory,
      this.fDSP
    );
  }
  instanceInit() {
    this.fInstance.api.instanceInit(this.fDSP, this.fSampleRate);
  }
  instanceClear() {
    this.fInstance.api.instanceClear(this.fDSP);
  }
  instanceConstants() {
    this.fInstance.api.instanceConstants(this.fDSP, this.fSampleRate);
  }
  instanceResetUserInterface() {
    this.fInstance.api.instanceResetUserInterface(this.fDSP);
  }
  initMemory() {
    this.fDSP = 0;
    const $audio = this.fJSONDsp.size;
    this.fAudioInputs = $audio;
    this.fAudioOutputs = this.fAudioInputs + this.getNumInputs() * this.fPtrSize;
    const $audioInputs = this.fAudioOutputs + this.getNumOutputs() * this.fPtrSize;
    const $audioOutputs = $audioInputs + this.getNumInputs() * this.fBufferSize * this.fSampleSize;
    const endMemory = $audioOutputs + this.getNumOutputs() * this.fBufferSize * this.fSampleSize;
    FaustBaseWebAudioDsp.growMemoryTo(this.fInstance.memory, endMemory);
    const HEAP = this.fInstance.memory.buffer;
    const HEAP32 = new Int32Array(HEAP);
    const HEAPF = this.fSampleSize === 4 ? new Float32Array(HEAP) : new Float64Array(HEAP);
    if (this.getNumInputs() > 0) {
      for (let chan = 0; chan < this.getNumInputs(); chan++) {
        HEAP32[(this.fAudioInputs >> 2) + chan] = $audioInputs + this.fBufferSize * this.fSampleSize * chan;
      }
      const dspInChans = HEAP32.subarray(
        this.fAudioInputs >> 2,
        this.fAudioInputs + this.getNumInputs() * this.fPtrSize >> 2
      );
      for (let chan = 0; chan < this.getNumInputs(); chan++) {
        this.fInChannels[chan] = HEAPF.subarray(
          dspInChans[chan] >> Math.log2(this.fSampleSize),
          dspInChans[chan] + this.fBufferSize * this.fSampleSize >> Math.log2(this.fSampleSize)
        );
      }
    }
    if (this.getNumOutputs() > 0) {
      for (let chan = 0; chan < this.getNumOutputs(); chan++) {
        HEAP32[(this.fAudioOutputs >> 2) + chan] = $audioOutputs + this.fBufferSize * this.fSampleSize * chan;
      }
      const dspOutChans = HEAP32.subarray(
        this.fAudioOutputs >> 2,
        this.fAudioOutputs + this.getNumOutputs() * this.fPtrSize >> 2
      );
      for (let chan = 0; chan < this.getNumOutputs(); chan++) {
        this.fOutChannels[chan] = HEAPF.subarray(
          dspOutChans[chan] >> Math.log2(this.fSampleSize),
          dspOutChans[chan] + this.fBufferSize * this.fSampleSize >> Math.log2(this.fSampleSize)
        );
      }
    }
    this.fHEAP32 = HEAP32;
    this.fInBase = [];
    for (let chan = 0; chan < this.getNumInputs(); chan++) {
      this.fInBase[chan] = HEAP32[(this.fAudioInputs >> 2) + chan];
    }
    this.fOutBase = [];
    for (let chan = 0; chan < this.getNumOutputs(); chan++) {
      this.fOutBase[chan] = HEAP32[(this.fAudioOutputs >> 2) + chan];
    }
    return endMemory;
  }
  toString() {
    return `============== Mono Memory layout ==============
        this.fBufferSize: ${this.fBufferSize}
        this.fJSONDsp.size: ${this.fJSONDsp.size}
        this.fAudioInputs: ${this.fAudioInputs}
        this.fAudioOutputs: ${this.fAudioOutputs}
        this.fDSP: ${this.fDSP}`;
  }
  // Public API
  compute(input, output, events, count) {
    if (this.fDestroyed) return false;
    const frames = this.blockFrames(count);
    if (!this.fProcessing) {
      this.applyEvents(events);
      return true;
    }
    if (this.fFirstCall) {
      this.initMemory();
      this.fFirstCall = false;
    }
    if (typeof input === "function") {
      input(this.fInChannels);
    } else {
      if (this.getNumInputs() > 0 && (!input || !input[0] || input[0].length === 0)) {
        this.applyEvents(events);
        return true;
      }
      if (this.getNumOutputs() > 0 && typeof output !== "function" && (!output || !output[0] || output[0].length === 0)) {
        this.applyEvents(events);
        return true;
      }
      if (input !== void 0) {
        for (let chan = 0; chan < Math.min(this.getNumInputs(), input.length); chan++) {
          const dspInput = this.fInChannels[chan];
          dspInput.set(input[chan]);
        }
      }
    }
    if (this.fComputeHandler) this.fComputeHandler(frames);
    this.renderBlock(events, this.fRenderSlice, frames);
    this.updateOutputs();
    this.clearNonFinite();
    let forPlot = this.fOutChannels;
    if (typeof output === "function") {
      output(this.fOutChannels);
    } else {
      for (let chan = 0; chan < Math.min(this.getNumOutputs(), output.length); chan++) {
        const dspOutput = this.fOutChannels[chan];
        output[chan].set(dspOutput);
      }
      forPlot = output;
    }
    if (this.fPlotHandler) {
      this.fPlotHandler(
        forPlot,
        this.fBufferNum++,
        this.fCachedEvents.length ? this.fCachedEvents : void 0
      );
      this.fCachedEvents = [];
    }
    return true;
  }
  metadata(handler) {
    super.metadata(handler);
  }
  getNumInputs() {
    return this.fInstance.api.getNumInputs(this.fDSP);
  }
  getNumOutputs() {
    return this.fInstance.api.getNumOutputs(this.fDSP);
  }
  setParamValue(path, value) {
    const convolve = this.findConvolve(path);
    if (convolve) {
      convolve.current = Math.trunc(value);
      return this.installConvolves(
        this.fConvolves,
        this.fInstance.memory,
        this.fDSP
      );
    }
    const index = this.fPathTable[path];
    if (index === void 0) return this.warnUnknownPath(path, "ignored");
    if (this.fPlotHandler)
      this.fCachedEvents.push({ type: "param", data: { path, value } });
    this.fInstance.api.setParamValue(this.fDSP, index, value);
    this.callInputParamHandler(path, this.getParamValue(path));
  }
  getParamValue(path) {
    const convolve = this.findConvolve(path);
    if (convolve) return convolve.current;
    const index = this.fPathTable[path];
    if (index === void 0) {
      this.warnUnknownPath(path, "returning 0");
      return 0;
    }
    return this.fInstance.api.getParamValue(this.fDSP, index);
  }
  getMeta() {
    return this.fJSONDsp;
  }
  getJSON() {
    return this.fInstance.json;
  }
  getDescriptors() {
    return this.fDescriptor;
  }
  getUI() {
    return this.fJSONDsp.ui;
  }
};
var FaustWebAudioDspVoice = class _FaustWebAudioDspVoice {
  constructor($dsp, api, inputItems, pathTable, sampleRate) {
    // -90 db
    this.fFreqLabel = [];
    this.fGateLabel = [];
    this.fGainLabel = [];
    this.fKeyLabel = [];
    this.fVelLabel = [];
    // Accessed by PolyDSPImp class
    this.fCurNote = _FaustWebAudioDspVoice.kFreeVoice;
    this.fNextNote = -1;
    this.fNextVel = -1;
    // MIDI channel (0..15) of the current note, of the next one in kLegatoVoice state
    this.fChannel = 0;
    this.fDate = 0;
    this.fLevel = 0;
    this.fDSP = $dsp;
    this.fAPI = api;
    this.fSampleRate = sampleRate;
    this.init(sampleRate);
    this.extractPaths(inputItems, pathTable);
  }
  // Voice state
  static get kActiveVoice() {
    return 0;
  }
  static get kFreeVoice() {
    return -1;
  }
  static get kReleaseVoice() {
    return -2;
  }
  static get kLegatoVoice() {
    return -3;
  }
  static get kNoVoice() {
    return -4;
  }
  static get VOICE_STOP_LEVEL() {
    return 3162e-8;
  }
  static midiToFreq(note) {
    return 440 * 2 ** ((note - 69) / 12);
  }
  static normalizeVelocity(velocity) {
    return velocity / 127;
  }
  init(sampleRate) {
    this.fAPI.init(this.fDSP, sampleRate);
  }
  instanceInit() {
    this.fAPI.instanceInit(this.fDSP, this.fSampleRate);
  }
  instanceClear() {
    this.fAPI.instanceClear(this.fDSP);
  }
  instanceConstants() {
    this.fAPI.instanceConstants(this.fDSP, this.fSampleRate);
  }
  instanceResetUserInterface() {
    this.fAPI.instanceResetUserInterface(this.fDSP);
  }
  extractPaths(inputItems, pathTable) {
    inputItems.forEach((item) => {
      if (item.endsWith("/gate")) {
        this.fGateLabel.push(pathTable[item]);
      } else if (item.endsWith("/freq")) {
        this.fFreqLabel.push(pathTable[item]);
      } else if (item.endsWith("/key")) {
        this.fKeyLabel.push(pathTable[item]);
      } else if (item.endsWith("/gain")) {
        this.fGainLabel.push(pathTable[item]);
      } else if (item.endsWith("/vel") || item.endsWith("/velocity")) {
        this.fVelLabel.push(pathTable[item]);
      }
    });
  }
  // Public API
  keyOn(pitch, velocity, legato = false) {
    if (legato) {
      this.fNextNote = pitch;
      this.fNextVel = velocity;
    } else {
      this.fFreqLabel.forEach(
        (index) => this.fAPI.setParamValue(
          this.fDSP,
          index,
          _FaustWebAudioDspVoice.midiToFreq(pitch)
        )
      );
      this.fGateLabel.forEach(
        (index) => this.fAPI.setParamValue(this.fDSP, index, 1)
      );
      this.fGainLabel.forEach(
        (index) => this.fAPI.setParamValue(
          this.fDSP,
          index,
          _FaustWebAudioDspVoice.normalizeVelocity(velocity)
        )
      );
      this.fKeyLabel.forEach(
        (index) => this.fAPI.setParamValue(this.fDSP, index, pitch)
      );
      this.fVelLabel.forEach(
        (index) => this.fAPI.setParamValue(this.fDSP, index, velocity)
      );
      this.fCurNote = pitch;
    }
  }
  keyOff(hard = false) {
    this.fGateLabel.forEach(
      (index) => this.fAPI.setParamValue(this.fDSP, index, 0)
    );
    if (hard) {
      this.fCurNote = _FaustWebAudioDspVoice.kFreeVoice;
    } else {
      this.fCurNote = _FaustWebAudioDspVoice.kReleaseVoice;
    }
  }
  /**
   * Render a stolen voice over a block: the note it loses on the first
   * half, the next one on the second.
   *
   * @param toSecondHalf - called between the halves: the caller points the
   * channel table at `$inputs` to the inputs of the second half, as
   * `computeSlice(slice, count - slice, inputs, ...)` does in poly-dsp.h.
   * Without it, both halves read the inputs from the start of the block.
   */
  computeLegato(bufferSize, $inputs, $outputZero, $outputsHalf, toSecondHalf) {
    const size = bufferSize >> 1;
    this.fGateLabel.forEach(
      (index) => this.fAPI.setParamValue(this.fDSP, index, 0)
    );
    this.fAPI.compute(this.fDSP, size, $inputs, $outputZero);
    this.keyOn(this.fNextNote, this.fNextVel);
    toSecondHalf == null ? void 0 : toSecondHalf();
    this.fAPI.compute(this.fDSP, bufferSize - size, $inputs, $outputsHalf);
  }
  compute(bufferSize, $inputs, $outputs) {
    this.fAPI.compute(this.fDSP, bufferSize, $inputs, $outputs);
  }
  setParamValue(index, value) {
    this.fAPI.setParamValue(this.fDSP, index, value);
  }
  getParamValue(index) {
    return this.fAPI.getParamValue(this.fDSP, index);
  }
};
var FaustPolyWebAudioDsp = class _FaustPolyWebAudioDsp extends FaustBaseWebAudioDsp {
  /**
   * @param stopLevel - the level under which a released voice is freed, as a
   * linear amplitude (10^(dB/20)). It is compared to the RMS level of the
   * voice, measured on each block over all its output channels. Defaults to
   * `FaustWebAudioDspVoice.VOICE_STOP_LEVEL` (-90 dB). The accepted range is
   * ]0, 0.01], that is up to -40 dB included: any other value is rejected
   * with a warning, and the default is used. Same as the `stoplevel` of
   * `mydsp_poly` in the C++ poly-dsp.h.
   */
  constructor(instance, sampleRate, sampleSize, bufferSize, soundfiles, stopLevel = FaustWebAudioDspVoice.VOICE_STOP_LEVEL) {
    super(sampleSize, bufferSize, soundfiles);
    /** The convolutions of the voices, the first ones of fConvolves; the others are those of the effect */
    this.fVoiceConvolves = 0;
    this.fMixingBase = [];
    /** Voices whose crossfade this block already rendered in full. */
    this.fStolen = [];
    /** The count last given to `fActiveVoicesHandler`. */
    this.fActiveVoices = 0;
    this.fActiveVoicesHandler = null;
    /** The level under which a released voice is freed (see the constructor). */
    this.fStopLevel = FaustWebAudioDspVoice.VOICE_STOP_LEVEL;
    /**
     * Render one slice: every live voice into the sum, then the effect.
     *
     * The mixer, the voices and the effect all take a frame count, so a slice
     * is the same work over fewer frames. A field rather than an inline
     * closure so it is allocated once instead of on every `compute` call.
     *
     * Two things `compute` does around this. The sum is cleared once for the
     * block, not per slice, because `renderStolenVoices` has already written
     * across the whole of it. And those stolen voices are skipped here.
     *
     * A voice that becomes `kLegatoVoice` partway through the block is not one
     * of them: it plays out the note it is losing and crossfades at the top of
     * the next block, as it did when a `keyOn` could only arrive between
     * blocks.
     */
    this.fRenderSlice = (offset, count) => {
      this.setBufferOffset(offset);
      this.setMixingOffset(offset, count);
      this.fVoiceTable.forEach((voice) => {
        if (voice.fCurNote === FaustWebAudioDspVoice.kFreeVoice) return;
        if (this.fStolen.length && this.fStolen.indexOf(voice) !== -1)
          return;
        voice.compute(count, this.fAudioInputs, this.fAudioMixing);
        const level = this.fInstance.mixerAPI.mixCheckVoice(
          count,
          this.getNumOutputs(),
          this.fAudioMixing,
          this.fAudioOutputs
        );
        if (level > voice.fLevel) voice.fLevel = level;
      });
      if (this.fInstance.effectAPI)
        this.fInstance.effectAPI.compute(
          this.fEffect,
          count,
          this.fAudioOutputs,
          this.fAudioOutputs
        );
    };
    /**
     * When each voice was last allocated, as one global monotonic date.
     *
     * Incrementing the voice's own `fDate` instead, as this used to, made the
     * date a per-slot reuse counter: notes played and released before a chord
     * kept reusing slot 0 and inflating only its date, and when the chord
     * then overflowed the pool, the allocator considered a younger note
     * "oldest" and stole the wrong voice.
     */
    this.fDate = 0;
    this.fInstance = instance;
    this.fSampleRate = sampleRate;
    if (typeof stopLevel === "number" && stopLevel > 0 && stopLevel <= 0.01)
      this.fStopLevel = stopLevel;
    else console.warn(`Invalid stop level ${stopLevel}, using default`);
    this.fJSONDsp = JSON.parse(this.fInstance.voiceJSON);
    this.fMidiChannel = FaustBaseWebAudioDsp.parseMidiChannel(
      this.fJSONDsp.meta
    );
    this.fJSONEffect = this.fInstance.effectAPI && this.fInstance.effectJSON ? JSON.parse(this.fInstance.effectJSON) : null;
    FaustBaseWebAudioDsp.parseUI(this.fJSONDsp.ui, this.fUICallback);
    this.fVoiceConvolves = this.fConvolves.length;
    if (this.fJSONEffect)
      FaustBaseWebAudioDsp.parseUI(this.fJSONEffect.ui, this.fUICallback);
    this.fEndMemory = this.initMemory();
    this.fVoiceTable = [];
    for (let voice = 0; voice < this.fInstance.voices; voice++) {
      this.fVoiceTable.push(
        new FaustWebAudioDspVoice(
          this.fJSONDsp.size * voice,
          this.fInstance.voiceAPI,
          this.fInputsItems,
          this.fPathTable,
          sampleRate
        )
      );
    }
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.init(this.fEffect, sampleRate);
    if (this.fSoundfiles.length > 0) {
      const allocator = new WasmAllocator(
        this.fInstance.memory,
        this.fEndMemory
      );
      for (let voice = 0; voice < this.fInstance.voices; voice++) {
        this.initSoundfileMemory(allocator, this.fJSONDsp.size * voice);
      }
    }
    if (this.fConvolves.length > 0) {
      const allocator = new WasmAllocator(
        this.fInstance.memory,
        this.fSoundfiles.length > 0 ? this.fInstance.memory.buffer.byteLength : this.fEndMemory
      );
      const { memory, voiceAPI, effectAPI } = this.fInstance;
      this.prepareConvolves(
        this.fConvolves.slice(0, this.fVoiceConvolves),
        allocator,
        memory,
        voiceAPI,
        sampleRate
      );
      if (effectAPI)
        this.prepareConvolves(
          this.fConvolves.slice(this.fVoiceConvolves),
          allocator,
          memory,
          effectAPI,
          sampleRate
        );
      this.installAllConvolves();
    }
  }
  /**
   * Render the stolen voices, each across the whole block.
   *
   * A steal is a hand-over: the voice plays the note it is losing over the
   * first half of the buffer, that half fades out, and the new note plays
   * the second half, faded in. Both fades are needed. `fadeOut` scales the
   * buffer, not the voice: after `keyOn` the DSP carries on from its live
   * state -- an envelope that never reached silence is still up -- so
   * without the fade-in the second half started at full level, a step on
   * every stolen note. On a monophonic patch whose voice never falls
   * silent that is a click on every note after the first (measured on a
   * long-release bass: 0, 0, 0, 0.1485, 0.2618 across the split).
   *
   * The fades have to be half a block -- 64 frames -- rather than half a
   * slice (half of `count` frames for a short last block), which late in the block would be a frame or two, or nothing at
   * all. So this runs before the slicing, and `fRenderSlice` skips these
   * voices.
   */
  renderStolenVoices(frames) {
    const stolen = this.fStolen;
    stolen.length = 0;
    this.fVoiceTable.forEach((voice) => {
      if (voice.fCurNote !== FaustWebAudioDspVoice.kLegatoVoice) return;
      stolen.push(voice);
      voice.computeLegato(
        frames,
        this.fAudioInputs,
        this.fAudioMixing,
        this.fAudioMixingHalf,
        () => this.setInputOffset(frames >> 1)
      );
      this.setInputOffset(0);
      this.fInstance.mixerAPI.fadeOut(
        frames >> 1,
        this.getNumOutputs(),
        this.fAudioMixing
      );
      this.fadeIn(
        frames - (frames >> 1),
        this.getNumOutputs(),
        this.fAudioMixingHalf
      );
      voice.fLevel = this.fInstance.mixerAPI.mixCheckVoice(
        frames,
        this.getNumOutputs(),
        this.fAudioMixing,
        this.fAudioOutputs
      );
    });
  }
  /**
   * Scale `count` frames of each channel at `$tables` from 1/count up to 1.
   *
   * The mixer has `fadeOut` in wasm; this is its counterpart on the JS
   * side, over the channel-pointer table the same way the mixer reads it.
   */
  fadeIn(count, chans, $tables) {
    const shift = Math.log2(this.fSampleSize);
    const HEAPF = this.fHEAPF;
    for (let chan = 0; chan < chans; chan++) {
      const start = this.fHEAP32[($tables >> 2) + chan] >> shift;
      for (let i = 0; i < count; i++) {
        HEAPF[start + i] *= (i + 1) / count;
      }
    }
  }
  /**
   * Move the mixing tables along with the input and output ones.
   *
   * `fAudioMixing` is where a voice renders before being summed into the
   * output, so it follows the slice. `fAudioMixingHalf` is the crossfade
   * split point, `count >> 1` frames in, matching `computeLegato`. Only
   * `renderStolenVoices` uses it, and always with the whole block (the
   * frames `compute` renders).
   */
  setMixingOffset(offset, count) {
    const bytes = offset * this.fSampleSize;
    const half = (offset + (count >> 1)) * this.fSampleSize;
    for (let chan = 0; chan < this.fMixingBase.length; chan++) {
      this.fHEAP32[(this.fAudioMixing >> 2) + chan] = this.fMixingBase[chan] + bytes;
      this.fHEAP32[(this.fAudioMixingHalf >> 2) + chan] = this.fMixingBase[chan] + half;
    }
  }
  installAllConvolves() {
    const { memory, voices } = this.fInstance;
    const items = this.fConvolves.slice(0, this.fVoiceConvolves);
    for (let voice = 0; voice < voices; voice++)
      this.installConvolves(items, memory, this.fJSONDsp.size * voice);
    this.installConvolves(
      this.fConvolves.slice(this.fVoiceConvolves),
      memory,
      this.fEffect
    );
  }
  init() {
    this.fVoiceTable.forEach((voice) => voice.init(this.fSampleRate));
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.init(this.fEffect, this.fSampleRate);
    this.installAllConvolves();
  }
  instanceInit() {
    this.fVoiceTable.forEach((voice) => voice.instanceInit());
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.instanceInit(
        this.fEffect,
        this.fSampleRate
      );
  }
  instanceClear() {
    this.fVoiceTable.forEach((voice) => voice.instanceClear());
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.instanceClear(this.fEffect);
  }
  instanceConstants() {
    this.fVoiceTable.forEach((voice) => voice.instanceConstants());
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.instanceConstants(
        this.fEffect,
        this.fSampleRate
      );
  }
  instanceResetUserInterface() {
    this.fVoiceTable.forEach((voice) => voice.instanceResetUserInterface());
    if (this.fInstance.effectAPI)
      this.fInstance.effectAPI.instanceResetUserInterface(this.fEffect);
  }
  initMemory() {
    this.fEffect = this.fJSONDsp.size * this.fInstance.voices;
    const $audio = this.fEffect + (this.fJSONEffect ? this.fJSONEffect.size : 0);
    this.fAudioInputs = $audio;
    this.fAudioOutputs = this.fAudioInputs + this.getNumInputs() * this.fPtrSize;
    this.fAudioMixing = this.fAudioOutputs + this.getNumOutputs() * this.fPtrSize;
    this.fAudioMixingHalf = this.fAudioMixing + this.getNumOutputs() * this.fPtrSize;
    const $audioInputs = this.fAudioMixingHalf + this.getNumOutputs() * this.fPtrSize;
    const $audioOutputs = $audioInputs + this.getNumInputs() * this.fBufferSize * this.fSampleSize;
    const $audioMixing = $audioOutputs + this.getNumOutputs() * this.fBufferSize * this.fSampleSize;
    const endMemory = $audioMixing + this.getNumOutputs() * this.fBufferSize * this.fSampleSize;
    FaustBaseWebAudioDsp.growMemoryTo(this.fInstance.memory, endMemory);
    const HEAP = this.fInstance.memory.buffer;
    const HEAP32 = new Int32Array(HEAP);
    const HEAPF = this.fSampleSize === 4 ? new Float32Array(HEAP) : new Float64Array(HEAP);
    if (this.getNumInputs() > 0) {
      for (let chan = 0; chan < this.getNumInputs(); chan++) {
        HEAP32[(this.fAudioInputs >> 2) + chan] = $audioInputs + this.fBufferSize * this.fSampleSize * chan;
      }
      const dspInChans = HEAP32.subarray(
        this.fAudioInputs >> 2,
        this.fAudioInputs + this.getNumInputs() * this.fPtrSize >> 2
      );
      for (let chan = 0; chan < this.getNumInputs(); chan++) {
        this.fInChannels[chan] = HEAPF.subarray(
          dspInChans[chan] >> Math.log2(this.fSampleSize),
          dspInChans[chan] + this.fBufferSize * this.fSampleSize >> Math.log2(this.fSampleSize)
        );
      }
    }
    if (this.getNumOutputs() > 0) {
      for (let chan = 0; chan < this.getNumOutputs(); chan++) {
        HEAP32[(this.fAudioOutputs >> 2) + chan] = $audioOutputs + this.fBufferSize * this.fSampleSize * chan;
        HEAP32[(this.fAudioMixing >> 2) + chan] = $audioMixing + this.fBufferSize * this.fSampleSize * chan;
        HEAP32[(this.fAudioMixingHalf >> 2) + chan] = $audioMixing + this.fBufferSize * this.fSampleSize * chan + this.fBufferSize / 2 * this.fSampleSize;
      }
      const dspOutChans = HEAP32.subarray(
        this.fAudioOutputs >> 2,
        this.fAudioOutputs + this.getNumOutputs() * this.fPtrSize >> 2
      );
      for (let chan = 0; chan < this.getNumOutputs(); chan++) {
        this.fOutChannels[chan] = HEAPF.subarray(
          dspOutChans[chan] >> Math.log2(this.fSampleSize),
          dspOutChans[chan] + this.fBufferSize * this.fSampleSize >> Math.log2(this.fSampleSize)
        );
      }
    }
    this.fHEAP32 = HEAP32;
    this.fInBase = [];
    for (let chan = 0; chan < this.getNumInputs(); chan++) {
      this.fInBase[chan] = HEAP32[(this.fAudioInputs >> 2) + chan];
    }
    this.fHEAPF = HEAPF;
    this.fOutBase = [];
    this.fMixingBase = [];
    for (let chan = 0; chan < this.getNumOutputs(); chan++) {
      this.fOutBase[chan] = HEAP32[(this.fAudioOutputs >> 2) + chan];
      this.fMixingBase[chan] = HEAP32[(this.fAudioMixing >> 2) + chan];
    }
    return endMemory;
  }
  toString() {
    return `============== Poly Memory layout ==============
        this.fBufferSize: ${this.fBufferSize}
        this.fJSONDsp.size: ${this.fJSONDsp.size}
        this.fAudioInputs: ${this.fAudioInputs}
        this.fAudioOutputs: ${this.fAudioOutputs}
        this.fAudioMixing: ${this.fAudioMixing}
        this.fAudioMixingHalf: ${this.fAudioMixingHalf}`;
  }
  allocVoice(voice, type) {
    this.fVoiceTable[voice].fDate = this.fDate++;
    this.fVoiceTable[voice].fCurNote = type;
    return voice;
  }
  // The same pitch may be played on several channels at once: a note off
  // releases the voice of its own channel
  getPlayingVoice(channel, pitch) {
    let voicePlaying = FaustWebAudioDspVoice.kNoVoice;
    let oldestDatePlaying = Number.MAX_VALUE;
    for (let i = 0; i < this.fInstance.voices; i++) {
      if (this.fVoiceTable[i].fChannel !== channel) continue;
      const curNote = this.fVoiceTable[i].fCurNote;
      const nextNote = this.fVoiceTable[i].fNextNote;
      if (curNote === pitch || curNote === FaustWebAudioDspVoice.kLegatoVoice && nextNote === pitch) {
        if (this.fVoiceTable[i].fDate < oldestDatePlaying) {
          oldestDatePlaying = this.fVoiceTable[i].fDate;
          voicePlaying = i;
        }
      }
    }
    return voicePlaying;
  }
  getFreeVoice() {
    for (let voice = 0; voice < this.fInstance.voices; voice++) {
      if (this.fVoiceTable[voice].fCurNote === FaustWebAudioDspVoice.kFreeVoice) {
        return this.allocVoice(
          voice,
          FaustWebAudioDspVoice.kActiveVoice
        );
      }
    }
    let voiceRelease = FaustWebAudioDspVoice.kNoVoice;
    let voicePlaying = FaustWebAudioDspVoice.kNoVoice;
    let oldestDateRelease = Number.MAX_VALUE;
    let oldestDatePlaying = Number.MAX_VALUE;
    for (let voice = 0; voice < this.fInstance.voices; voice++) {
      if (this.fVoiceTable[voice].fCurNote === FaustWebAudioDspVoice.kReleaseVoice) {
        if (this.fVoiceTable[voice].fDate < oldestDateRelease) {
          oldestDateRelease = this.fVoiceTable[voice].fDate;
          voiceRelease = voice;
        }
      } else if (this.fVoiceTable[voice].fDate < oldestDatePlaying) {
        oldestDatePlaying = this.fVoiceTable[voice].fDate;
        voicePlaying = voice;
      }
    }
    if (oldestDateRelease !== Number.MAX_VALUE) {
      debugLog(
        `Steal release voice : voice_date = ${this.fVoiceTable[voiceRelease].fDate} voice = ${voiceRelease}`
      );
      return this.allocVoice(
        voiceRelease,
        FaustWebAudioDspVoice.kLegatoVoice
      );
    }
    if (oldestDatePlaying !== Number.MAX_VALUE) {
      debugLog(
        `Steal playing voice : voice_date = ${this.fVoiceTable[voicePlaying].fDate} voice = ${voicePlaying}`
      );
      return this.allocVoice(
        voicePlaying,
        FaustWebAudioDspVoice.kLegatoVoice
      );
    }
    return FaustWebAudioDspVoice.kNoVoice;
  }
  // Public API
  compute(input, output, events, count) {
    if (this.fDestroyed) return false;
    const frames = this.blockFrames(count);
    if (this.fFirstCall) {
      this.initMemory();
      this.fFirstCall = false;
    }
    if (!this.fProcessing) {
      this.applyEvents(events);
      return true;
    }
    if (this.getNumInputs() > 0 && (!input || !input[0] || input[0].length === 0)) {
      this.applyEvents(events);
      return true;
    }
    if (this.getNumOutputs() > 0 && (!output || !output[0] || output[0].length === 0)) {
      this.applyEvents(events);
      return true;
    }
    if (input !== void 0) {
      for (let chan = 0; chan < Math.min(this.getNumInputs(), input.length); ++chan) {
        const dspInput = this.fInChannels[chan];
        dspInput.set(input[chan]);
      }
    }
    if (this.fComputeHandler) this.fComputeHandler(frames);
    this.setBufferOffset(0);
    this.setMixingOffset(0, frames);
    this.fInstance.mixerAPI.clearOutput(
      frames,
      this.getNumOutputs(),
      this.fAudioOutputs
    );
    this.fVoiceTable.forEach((voice) => voice.fLevel = 0);
    this.renderStolenVoices(frames);
    this.renderBlock(events, this.fRenderSlice, frames);
    this.fVoiceTable.forEach((voice) => {
      if (voice.fCurNote === FaustWebAudioDspVoice.kReleaseVoice && voice.fLevel < this.fStopLevel) {
        voice.fCurNote = FaustWebAudioDspVoice.kFreeVoice;
      }
    });
    if (this.fActiveVoicesHandler) {
      const active = this.getNumActiveVoices();
      if (active !== this.fActiveVoices) {
        this.fActiveVoices = active;
        this.fActiveVoicesHandler(active);
      }
    }
    this.updateOutputs();
    this.clearNonFinite();
    if (output !== void 0) {
      for (let chan = 0; chan < Math.min(this.getNumOutputs(), output.length); chan++) {
        const dspOutput = this.fOutChannels[chan];
        output[chan].set(dspOutput);
      }
      if (this.fPlotHandler) {
        this.fPlotHandler(
          output,
          this.fBufferNum++,
          this.fCachedEvents.length ? this.fCachedEvents : void 0
        );
        this.fCachedEvents = [];
      }
    }
    return true;
  }
  getNumInputs() {
    return this.fInstance.voiceAPI.getNumInputs(0);
  }
  getNumOutputs() {
    return this.fInstance.voiceAPI.getNumOutputs(0);
  }
  static findPath(o, p) {
    if (typeof o !== "object") {
      return false;
    } else if (o.address) {
      return o.address === p;
    } else {
      for (const k in o) {
        if (_FaustPolyWebAudioDsp.findPath(o[k], p)) return true;
      }
      return false;
    }
  }
  setParamValue(path, value) {
    const convolve = this.findConvolve(path);
    if (convolve) {
      convolve.current = Math.trunc(value);
      return this.installAllConvolves();
    }
    const index = this.fPathTable[path];
    if (index === void 0) return this.warnUnknownPath(path, "ignored");
    if (this.fPlotHandler)
      this.fCachedEvents.push({ type: "param", data: { path, value } });
    if (this.fJSONEffect && _FaustPolyWebAudioDsp.findPath(this.fJSONEffect.ui, path) && this.fInstance.effectAPI) {
      this.fInstance.effectAPI.setParamValue(this.fEffect, index, value);
    } else {
      this.fVoiceTable.forEach(
        (voice) => voice.setParamValue(index, value)
      );
    }
    this.callInputParamHandler(path, this.getParamValue(path));
  }
  getParamValue(path) {
    const convolve = this.findConvolve(path);
    if (convolve) return convolve.current;
    const index = this.fPathTable[path];
    if (index === void 0) {
      this.warnUnknownPath(path, "returning 0");
      return 0;
    }
    if (this.fJSONEffect && _FaustPolyWebAudioDsp.findPath(this.fJSONEffect.ui, path) && this.fInstance.effectAPI) {
      return this.fInstance.effectAPI.getParamValue(this.fEffect, index);
    } else {
      return this.fVoiceTable[0].getParamValue(index);
    }
  }
  getMeta() {
    const o = this.fJSONDsp;
    const e = this.fJSONEffect;
    const r = { ...o };
    if (e) {
      r.ui = [
        {
          type: "tgroup",
          label: "Sequencer",
          items: [
            { type: "vgroup", label: "Instrument", items: o.ui },
            { type: "vgroup", label: "Effect", items: e.ui }
          ]
        }
      ];
    } else {
      r.ui = [
        {
          type: "tgroup",
          label: "Polyphonic",
          items: [{ type: "vgroup", label: "Voices", items: o.ui }]
        }
      ];
    }
    return r;
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.getMeta().ui;
  }
  getDescriptors() {
    return this.fDescriptor;
  }
  midiMessage(data) {
    if (!this.acceptMidiStatus(data[0])) return;
    const cmd = data[0] >> 4;
    const channel = data[0] & 15;
    const data1 = data[1];
    const data2 = data[2];
    if (cmd === 8 || cmd === 9 && data2 === 0)
      return this.keyOff(channel, data1, data2);
    else if (cmd === 9) return this.keyOn(channel, data1, data2);
    else super.midiMessage(data);
  }
  // Channel mode messages only end the voices started on their channel, as
  // in the C++ poly-dsp.h: All Notes Off releases them, All Sound Off mutes
  // them at once
  ctrlChange(channel, ctrl, value) {
    if (ctrl === 123) {
      this.channelNotesOff(channel, false);
    } else if (ctrl === 120) {
      this.channelNotesOff(channel, true);
    } else {
      super.ctrlChange(channel, ctrl, value);
    }
  }
  // An indexed loop: reachable from the audio thread, it must not allocate
  channelNotesOff(channel, hard) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "ctrlChange",
        data: [channel, hard ? 120 : 123, 0]
      });
    for (let i = 0; i < this.fVoiceTable.length; i++) {
      const voice = this.fVoiceTable[i];
      if (voice.fChannel === channel && voice.fCurNote !== FaustWebAudioDspVoice.kFreeVoice)
        voice.keyOff(hard);
    }
  }
  keyOn(channel, pitch, velocity) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "keyOn",
        data: [channel, pitch, velocity]
      });
    const voice = this.getFreeVoice();
    this.fVoiceTable[voice].fChannel = channel;
    this.fVoiceTable[voice].keyOn(
      pitch,
      velocity,
      this.fVoiceTable[voice].fCurNote == FaustWebAudioDspVoice.kLegatoVoice
    );
  }
  keyOff(channel, pitch, velocity) {
    if (this.fPlotHandler)
      this.fCachedEvents.push({
        type: "keyOff",
        data: [channel, pitch, velocity]
      });
    const voice = this.getPlayingVoice(channel, pitch);
    if (voice !== FaustWebAudioDspVoice.kNoVoice) {
      this.fVoiceTable[voice].keyOff();
    } else {
      debugLog("Playing pitch = %d not found\n", pitch);
    }
  }
  allNotesOff(hard = true) {
    this.fCachedEvents.push({ type: "ctrlChange", data: [0, 123, 0] });
    this.fVoiceTable.forEach((voice) => voice.keyOff(hard));
  }
  // Same count as dsp_voice_group::getNumActiveVoices() in the C++ poly-dsp.h.
  // An indexed loop: called after every block when a handler is set, it must
  // not allocate an iterator.
  getNumActiveVoices() {
    let count = 0;
    for (let i = 0; i < this.fVoiceTable.length; i++) {
      if (this.fVoiceTable[i].fCurNote !== FaustWebAudioDspVoice.kFreeVoice)
        count++;
    }
    return count;
  }
  /**
   * Call `handler` with the number of sounding voices after each block in
   * which it changed (see `getNumActiveVoices`). The AudioWorklet processor
   * uses it to keep its node's count up to date.
   */
  setActiveVoicesHandler(handler) {
    this.fActiveVoicesHandler = handler;
    this.fActiveVoices = this.getNumActiveVoices();
  }
  getActiveVoicesHandler() {
    return this.fActiveVoicesHandler;
  }
};

// src/FaustOfflineProcessor.ts
var FaustOfflineProcessor = class {
  constructor(instance, bufferSize) {
    this.fDSPCode = instance;
    this.fBufferSize = bufferSize;
    this.fInputs = new Array(this.fDSPCode.getNumInputs()).fill(null).map(() => new Float32Array(bufferSize));
    this.fOutputs = new Array(this.fDSPCode.getNumOutputs()).fill(null).map(() => new Float32Array(bufferSize));
  }
  // Public API
  getParameterDescriptors() {
    const params = [];
    const callback = (item) => {
      let param = null;
      const polyKeywords = [
        "/gate",
        "/freq",
        "/gain",
        "/key",
        "/vel",
        "/velocity"
      ];
      const isPolyReserved = "address" in item && !!polyKeywords.find((k) => item.address.endsWith(k));
      if (this.fDSPCode instanceof FaustMonoWebAudioDsp || !isPolyReserved) {
        if (item.type === "vslider" || item.type === "hslider" || item.type === "nentry") {
          param = {
            name: item.address,
            defaultValue: item.init || 0,
            minValue: item.min || 0,
            maxValue: item.max || 0
          };
        } else if (item.type === "button" || item.type === "checkbox") {
          param = {
            name: item.address,
            defaultValue: item.init || 0,
            minValue: 0,
            maxValue: 1
          };
        }
      }
      if (param) params.push(param);
    };
    FaustBaseWebAudioDsp.parseUI(this.fDSPCode.getUI(), callback);
    return params;
  }
  compute(input, output) {
    return this.fDSPCode.compute(input, output);
  }
  setOutputParamHandler(handler) {
    this.fDSPCode.setOutputParamHandler(handler);
  }
  getOutputParamHandler() {
    return this.fDSPCode.getOutputParamHandler();
  }
  callOutputParamHandler(path, value) {
    this.fDSPCode.callOutputParamHandler(path, value);
  }
  setInputParamHandler(handler) {
    this.fDSPCode.setInputParamHandler(handler);
  }
  getInputParamHandler() {
    return this.fDSPCode.getInputParamHandler();
  }
  callInputParamHandler(path, value) {
    this.fDSPCode.callInputParamHandler(path, value);
  }
  setComputeHandler(handler) {
    this.fDSPCode.setComputeHandler(handler);
  }
  getComputeHandler() {
    return this.fDSPCode.getComputeHandler();
  }
  setPlotHandler(handler) {
    this.fDSPCode.setPlotHandler(handler);
  }
  getPlotHandler() {
    return this.fDSPCode.getPlotHandler();
  }
  setNonFiniteHandler(handler) {
    this.fDSPCode.setNonFiniteHandler(handler);
  }
  getNonFiniteHandler() {
    return this.fDSPCode.getNonFiniteHandler();
  }
  getNumInputs() {
    return this.fDSPCode.getNumInputs();
  }
  getNumOutputs() {
    return this.fDSPCode.getNumOutputs();
  }
  metadata(handler) {
  }
  midiMessage(data) {
    this.fDSPCode.midiMessage(data);
  }
  setMidiChannel(channel) {
    this.fDSPCode.setMidiChannel(channel);
  }
  getMidiChannel() {
    return this.fDSPCode.getMidiChannel();
  }
  ctrlChange(chan, ctrl, value) {
    this.fDSPCode.ctrlChange(chan, ctrl, value);
  }
  pitchWheel(chan, value) {
    this.fDSPCode.pitchWheel(chan, value);
  }
  keyOn(channel, pitch, velocity) {
    this.fDSPCode.keyOn(channel, pitch, velocity);
  }
  keyOff(channel, pitch, velocity) {
    this.fDSPCode.keyOff(channel, pitch, velocity);
  }
  setParamValue(path, value) {
    this.fDSPCode.setParamValue(path, value);
  }
  getParamValue(path) {
    return this.fDSPCode.getParamValue(path);
  }
  getParams() {
    return this.fDSPCode.getParams();
  }
  getMeta() {
    return this.fDSPCode.getMeta();
  }
  getJSON() {
    return this.fDSPCode.getJSON();
  }
  getDescriptors() {
    return this.fDSPCode.getDescriptors();
  }
  getUI() {
    return this.fDSPCode.getUI();
  }
  init() {
    this.fDSPCode.init();
  }
  instanceInit() {
    this.fDSPCode.instanceInit();
  }
  instanceClear() {
    this.fDSPCode.instanceClear();
  }
  instanceConstants() {
    this.fDSPCode.instanceConstants();
  }
  instanceResetUserInterface() {
    this.fDSPCode.instanceResetUserInterface();
  }
  start() {
    this.fDSPCode.start();
  }
  stop() {
    this.fDSPCode.stop();
  }
  destroy() {
    this.fDSPCode.destroy();
  }
  get hasAccInput() {
    return this.fDSPCode.hasAccInput;
  }
  propagateAcc(accelerationIncludingGravity, invert = false) {
    this.fDSPCode.propagateAcc(accelerationIncludingGravity, invert);
  }
  get hasGyrInput() {
    return this.fDSPCode.hasGyrInput;
  }
  propagateGyr(event) {
    this.fDSPCode.propagateGyr(event);
  }
  startSensors() {
  }
  stopSensors() {
  }
  render(inputs = [], length = this.fBufferSize, onUpdate) {
    if (onUpdate !== null && typeof onUpdate === "object") {
      return this.renderTimed(inputs != null ? inputs : [], length, onUpdate);
    }
    return this.renderFloat(
      inputs != null ? inputs : [],
      length,
      onUpdate
    );
  }
  /** Whether the DSP computes in double: its frames are then `Float64Array`s. */
  get isDouble() {
    var _a, _b;
    const options = (_b = (_a = this.fDSPCode.getMeta()) == null ? void 0 : _a.compile_options) != null ? _b : "";
    return /(^|\s)-double(\s|$)/.test(options);
  }
  /**
   * The timed render: blocks of the buffer size, each cut at its events,
   * in the precision of the DSP.
   */
  renderTimed(inputs, length, options) {
    var _a, _b;
    if (!Number.isInteger(length) || length < 0)
      throw new RangeError(
        `render: length must be a whole number of frames, not ${length}`
      );
    const Sample = this.isDouble ? Float64Array : Float32Array;
    const numInputs = this.fDSPCode.getNumInputs();
    const numOutputs = this.fDSPCode.getNumOutputs();
    const size = this.fBufferSize;
    const outputs = Array.from(
      { length: numOutputs },
      () => new Sample(length)
    );
    const blockIn = Array.from(
      { length: numInputs },
      () => new Sample(size)
    );
    const blockOut = Array.from(
      { length: numOutputs },
      () => new Sample(size)
    );
    const events = this.timedEvents((_a = options.events) != null ? _a : [], length);
    let next = 0;
    this.fDSPCode.start();
    try {
      for (let l = 0; l < length; l += size) {
        const frames = Math.min(length - l, size);
        for (let i = 0; i < numInputs; i++) {
          const block = blockIn[i];
          const input = inputs[i];
          const end = input ? Math.min(input.length, l + size) : l;
          if (end > l) {
            block.set(input.subarray(l, end));
            block.fill(0, end - l);
          } else {
            block.fill(0);
          }
        }
        const due = [];
        while (next < events.length && events[next].frame < l + frames) {
          const event = events[next++];
          due.push({ frame: event.frame - l, apply: event.apply });
        }
        this.fDSPCode.compute(
          blockIn,
          blockOut,
          due.length ? due : void 0,
          frames
        );
        for (let i = 0; i < numOutputs; i++) {
          outputs[i].set(blockOut[i].subarray(0, frames), l);
        }
        (_b = options.onBlock) == null ? void 0 : _b.call(options, {
          start: l,
          frames,
          outputs: outputs.map((o) => o.subarray(l, l + frames))
        });
      }
    } finally {
      while (next < events.length) events[next++].apply();
      this.fDSPCode.stop();
    }
    return outputs;
  }
  /** The events as closures on whole frames within `[0, length]`, in time order. */
  timedEvents(events, length) {
    return events.map((event, order) => {
      if (!Number.isFinite(event.frame))
        throw new RangeError(
          `render: an event frame must be a finite number, not ${event.frame}`
        );
      const frame = Math.min(
        Math.max(Math.round(event.frame), 0),
        length
      );
      const apply = "apply" in event ? event.apply : () => this.setParamValue(event.path, event.value);
      return { frame, order, apply };
    }).sort((a, b) => a.frame - b.frame || a.order - b.order);
  }
  /** The render of Float32Array frames, unchanged from earlier versions. */
  renderFloat(inputs, length, onUpdate) {
    let l = 0;
    const outputs = new Array(this.fDSPCode.getNumOutputs()).fill(null).map(() => new Float32Array(length));
    this.fDSPCode.start();
    while (l < length) {
      const sliceLength = Math.min(length - l, this.fBufferSize);
      for (let i = 0; i < this.fDSPCode.getNumInputs(); i++) {
        let input;
        if (inputs[i]) {
          if (inputs[i].length <= l) {
            input = new Float32Array(sliceLength);
          } else if (inputs[i].length > l + sliceLength) {
            input = inputs[i].subarray(l, l + sliceLength);
          } else {
            input = inputs[i].subarray(l, inputs[i].length);
          }
        } else {
          input = new Float32Array(sliceLength);
        }
        this.fInputs[i] = input;
      }
      this.fDSPCode.compute(this.fInputs, this.fOutputs);
      for (let i = 0; i < this.fDSPCode.getNumOutputs(); i++) {
        const output = this.fOutputs[i];
        if (sliceLength < this.fBufferSize) {
          outputs[i].set(output.subarray(0, sliceLength), l);
        } else {
          outputs[i].set(output, l);
        }
      }
      l += sliceLength;
      onUpdate == null ? void 0 : onUpdate(l);
    }
    this.fDSPCode.stop();
    return outputs;
  }
};
var FaustMonoOfflineProcessor = class extends FaustOfflineProcessor {
};
var FaustPolyOfflineProcessor = class extends FaustOfflineProcessor {
  keyOn(channel, pitch, velocity) {
    this.fDSPCode.keyOn(channel, pitch, velocity);
  }
  keyOff(channel, pitch, velocity) {
    this.fDSPCode.keyOff(channel, pitch, velocity);
  }
  allNotesOff(hard) {
    this.fDSPCode.allNotesOff(hard);
  }
  // The DSP renders on this thread: the count is always current
  getNumActiveVoices() {
    return this.fDSPCode.getNumActiveVoices();
  }
};
var FaustOfflineProcessor_default = FaustOfflineProcessor;

// src/FaustSvgDiagrams.ts
var FaustSvgDiagrams = class _FaustSvgDiagrams {
  constructor(compiler) {
    this.compiler = compiler;
  }
  from(name, code, args) {
    const fs = this.compiler.fs();
    try {
      const files2 = fs.readdir(`/${name}-svg/`);
      files2.filter((file) => file !== "." && file !== "..").forEach((file) => fs.unlink(`/${name}-svg/${file}`));
    } catch {
    }
    const success = this.compiler.generateAuxFiles(
      name,
      code,
      `-lang wasm -o binary -svg ${args}`
    );
    if (!success) throw new Error(this.compiler.getErrorMessage());
    const svgs = {};
    const files = fs.readdir(`/${name}-svg/`);
    files.filter((file) => file !== "." && file !== "..").forEach(
      (file) => svgs[file] = fs.readFile(`/${name}-svg/${file}`, {
        encoding: "utf8"
      })
    );
    return svgs;
  }
  /**
   * Shows a diagram of a set produced by {@link from} in a container of the page, and follows
   * its links to the other diagrams of the set. With a steppable set (`-sst <n>` in the args
   * of `from`), the diagram's own player is started: values on the wires, stepping, table;
   * its links name the use of the target diagram, which is shown at the current sample.
   * Browser only.
   *
   * @param container - the element the diagram replaces the content of
   * @param svgs - the diagrams, as returned by {@link from}
   * @param options - which file, use and sample to show, and a callback
   * @returns the shown `<svg>` element
   */
  static display(container, svgs, options = {}) {
    var _a;
    const file = options.file || "process.svg";
    const text = svgs[file];
    if (text === void 0) throw new Error(`No diagram named ${file}`);
    container.innerHTML = text.replace(/^<\?xml[^>]*\?>\s*/, "");
    const svg = container.querySelector("svg");
    if (!svg) throw new Error(`${file} holds no <svg> element`);
    const show = (target) => _FaustSvgDiagrams.display(container, svgs, {
      ...options,
      ...target
    });
    const player = svg.querySelector("script.faust-svg-step");
    if (player) {
      const scope = globalThis;
      if (!scope.FaustSvgStep) new Function(player.textContent || "")();
      scope.FaustSvgStep(svg, {
        use: options.use,
        n: options.n,
        onNavigate: show
      });
    } else {
      for (const a of Array.from(svg.querySelectorAll("a"))) {
        a.addEventListener("click", (e) => {
          e.preventDefault();
          const href = a.getAttributeNS(
            "http://www.w3.org/1999/xlink",
            "href"
          ) || a.getAttribute("href") || "";
          show({ file: href.split("#")[0] });
        });
      }
    }
    (_a = options.onShow) == null ? void 0 : _a.call(options, svg, file);
    return svg;
  }
};
var FaustSvgDiagrams_default = FaustSvgDiagrams;

// src/FaustCmajor.ts
var FaustCmajor = class {
  constructor(compiler) {
    this.fCompiler = compiler;
  }
  compile(name, code, args) {
    const fs = this.fCompiler.fs();
    const success = this.fCompiler.generateAuxFiles(
      name,
      code,
      `-lang cmajor-hybrid -cn ${name} -o ${name}.cmajor`
    );
    return success ? fs.readFile(`${name}.cmajor`, { encoding: "utf8" }) : "";
  }
};
var FaustCmajor_default = FaustCmajor;

// src/LibFaust.ts
var LibFaust = class {
  constructor(module) {
    this.fModule = module;
    this.fCompiler = new module.libFaustWasm();
    this.fFileSystem = this.fModule.FS;
  }
  module() {
    return this.fModule;
  }
  fs() {
    return this.fFileSystem;
  }
  version() {
    return this.fCompiler.version();
  }
  createDSPFactory(name, code, args, useInternalMemory) {
    return this.fCompiler.createDSPFactory(
      name,
      code,
      args,
      useInternalMemory
    );
  }
  deleteDSPFactory(cFactory) {
    return this.fCompiler.deleteDSPFactory(cFactory);
  }
  expandDSP(name, code, args) {
    return this.fCompiler.expandDSP(name, code, args);
  }
  generateAuxFiles(name, code, args) {
    return this.fCompiler.generateAuxFiles(name, code, args);
  }
  deleteAllDSPFactories() {
    return this.fCompiler.deleteAllDSPFactories();
  }
  getErrorAfterException() {
    return this.fCompiler.getErrorAfterException();
  }
  cleanupAfterException() {
    return this.fCompiler.cleanupAfterException();
  }
  getInfos(what) {
    return this.fCompiler.getInfos(what);
  }
  toString() {
    return `LibFaust module: ${this.fModule}, compiler: ${this.fCompiler}`;
  }
};
var LibFaust_default = LibFaust;

// src/WavEncoder.ts
var WavEncoder = class {
  static encode(audioBuffer, options) {
    var _a;
    const numberOfChannels = audioBuffer.length;
    const length = audioBuffer[0].length;
    const { shared, float } = options;
    const bitDepth = float ? 32 : ((_a = options.bitDepth) != null ? _a : 0) | 0 || 16;
    const byteDepth = bitDepth >> 3;
    const byteLength = length * numberOfChannels * byteDepth;
    const AB = shared ? globalThis.SharedArrayBuffer || globalThis.ArrayBuffer : globalThis.ArrayBuffer;
    const ab = new AB((44 + byteLength) * Uint8Array.BYTES_PER_ELEMENT);
    const dataView = new DataView(ab);
    const writer = new Writer(dataView);
    const format = {
      formatId: float ? 3 : 1,
      float: !!float,
      numberOfChannels,
      sampleRate: options.sampleRate,
      symmetric: !!options.symmetric,
      length,
      bitDepth,
      byteDepth
    };
    this.writeHeader(writer, format);
    this.writeData(writer, audioBuffer, format);
    return ab;
  }
  static writeHeader(writer, format) {
    const {
      formatId,
      sampleRate,
      bitDepth,
      numberOfChannels,
      length,
      byteDepth
    } = format;
    writer.string("RIFF");
    writer.uint32(writer.dataView.byteLength - 8);
    writer.string("WAVE");
    writer.string("fmt ");
    writer.uint32(16);
    writer.uint16(formatId);
    writer.uint16(numberOfChannels);
    writer.uint32(sampleRate);
    writer.uint32(sampleRate * numberOfChannels * byteDepth);
    writer.uint16(numberOfChannels * byteDepth);
    writer.uint16(bitDepth);
    writer.string("data");
    writer.uint32(length * numberOfChannels * byteDepth);
    return writer.pos;
  }
  static writeData(writer, audioBuffer, format) {
    const { bitDepth, float, length, numberOfChannels, symmetric } = format;
    if (bitDepth === 32 && float) {
      const { dataView, pos } = writer;
      const ab = dataView.buffer;
      const f32View = new Float32Array(ab, pos);
      if (numberOfChannels === 1) {
        f32View.set(audioBuffer[0]);
        return;
      }
      for (let ch = 0; ch < numberOfChannels; ch++) {
        const channel = audioBuffer[ch];
        for (let i = 0; i < length; i++) {
          f32View[i * numberOfChannels + ch] = channel[i];
        }
      }
      return;
    }
    const encoderOption = float ? "f" : symmetric ? "s" : "";
    const methodName = "pcm" + bitDepth + encoderOption;
    if (!writer[methodName]) {
      throw new TypeError("Not supported bit depth: " + bitDepth);
    }
    const write = writer[methodName].bind(
      writer
    );
    for (let i = 0; i < length; i++) {
      for (let j = 0; j < numberOfChannels; j++) {
        write(audioBuffer[j][i]);
      }
    }
  }
};
var Writer = class {
  constructor(dataView) {
    this.pos = 0;
    this.dataView = dataView;
  }
  int16(value) {
    this.dataView.setInt16(this.pos, value, true);
    this.pos += 2;
  }
  uint16(value) {
    this.dataView.setUint16(this.pos, value, true);
    this.pos += 2;
  }
  uint32(value) {
    this.dataView.setUint32(this.pos, value, true);
    this.pos += 4;
  }
  string(value) {
    for (let i = 0, imax = value.length; i < imax; i++) {
      this.dataView.setUint8(this.pos++, value.charCodeAt(i));
    }
  }
  pcm8(valueIn) {
    let value = valueIn;
    value = Math.max(-1, Math.min(value, 1));
    value = (value * 0.5 + 0.5) * 255;
    value = Math.round(value) | 0;
    this.dataView.setUint8(
      this.pos,
      value
      /* , true*/
    );
    this.pos += 1;
  }
  pcm8s(valueIn) {
    let value = valueIn;
    value = Math.round(value * 128) + 128;
    value = Math.max(0, Math.min(value, 255));
    this.dataView.setUint8(
      this.pos,
      value
      /* , true*/
    );
    this.pos += 1;
  }
  pcm16(valueIn) {
    let value = valueIn;
    value = Math.max(-1, Math.min(value, 1));
    value = value < 0 ? value * 32768 : value * 32767;
    value = Math.round(value) | 0;
    this.dataView.setInt16(this.pos, value, true);
    this.pos += 2;
  }
  pcm16s(valueIn) {
    let value = valueIn;
    value = Math.round(value * 32768);
    value = Math.max(-32768, Math.min(value, 32767));
    this.dataView.setInt16(this.pos, value, true);
    this.pos += 2;
  }
  pcm24(valueIn) {
    let value = valueIn;
    value = Math.max(-1, Math.min(value, 1));
    value = value < 0 ? 16777216 + value * 8388608 : value * 8388607;
    value = Math.round(value) | 0;
    const x0 = value >> 0 & 255;
    const x1 = value >> 8 & 255;
    const x2 = value >> 16 & 255;
    this.dataView.setUint8(this.pos + 0, x0);
    this.dataView.setUint8(this.pos + 1, x1);
    this.dataView.setUint8(this.pos + 2, x2);
    this.pos += 3;
  }
  pcm24s(valueIn) {
    let value = valueIn;
    value = Math.round(value * 8388608);
    value = Math.max(-8388608, Math.min(value, 8388607));
    const x0 = value >> 0 & 255;
    const x1 = value >> 8 & 255;
    const x2 = value >> 16 & 255;
    this.dataView.setUint8(this.pos + 0, x0);
    this.dataView.setUint8(this.pos + 1, x1);
    this.dataView.setUint8(this.pos + 2, x2);
    this.pos += 3;
  }
  pcm32(valueIn) {
    let value = valueIn;
    value = Math.max(-1, Math.min(value, 1));
    value = value < 0 ? value * 2147483648 : value * 2147483647;
    value = Math.round(value) | 0;
    this.dataView.setInt32(this.pos, value, true);
    this.pos += 4;
  }
  pcm32s(valueIn) {
    let value = valueIn;
    value = Math.round(value * 2147483648);
    value = Math.max(-2147483648, Math.min(value, 2147483647));
    this.dataView.setInt32(this.pos, value, true);
    this.pos += 4;
  }
  pcm32f(value) {
    this.dataView.setFloat32(this.pos, value, true);
    this.pos += 4;
  }
};
var WavEncoder_default = WavEncoder;

// src/WavDecoder.ts
var WavDecoder = class {
  // ArrayBufferLike, not ArrayBuffer: DataView takes either, and
  // WavEncoder.encode returns a SharedArrayBuffer under its `shared`
  // option -- so the encode/decode round trip, which is what
  // faust2sndfile -in does, could not type-check.
  static decode(buffer, options) {
    const dataView = new DataView(buffer);
    const reader = new Reader(dataView);
    if (reader.string(4) !== "RIFF") {
      throw new TypeError("Invalid WAV file");
    }
    reader.uint32();
    if (reader.string(4) !== "WAVE") {
      throw new TypeError("Invalid WAV file");
    }
    let format = null;
    let audioData = null;
    do {
      const chunkType = reader.string(4);
      const chunkSize = reader.uint32();
      if (chunkType === "fmt ") {
        format = this.decodeFormat(reader, chunkSize);
      } else if (chunkType === "data") {
        audioData = this.decodeData(
          reader,
          chunkSize,
          format,
          options || {}
        );
      } else {
        reader.skip(chunkSize);
      }
    } while (audioData === null);
    return audioData;
  }
  static decodeFormat(reader, chunkSize) {
    const formats = {
      1: "lpcm",
      3: "lpcm"
    };
    const formatId = reader.uint16();
    if (!Object.prototype.hasOwnProperty.call(formats, formatId)) {
      throw new TypeError(
        "Unsupported format in WAV file: 0x" + formatId.toString(16)
      );
    }
    const format = {
      formatId,
      float: formatId === 3,
      numberOfChannels: reader.uint16(),
      sampleRate: reader.uint32(),
      byteRate: reader.uint32(),
      blockSize: reader.uint16(),
      bitDepth: reader.uint16()
    };
    reader.skip(chunkSize - 16);
    return format;
  }
  static decodeData(reader, chunkSizeIn, format, options) {
    const chunkSize = Math.min(chunkSizeIn, reader.remain());
    const length = Math.floor(chunkSize / format.blockSize);
    const numberOfChannels = format.numberOfChannels;
    const sampleRate = format.sampleRate;
    const channelData = new Array(numberOfChannels);
    for (let ch = 0; ch < numberOfChannels; ch++) {
      const AB = options.shared ? globalThis.SharedArrayBuffer || globalThis.ArrayBuffer : globalThis.ArrayBuffer;
      const ab = new AB(length * Float32Array.BYTES_PER_ELEMENT);
      channelData[ch] = new Float32Array(ab);
    }
    this.readPCM(reader, channelData, length, format, options);
    return {
      numberOfChannels,
      length,
      sampleRate,
      channelData
    };
  }
  static readPCM(reader, channelData, length, format, options) {
    const bitDepth = format.bitDepth;
    const decoderOption = format.float ? "f" : options.symmetric ? "s" : "";
    const methodName = "pcm" + bitDepth + decoderOption;
    if (!reader[methodName]) {
      throw new TypeError("Not supported bit depth: " + format.bitDepth);
    }
    const read = reader[methodName].bind(reader);
    const numberOfChannels = format.numberOfChannels;
    for (let i = 0; i < length; i++) {
      for (let ch = 0; ch < numberOfChannels; ch++) {
        channelData[ch][i] = read();
      }
    }
  }
};
var Reader = class {
  constructor(dataView) {
    this.pos = 0;
    this.dataView = dataView;
  }
  remain() {
    return this.dataView.byteLength - this.pos;
  }
  skip(n) {
    this.pos += n;
  }
  uint8() {
    const data = this.dataView.getUint8(this.pos);
    this.pos += 1;
    return data;
  }
  int16() {
    const data = this.dataView.getInt16(this.pos, true);
    this.pos += 2;
    return data;
  }
  uint16() {
    const data = this.dataView.getUint16(this.pos, true);
    this.pos += 2;
    return data;
  }
  uint32() {
    const data = this.dataView.getUint32(this.pos, true);
    this.pos += 4;
    return data;
  }
  string(n) {
    let data = "";
    for (let i = 0; i < n; i++) {
      data += String.fromCharCode(this.uint8());
    }
    return data;
  }
  pcm8() {
    const data = this.dataView.getUint8(this.pos) - 128;
    this.pos += 1;
    return data < 0 ? data / 128 : data / 127;
  }
  pcm8s() {
    const data = this.dataView.getUint8(this.pos) - 127.5;
    this.pos += 1;
    return data / 127.5;
  }
  pcm16() {
    const data = this.dataView.getInt16(this.pos, true);
    this.pos += 2;
    return data < 0 ? data / 32768 : data / 32767;
  }
  pcm16s() {
    const data = this.dataView.getInt16(this.pos, true);
    this.pos += 2;
    return data / 32768;
  }
  pcm24() {
    const x0 = this.dataView.getUint8(this.pos + 0);
    const x1 = this.dataView.getUint8(this.pos + 1);
    const x2 = this.dataView.getUint8(this.pos + 2);
    const xx = x0 + (x1 << 8) + (x2 << 16);
    const data = xx >= 8388608 ? xx - 16777216 : xx;
    this.pos += 3;
    return data < 0 ? data / 8388608 : data / 8388607;
  }
  pcm24s() {
    const x0 = this.dataView.getUint8(this.pos + 0);
    const x1 = this.dataView.getUint8(this.pos + 1);
    const x2 = this.dataView.getUint8(this.pos + 2);
    const xx = x0 + (x1 << 8) + (x2 << 16);
    const data = xx >= 8388608 ? xx - 16777216 : xx;
    this.pos += 3;
    return data / 8388608;
  }
  pcm32() {
    const data = this.dataView.getInt32(this.pos, true);
    this.pos += 4;
    return data < 0 ? data / 2147483648 : data / 2147483647;
  }
  pcm32s() {
    const data = this.dataView.getInt32(this.pos, true);
    this.pos += 4;
    return data / 2147483648;
  }
  pcm32f() {
    const data = this.dataView.getFloat32(this.pos, true);
    this.pos += 4;
    return data;
  }
  pcm64f() {
    const data = this.dataView.getFloat64(this.pos, true);
    this.pos += 8;
    return data;
  }
};
var WavDecoder_default = WavDecoder;

// src/SoundfileReader.ts
var SoundfileReader = class {
  /**
   * Set fallback base URLs used to resolve soundfile paths.
   *
   * In Node or other non-browser runtimes, `location` may be undefined;
   * in that case this returns an empty list to avoid resolution errors.
   */
  static get fallbackPaths() {
    const loc = typeof location !== "undefined" ? location : null;
    const href = loc == null ? void 0 : loc.href;
    const origin = loc == null ? void 0 : loc.origin;
    const parent = href ? this.getParentUrl(href) : null;
    return [href, parent, origin].filter(
      (value) => typeof value === "string" && value.length > 0
    );
  }
  /**
   * Extract the parent URL from an URL.
   * @param url : the URL
   * @returns : the parent URL
   */
  static getParentUrl(url) {
    return url.substring(0, url.lastIndexOf("/") + 1);
  }
  /**
   * Convert an audio buffer to audio data.
   *
   * @param audioBuffer : the audio buffer to convert
   * @returns : the audio data
   */
  static toAudioData(audioBuffer) {
    const { sampleRate, numberOfChannels } = audioBuffer;
    return {
      sampleRate,
      audioBuffer: new Array(numberOfChannels).fill(null).map((v, i) => audioBuffer.getChannelData(i))
    };
  }
  static isWaveFile(buffer) {
    if (buffer.byteLength < 12) return false;
    const reader = new DataView(buffer);
    const riff = reader.getUint8(0) === 82 && reader.getUint8(1) === 73 && reader.getUint8(2) === 70 && reader.getUint8(3) === 70;
    const wave = reader.getUint8(8) === 87 && reader.getUint8(9) === 65 && reader.getUint8(10) === 86 && reader.getUint8(11) === 69;
    return riff && wave;
  }
  static decodeWaveFile(buffer) {
    const decoded = WavDecoder_default.decode(buffer);
    return {
      sampleRate: decoded.sampleRate,
      audioBuffer: decoded.channelData
    };
  }
  /**
   * Extract the URLs from the metadata.
   *
   * @param dspMeta : the metadata
   * @returns : the URLs
   */
  static findSoundfilesFromMeta(dspMeta) {
    const soundfiles = {};
    const callback = (item) => {
      if (item.type === "soundfile" || item.type === "convolve") {
        const urls = FaustBaseWebAudioDsp.splitSoundfileNames(item.url);
        urls.filter((url) => url.trim().length > 0).forEach(
          (url) => soundfiles[url] = null
        );
      }
    };
    FaustBaseWebAudioDsp.parseUI(dspMeta.ui, callback);
    return soundfiles;
  }
  /**
   * Fetch the soundfile.
   *
   * @param url : the url of the soundfile
   * @param audioCtx : the audio context
   * @returns : the audio data
   */
  static async fetchSoundfile(url, audioCtx) {
    console.log(`Loading sound file from ${url}`);
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(
        `Failed to load sound file from ${url}: ${response.statusText}`
      );
    const arrayBuffer = await response.arrayBuffer();
    if (this.isWaveFile(arrayBuffer)) {
      try {
        return this.decodeWaveFile(arrayBuffer);
      } catch (error) {
        console.error(error);
      }
    }
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    return this.toAudioData(audioBuffer);
  }
  /**
   * Load the soundfile.
   *
   * @param filename : the filename
   * @param metaUrls : the metadata URLs
   * @param soundfiles : the soundfiles
   * @param audioCtx : the audio context
   */
  static async loadSoundfile(filename, metaUrls, soundfiles, audioCtx) {
    if (soundfiles == null ? void 0 : soundfiles[filename]) return;
    const urlsToCheck = [
      filename,
      ...[...metaUrls, ...this.fallbackPaths].map(
        (path) => new URL(filename, path.endsWith("/") ? path : `${path}/`).href
      )
    ];
    let lastError = null;
    for (const url of urlsToCheck) {
      try {
        soundfiles[filename] = await this.fetchSoundfile(
          url,
          audioCtx
        );
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(
      `Failed to load sound file ${filename}, all check failed. Last error: ${String(lastError)}`
    );
  }
  /**
   * Load the soundfiles, public API.
   *
   * @param dspMeta : the metadata
   * @param soundfilesIn : the soundfiles
   * @param audioCtx : the audio context
   * @returns : the soundfiles
   */
  static async loadSoundfiles(dspMeta, soundfilesIn, audioCtx) {
    const metaUrls = FaustBaseWebAudioDsp.extractUrlsFromMeta(dspMeta);
    const soundfiles = this.findSoundfilesFromMeta(dspMeta);
    for (const id in soundfiles) {
      if (soundfilesIn == null ? void 0 : soundfilesIn[id]) {
        soundfiles[id] = soundfilesIn[id];
        continue;
      }
      try {
        await this.loadSoundfile(id, metaUrls, soundfiles, audioCtx);
      } catch (error) {
        console.error(error);
      }
    }
    return soundfiles;
  }
};
var SoundfileReader_default = SoundfileReader;

// src/FaustAudioWorkletCommunicator.ts
var FaustAudioWorkletCommunicator = class {
  constructor(port) {
    this.port = port;
    this.supportSharedArrayBuffer = !!globalThis.SharedArrayBuffer;
    this.byteLength = 4 * Uint8Array.BYTES_PER_ELEMENT + 3 * Float32Array.BYTES_PER_ELEMENT + 3 * Float32Array.BYTES_PER_ELEMENT;
  }
  initializeBuffer(ab) {
    let ptr = 0;
    this.uin8Invert = new Uint8ClampedArray(ab, ptr, 1);
    ptr += Uint8ClampedArray.BYTES_PER_ELEMENT;
    this.uin8NewAccData = new Uint8ClampedArray(ab, ptr, 1);
    ptr += Uint8ClampedArray.BYTES_PER_ELEMENT;
    this.uin8NewGyrData = new Uint8ClampedArray(ab, ptr, 1);
    ptr += Uint8ClampedArray.BYTES_PER_ELEMENT;
    ptr += Uint8ClampedArray.BYTES_PER_ELEMENT;
    this.f32Acc = new Float32Array(ab, ptr, 3);
    ptr += 3 * Float32Array.BYTES_PER_ELEMENT;
    this.f32Gyr = new Float32Array(ab, ptr, 3);
    ptr += 3 * Float32Array.BYTES_PER_ELEMENT;
  }
  setNewAccDataAvailable(value) {
    if (!this.uin8NewAccData) return;
    this.uin8NewAccData[0] = +value;
  }
  getNewAccDataAvailable() {
    var _a;
    return !!((_a = this.uin8NewAccData) == null ? void 0 : _a[0]);
  }
  setNewGyrDataAvailable(value) {
    if (!this.uin8NewGyrData) return;
    this.uin8NewGyrData[0] = +value;
  }
  getNewGyrDataAvailable() {
    var _a;
    return !!((_a = this.uin8NewGyrData) == null ? void 0 : _a[0]);
  }
  setAcc({ x, y, z }, invert = false) {
    if (!this.supportSharedArrayBuffer) {
      const e = { type: "acc", data: { x, y, z }, invert };
      this.port.postMessage(e);
    }
    if (!this.uin8NewAccData) return;
    this.uin8Invert[0] = +invert;
    this.f32Acc[0] = x;
    this.f32Acc[1] = y;
    this.f32Acc[2] = z;
    this.uin8NewAccData[0] = 1;
  }
  getAcc() {
    if (!this.uin8NewAccData) return;
    const invert = !!this.uin8Invert[0];
    const [x, y, z] = this.f32Acc;
    return { x, y, z, invert };
  }
  setGyr({
    alpha,
    beta,
    gamma
  }) {
    if (!this.supportSharedArrayBuffer) {
      const e = { type: "gyr", data: { alpha, beta, gamma } };
      this.port.postMessage(e);
    }
    if (!this.uin8NewGyrData) return;
    this.f32Gyr[0] = alpha;
    this.f32Gyr[1] = beta;
    this.f32Gyr[2] = gamma;
    this.uin8NewGyrData[0] = 1;
  }
  getGyr() {
    if (!this.uin8NewGyrData) return;
    const [alpha, beta, gamma] = this.f32Gyr;
    return { alpha, beta, gamma };
  }
};
var FaustAudioWorkletNodeCommunicator = class extends FaustAudioWorkletCommunicator {
  constructor(port) {
    super(port);
    if (this.supportSharedArrayBuffer) {
      const sab = new SharedArrayBuffer(this.byteLength);
      this.initializeBuffer(sab);
      this.port.postMessage({ type: "initSab", sab });
    } else {
      const ab = new ArrayBuffer(this.byteLength);
      this.initializeBuffer(ab);
    }
  }
};
var FaustAudioWorkletProcessorCommunicator = class extends FaustAudioWorkletCommunicator {
  constructor(port) {
    super(port);
    if (this.supportSharedArrayBuffer) {
      this.port.addEventListener("message", (event) => {
        const { data } = event;
        if (data.type === "initSab") {
          this.initializeBuffer(data.sab);
        }
      });
    } else {
      const ab = new ArrayBuffer(this.byteLength);
      this.initializeBuffer(ab);
      this.port.addEventListener("message", (event) => {
        const msg = event.data;
        switch (msg.type) {
          // Sensors messages
          case "acc": {
            this.setAcc(msg.data, msg.invert);
            break;
          }
          case "gyr": {
            this.setGyr(msg.data);
            break;
          }
          default:
            break;
        }
      });
    }
  }
};

// src/FaustAudioWorkletNode.ts
var _hasAccInput, _hasGyrInput;
var FaustAudioWorkletNode = class extends (globalThis.AudioWorkletNode || null) {
  constructor(context, name, factory, options = {}) {
    const JSONObj = JSON.parse(factory.json);
    super(context, name, {
      numberOfInputs: JSONObj.inputs > 0 ? 1 : 0,
      numberOfOutputs: JSONObj.outputs > 0 ? 1 : 0,
      channelCount: Math.max(1, JSONObj.inputs),
      outputChannelCount: [JSONObj.outputs],
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
      processorOptions: options.processorOptions,
      ...options
    });
    /** Received MIDI channel, as last sent to the processor. */
    this.fMidiChannel = 0;
    /**
     * Values the DSP was given on the audio thread -- by a sensor mapping or
     * a MIDI controller -- after the node last wrote the same parameter.
     * Those writes do not touch the `AudioParam`, so `getParamValue` answers
     * from here first. A write of the node clears its entry.
     *
     * Last write wins in the order the node learns of them: a sensor write
     * the processor applied just before a `setParamValue` it had not yet
     * received, but reported after that call, is taken as the newer one
     * until the next write of either.
     */
    this.fAudioThreadValues = {};
    /**
     * The node's own writes, for a node of a shared processor module: its
     * processors declare no AudioParam for the program's controls (see
     * `src/worklet/sharedProcessor.ts`),
     * so `getParamValue` answers from here what it otherwise reads from the
     * `AudioParam`, starting from each control's `init`. Null for a generated
     * processor.
     */
    this.fParamValues = null;
    __privateAdd(this, _hasAccInput, false);
    __privateAdd(this, _hasGyrInput, false);
    this.handleMessageAux = (e) => {
      var _a;
      if (e.data.type === "out-param" && this.fOutputHandler) {
        this.fOutputHandler(e.data.path, e.data.value);
      } else if (e.data.type === "in-param") {
        if (e.data.fromNode === false)
          this.fAudioThreadValues[e.data.path] = e.data.value;
        (_a = this.fInputHandler) == null ? void 0 : _a.call(this, e.data.path, e.data.value);
      } else if (e.data.type === "plot" && this.fPlotHandler) {
        this.fPlotHandler(e.data.value, e.data.index, e.data.events);
      } else if (e.data.type === "nonfinite" && this.fNonFiniteHandler) {
        this.fNonFiniteHandler();
      }
    };
    // Accelerometer and gyroscope handlers
    this.handleDeviceMotion = ({
      accelerationIncludingGravity
    }) => {
      const isAndroid = /Android/i.test(navigator.userAgent);
      if (!accelerationIncludingGravity) return;
      const { x, y, z } = accelerationIncludingGravity;
      this.propagateAcc({ x, y, z }, isAndroid);
    };
    this.handleDeviceOrientation = ({
      alpha,
      beta,
      gamma
    }) => {
      this.propagateGyr({ alpha, beta, gamma });
    };
    this.fJSONDsp = JSONObj;
    this.fJSON = factory.json;
    this.fMidiChannel = FaustBaseWebAudioDsp.parseMidiChannel(
      this.fJSONDsp.meta
    );
    this.fOutputHandler = null;
    this.fInputHandler = null;
    this.fComputeHandler = null;
    this.fPlotHandler = null;
    this.fNonFiniteHandler = null;
    this.fDescriptor = [];
    this.fParamAliases = {};
    if (options.sharedProcessor) this.fParamValues = {};
    this.fInputsItems = [];
    this.fUICallback = (item) => {
      if (item.type === "vslider" || item.type === "hslider" || item.type === "button" || item.type === "checkbox" || item.type === "nentry") {
        this.fInputsItems.push(item.address);
        this.fDescriptor.push(item);
        if (this.fParamValues)
          this.fParamValues[item.address] = item.init || 0;
        const registerAlias = (alias) => {
          if (!this.fParamAliases[alias]) {
            this.fParamAliases[alias] = item.address;
          }
        };
        registerAlias(item.shortname);
        registerAlias(item.label);
        if (!item.meta) return;
        item.meta.forEach((meta) => {
          const { acc, gyr } = meta;
          if (acc) __privateSet(this, _hasAccInput, true);
          if (gyr) __privateSet(this, _hasGyrInput, true);
        });
      }
    };
    FaustBaseWebAudioDsp.parseUI(this.fJSONDsp.ui, this.fUICallback);
    this.fCommunicator = new FaustAudioWorkletNodeCommunicator(this.port);
    this.port.addEventListener("message", this.handleMessageAux);
    this.port.start();
  }
  // Public API
  /** Setup accelerometer and gyroscope handlers */
  async startSensors() {
    if (this.hasAccInput) {
      if (window.DeviceMotionEvent) {
        window.addEventListener(
          "devicemotion",
          this.handleDeviceMotion,
          true
        );
      } else {
        console.log("Cannot set the accelerometer handler.");
      }
    }
    if (this.hasGyrInput) {
      if (window.DeviceMotionEvent) {
        window.addEventListener(
          "deviceorientation",
          this.handleDeviceOrientation,
          true
        );
      } else {
        console.log("Cannot set the gyroscope handler.");
      }
    }
  }
  stopSensors() {
    if (this.hasAccInput) {
      window.removeEventListener(
        "devicemotion",
        this.handleDeviceMotion,
        true
      );
    }
    if (this.hasGyrInput) {
      window.removeEventListener(
        "deviceorientation",
        this.handleDeviceOrientation,
        true
      );
    }
  }
  setOutputParamHandler(handler) {
    this.fOutputHandler = handler;
  }
  getOutputParamHandler() {
    return this.fOutputHandler;
  }
  callOutputParamHandler(path, value) {
    if (this.fOutputHandler) {
      this.fOutputHandler(path, value);
    }
  }
  setInputParamHandler(handler) {
    this.fInputHandler = handler;
  }
  getInputParamHandler() {
    return this.fInputHandler;
  }
  callInputParamHandler(path, value) {
    if (this.fInputHandler) {
      this.fInputHandler(path, value);
    }
  }
  setComputeHandler(handler) {
    this.fComputeHandler = handler;
  }
  getComputeHandler() {
    return this.fComputeHandler;
  }
  setPlotHandler(handler) {
    this.fPlotHandler = handler;
    if (this.fPlotHandler) {
      this.port.postMessage({ type: "setPlotHandler", data: true });
    } else {
      this.port.postMessage({ type: "setPlotHandler", data: false });
    }
  }
  getPlotHandler() {
    return this.fPlotHandler;
  }
  setNonFiniteHandler(handler) {
    this.fNonFiniteHandler = handler;
    this.port.postMessage({
      type: "setNonFiniteHandler",
      data: !!this.fNonFiniteHandler
    });
  }
  getNonFiniteHandler() {
    return this.fNonFiniteHandler;
  }
  setupWamEventHandler() {
    this.port.postMessage({ type: "setupWamEventHandler" });
  }
  getNumInputs() {
    return this.fJSONDsp.inputs;
  }
  getNumOutputs() {
    return this.fJSONDsp.outputs;
  }
  // Implemented in subclasses
  compute(inputs, outputs) {
    return false;
  }
  metadata(handler) {
    if (this.fJSONDsp.meta) {
      this.fJSONDsp.meta.forEach(
        (meta) => handler(Object.keys(meta)[0], meta[Object.keys(meta)[0]])
      );
    }
  }
  /**
   * `time` is in AudioContext seconds, the clock `AudioParam` methods take.
   *
   * With a time, the processor holds the message until the block containing
   * that instant and applies it on the exact sample. Without one, it is
   * applied on arrival.
   *
   * A time already in the past is late, not rejected: the message happens at
   * the top of the next block. `setParamValue` is the exception -- it also
   * writes an `AudioParam`, and `setValueAtTime` throws on a negative time.
   */
  midiMessage(data, time) {
    this.port.postMessage({ type: "midi", data, time });
  }
  setMidiChannel(channel) {
    this.fMidiChannel = Number.isInteger(channel) && channel >= 0 && channel <= 16 ? channel : 0;
    this.port.postMessage({ type: "midiChannel", data: this.fMidiChannel });
  }
  getMidiChannel() {
    return this.fMidiChannel;
  }
  ctrlChange(channel, ctrl, value, time) {
    const e = { type: "ctrlChange", data: [channel, ctrl, value], time };
    this.port.postMessage(e);
  }
  pitchWheel(channel, wheel, time) {
    const e = { type: "pitchWheel", data: [channel, wheel], time };
    this.port.postMessage(e);
  }
  keyOn(channel, pitch, velocity, time) {
    const e = { type: "keyOn", data: [channel, pitch, velocity], time };
    this.port.postMessage(e);
  }
  keyOff(channel, pitch, velocity, time) {
    const e = { type: "keyOff", data: [channel, pitch, velocity], time };
    this.port.postMessage(e);
  }
  get hasAccInput() {
    return __privateGet(this, _hasAccInput);
  }
  propagateAcc(accelerationIncludingGravity, invert = false) {
    if (!accelerationIncludingGravity) return;
    const { x, y, z } = accelerationIncludingGravity;
    this.fCommunicator.setAcc({ x, y, z }, invert);
  }
  get hasGyrInput() {
    return __privateGet(this, _hasGyrInput);
  }
  propagateGyr(event) {
    if (!event) return;
    const { alpha, beta, gamma } = event;
    this.fCommunicator.setGyr({
      alpha,
      beta,
      gamma
    });
  }
  /**
   * `time` is in AudioContext seconds; see `midiMessage`.
   *
   * Unlike a note, a negative `time` throws instead of arriving late, and
   * nothing is sent. `AudioParam.setValueAtTime` is what rejects it, which
   * is why that call comes first. A node of the shared processor module,
   * which has no AudioParam, refuses it the same way.
   */
  setParamValue(path, value, time) {
    const resolved = this.fParamAliases[path] || path;
    if (this.fParamValues) {
      if (time !== void 0 && !(Number.isFinite(time) && time >= 0))
        throw new RangeError(
          `Faust: setParamValue time must be a finite time from 0 on, not ${time}`
        );
      this.fParamValues[resolved] = value;
    }
    const param = this.parameters.get(resolved);
    if (param)
      param.setValueAtTime(value, time != null ? time : this.context.currentTime);
    delete this.fAudioThreadValues[resolved];
    this.port.postMessage({
      type: "param",
      data: { path: resolved, value },
      time
    });
  }
  getParamValue(path) {
    var _a, _b;
    const resolved = this.fParamAliases[path] || path;
    if (resolved in this.fAudioThreadValues)
      return this.fAudioThreadValues[resolved];
    const param = this.parameters.get(resolved);
    if (param) return param.value;
    return (_b = (_a = this.fParamValues) == null ? void 0 : _a[resolved]) != null ? _b : 0;
  }
  getParams() {
    return this.fInputsItems;
  }
  getMeta() {
    return this.fJSONDsp;
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.fJSONDsp.ui;
  }
  getDescriptors() {
    return this.fDescriptor;
  }
  init() {
    this.fAudioThreadValues = {};
    this.port.postMessage({ type: "init" });
  }
  instanceInit() {
    this.fAudioThreadValues = {};
    this.port.postMessage({ type: "instanceInit" });
  }
  instanceClear() {
    this.port.postMessage({ type: "instanceClear" });
  }
  instanceConstants() {
    this.port.postMessage({ type: "instanceConstants" });
  }
  instanceResetUserInterface() {
    this.fAudioThreadValues = {};
    this.port.postMessage({ type: "instanceResetUserInterface" });
  }
  start() {
    this.port.postMessage({ type: "start" });
  }
  stop() {
    this.port.postMessage({ type: "stop" });
  }
  destroy() {
    this.port.postMessage({ type: "destroy" });
    this.port.close();
  }
};
_hasAccInput = new WeakMap();
_hasGyrInput = new WeakMap();
var FaustMonoAudioWorkletNode = class extends FaustAudioWorkletNode {
  constructor(context, options) {
    super(
      context,
      options.processorOptions.name,
      options.processorOptions.factory,
      options
    );
    this.onprocessorerror = (e) => {
      throw e;
    };
  }
};
var FaustPolyAudioWorkletNode = class extends FaustAudioWorkletNode {
  constructor(context, options) {
    super(
      context,
      options.processorOptions.name,
      options.processorOptions.voiceFactory,
      options
    );
    /** The number of sounding voices, as last reported by the processor. */
    this.fNumActiveVoices = 0;
    this.onprocessorerror = (e) => {
      throw e;
    };
    this.handleActiveVoices = (e) => {
      if (e.data.type === "active-voices")
        this.fNumActiveVoices = e.data.value;
    };
    this.fJSONEffect = options.processorOptions.effectFactory ? JSON.parse(options.processorOptions.effectFactory.json) : null;
    if (this.fJSONEffect) {
      FaustBaseWebAudioDsp.parseUI(this.fJSONEffect.ui, this.fUICallback);
    }
    this.port.addEventListener("message", this.handleActiveVoices);
  }
  // Public API
  // `keyOn` and `keyOff` are inherited: the base posts the same message,
  // which the processor routes to the polyphonic DSP.
  allNotesOff(hard) {
    const e = { type: "allNotesOff", data: hard };
    this.port.postMessage(e);
  }
  // The DSP runs on the audio thread, which reports the count when it
  // changes: this is its value at the end of the latest such block
  getNumActiveVoices() {
    return this.fNumActiveVoices;
  }
  getMeta() {
    const o = this.fJSONDsp;
    const e = this.fJSONEffect;
    const r = { ...o };
    if (e) {
      r.ui = [
        {
          type: "tgroup",
          label: "Sequencer",
          items: [
            { type: "vgroup", label: "Instrument", items: o.ui },
            { type: "vgroup", label: "Effect", items: e.ui }
          ]
        }
      ];
    } else {
      r.ui = [
        {
          type: "tgroup",
          label: "Polyphonic",
          items: [{ type: "vgroup", label: "Voices", items: o.ui }]
        }
      ];
    }
    return r;
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.getMeta().ui;
  }
};

// src/FaustScriptProcessorNode.ts
var FaustScriptProcessorNode = class extends (globalThis.ScriptProcessorNode || null) {
  constructor() {
    super(...arguments);
    this.handleDeviceMotion = void 0;
    this.handleDeviceOrientation = void 0;
  }
  setupNode(instance) {
    this.fDSPCode = instance;
    this.fInputs = new Array(this.fDSPCode.getNumInputs());
    this.fOutputs = new Array(this.fDSPCode.getNumOutputs());
    this.handleDeviceMotion = ({
      accelerationIncludingGravity
    }) => {
      const isAndroid = /Android/i.test(navigator.userAgent);
      if (!accelerationIncludingGravity) return;
      const { x, y, z } = accelerationIncludingGravity;
      this.propagateAcc({ x, y, z }, isAndroid);
    };
    this.handleDeviceOrientation = ({
      alpha,
      beta,
      gamma
    }) => {
      this.propagateGyr({ alpha, beta, gamma });
    };
    this.onaudioprocess = (e) => {
      for (let chan = 0; chan < this.fDSPCode.getNumInputs(); chan++) {
        this.fInputs[chan] = e.inputBuffer.getChannelData(chan);
      }
      for (let chan = 0; chan < this.fDSPCode.getNumOutputs(); chan++) {
        this.fOutputs[chan] = e.outputBuffer.getChannelData(chan);
      }
      return this.fDSPCode.compute(this.fInputs, this.fOutputs);
    };
    this.start();
  }
  init() {
    this.fDSPCode.init();
  }
  instanceInit() {
    this.fDSPCode.instanceInit();
  }
  instanceClear() {
    this.fDSPCode.instanceClear();
  }
  instanceConstants() {
    this.fDSPCode.instanceConstants();
  }
  instanceResetUserInterface() {
    this.fDSPCode.instanceResetUserInterface();
  }
  // Public API
  /** Start accelerometer and gyroscope handlers */
  async startSensors() {
    if (this.hasAccInput) {
      if (window.DeviceMotionEvent) {
        window.addEventListener(
          "devicemotion",
          this.handleDeviceMotion,
          true
        );
      } else {
        console.log("Cannot set the accelerometer handler.");
      }
    }
    if (this.hasGyrInput) {
      if (window.DeviceMotionEvent) {
        window.addEventListener(
          "deviceorientation",
          this.handleDeviceOrientation,
          true
        );
      } else {
        console.log("Cannot set the gyroscope handler.");
      }
    }
  }
  /** Stop accelerometer and gyroscope handlers */
  stopSensors() {
    if (this.hasAccInput) {
      window.removeEventListener(
        "devicemotion",
        this.handleDeviceMotion,
        true
      );
    }
    if (this.hasGyrInput) {
      window.removeEventListener(
        "deviceorientation",
        this.handleDeviceOrientation,
        true
      );
    }
  }
  compute(input, output) {
    return this.fDSPCode.compute(input, output);
  }
  setOutputParamHandler(handler) {
    this.fDSPCode.setOutputParamHandler(handler);
  }
  getOutputParamHandler() {
    return this.fDSPCode.getOutputParamHandler();
  }
  callOutputParamHandler(path, value) {
    this.fDSPCode.callOutputParamHandler(path, value);
  }
  setInputParamHandler(handler) {
    this.fDSPCode.setInputParamHandler(handler);
  }
  getInputParamHandler() {
    return this.fDSPCode.getInputParamHandler();
  }
  callInputParamHandler(path, value) {
    this.fDSPCode.callInputParamHandler(path, value);
  }
  setComputeHandler(handler) {
    this.fDSPCode.setComputeHandler(handler);
  }
  getComputeHandler() {
    return this.fDSPCode.getComputeHandler();
  }
  setPlotHandler(handler) {
    this.fDSPCode.setPlotHandler(handler);
  }
  getPlotHandler() {
    return this.fDSPCode.getPlotHandler();
  }
  setNonFiniteHandler(handler) {
    this.fDSPCode.setNonFiniteHandler(handler);
  }
  getNonFiniteHandler() {
    return this.fDSPCode.getNonFiniteHandler();
  }
  getNumInputs() {
    return this.fDSPCode.getNumInputs();
  }
  getNumOutputs() {
    return this.fDSPCode.getNumOutputs();
  }
  metadata(handler) {
  }
  midiMessage(data) {
    this.fDSPCode.midiMessage(data);
  }
  setMidiChannel(channel) {
    this.fDSPCode.setMidiChannel(channel);
  }
  getMidiChannel() {
    return this.fDSPCode.getMidiChannel();
  }
  ctrlChange(chan, ctrl, value) {
    this.fDSPCode.ctrlChange(chan, ctrl, value);
  }
  pitchWheel(chan, value) {
    this.fDSPCode.pitchWheel(chan, value);
  }
  keyOn(channel, pitch, velocity) {
    this.fDSPCode.keyOn(channel, pitch, velocity);
  }
  keyOff(channel, pitch, velocity) {
    this.fDSPCode.keyOff(channel, pitch, velocity);
  }
  setParamValue(path, value) {
    this.fDSPCode.setParamValue(path, value);
  }
  getParamValue(path) {
    return this.fDSPCode.getParamValue(path);
  }
  getParams() {
    return this.fDSPCode.getParams();
  }
  getMeta() {
    return this.fDSPCode.getMeta();
  }
  getJSON() {
    return this.fDSPCode.getJSON();
  }
  getDescriptors() {
    return this.fDSPCode.getDescriptors();
  }
  getUI() {
    return this.fDSPCode.getUI();
  }
  start() {
    this.fDSPCode.start();
  }
  stop() {
    this.fDSPCode.stop();
  }
  destroy() {
    this.fDSPCode.destroy();
  }
  get hasAccInput() {
    return this.fDSPCode.hasAccInput;
  }
  propagateAcc(accelerationIncludingGravity, invert = false) {
    this.fDSPCode.propagateAcc(accelerationIncludingGravity, invert);
  }
  get hasGyrInput() {
    return this.fDSPCode.hasGyrInput;
  }
  propagateGyr(event) {
    this.fDSPCode.propagateGyr(event);
  }
};
var FaustMonoScriptProcessorNode = class extends FaustScriptProcessorNode {
};
var FaustPolyScriptProcessorNode = class extends FaustScriptProcessorNode {
  keyOn(channel, pitch, velocity) {
    this.fDSPCode.keyOn(channel, pitch, velocity);
  }
  keyOff(channel, pitch, velocity) {
    this.fDSPCode.keyOff(channel, pitch, velocity);
  }
  allNotesOff(hard) {
    this.fDSPCode.allNotesOff(hard);
  }
  // The DSP runs on this thread: the count is always current
  getNumActiveVoices() {
    return this.fDSPCode.getNumActiveVoices();
  }
};

// src/generated/workletSources.ts
var monoProcessorSource = '(()=>{var pe=Object.defineProperty;var d=(S,e)=>pe(S,"name",{value:e,configurable:!0});var de=d((S,e,t=!0)=>{let{registerProcessor:s,AudioWorkletProcessor:n,sampleRate:r}=globalThis,a=globalThis,i=128,f=d(A=>A>=128&&A<240?A&15:-1,"statusChannel"),l=d(A=>{switch(A.type){case"midi":return f(A.data[0]);case"wam-midi":return f(A.data.bytes[0]);case"ctrlChange":case"pitchWheel":case"keyOn":case"keyOff":return A.data[0];default:return-1}},"messageChannel"),h=-2,m=-1,c=d(()=>{},"kCancelled"),P=16,V=16,{FaustBaseWebAudioDsp:F,FaustWasmInstantiator:O,FaustAudioWorkletProcessorCommunicator:C}=S,{processorName:z,dspName:B,dspMeta:le,effectMeta:ie,poly:W}=e,he=d(A=>{let w=["/gate","/freq","/gain","/key","/vel","/velocity"],u="address"in A&&!!w.find(o=>A.address.endsWith(o));return W&&u?null:A.type==="vslider"||A.type==="hslider"||A.type==="nentry"?{name:A.address,defaultValue:A.init||0,minValue:A.min||0,maxValue:A.max||0}:A.type==="button"||A.type==="checkbox"?{name:A.address,defaultValue:A.init||0,minValue:0,maxValue:1}:null},"analysePolyParameters"),q=class q extends n{constructor(u){super(u);this.paramValuesCache={};this.fNodeWrite=!1;this.fEventQueue=[];this.fEventSeq=0;this.fBlockEvents=[];this.fChangedFrames=[];this.fCommunicator=new C(this.port);let{parameterDescriptors:o}=this.constructor;o.forEach(I=>{this.paramValuesCache[I.name]=I.defaultValue||0});let{moduleId:p,instanceId:b}=u.processorOptions;!p||!b||(this.wamInfo={moduleId:p,instanceId:b})}static get parameterDescriptors(){let u=[],o=new Map,p=d(b=>I=>{let g=he(I);if(!g)return;let v=o.get(g.name);if(v===b)throw new Error(`Faust: control "${g.name}" is declared twice in the ${b}. Two widgets resolved to the same path, so one of them would be unreachable. Give them distinct labels or groups.`);if(v!==void 0)throw new Error(`Faust: control "${g.name}" is declared both in the ${v} and in the ${b}. A polyphonic DSP cannot share a control path between \\`process\\` and \\`effect\\`: setParamValue routes a path to one side only, so the other would keep its default. Declare it under a distinct path on each side and have the host write both.`);o.set(g.name,b),u.push(g)},"collect");return F.parseUI(le.ui,p("voice")),ie&&F.parseUI(ie.ui,p("effect")),u}setupWamEventHandler(){var g;if(!this.wamInfo)return;let{moduleId:u,instanceId:o}=this.wamInfo,{webAudioModules:p}=globalThis,b=p.getModuleScope(u),I=(g=b==null?void 0:b.paramMgrProcessors)==null?void 0:g[o];I&&(I.handleEvent||(I.handleEvent=v=>{v.type==="wam-midi"&&this.atTime(v,()=>this.midiMessage(v.data.bytes))}))}messageFrame(u){let o=Number.isFinite(u.frame)?u.frame:Number.isFinite(u.time)?u.time*r:null;return o===null?null:Math.round(o)}atTime(u,o){let p=this.messageFrame(u);if(p===null){o();return}let b={frame:p,seq:this.fEventSeq++,channel:l(u),apply:d(()=>{try{o()}catch(g){console.error(`Faust: a message timed for frame ${p} threw and was dropped`,g)}},"apply")},I=this.fEventQueue.length;for(;I>0&&this.fEventQueue[I-1].frame>p;)I--;this.fEventQueue.splice(I,0,b)}flushEvents(){this.fEventQueue.length=0;for(let u of this.fBlockEvents)u.seq>=0&&(u.apply=c)}flushChannelEvents(u){let o=this.fEventQueue,p=0;for(let b=0;b<o.length;b++)o[b].channel!==u&&(o[p++]=o[b]);o.length=p;for(let b of this.fBlockEvents)b.seq>=0&&b.channel===u&&(b.apply=c)}acceptsMidiChannel(u){let o=this.fDSPCode.getMidiChannel();return o===0||u===o-1}isPanic(u){return u===120||u===123}collectAutomation(u,o,p){let b=this.fChangedFrames;b.length=0;let I=this.paramValuesCache[u];for(let M=0;M<o.length;M++)o[M]!==I&&(I=o[M],b.push(M));if(b.length===0)return;let g=b.length>P?V:1;for(let M=0;M<b.length;M+=g){let _=b[M];p.push(this.paramEvent(u,o[_],_))}let v=b.length-1;if(v%g){let M=b[v];p.push(this.paramEvent(u,o[M],M))}}paramEvent(u,o,p){return{frame:p,seq:h,apply:d(()=>this.setParamValue(u,o),"apply")}}collectEvents(u,o){let p=this.fBlockEvents;p.length=0;for(let g in u)this.collectAutomation(g,u[g],p);if(this.fCommunicator.getNewAccDataAvailable()){let g=this.fCommunicator.getAcc();if(g){this.fCommunicator.setNewAccDataAvailable(!1);let{invert:v,...M}=g;p.push({frame:0,seq:m,apply:d(()=>this.propagateAcc(M,v),"apply")})}}if(this.fCommunicator.getNewGyrDataAvailable()){let g=this.fCommunicator.getGyr();g&&(this.fCommunicator.setNewGyrDataAvailable(!1),p.push({frame:0,seq:m,apply:d(()=>this.propagateGyr(g),"apply")}))}let b=o+i,I=0;for(;this.fEventQueue.length&&this.fEventQueue[0].frame<b;){let g=this.fEventQueue.shift();g.frame=Math.max(0,g.frame-o),g.seq=I++,p.push(g)}return p.length>1&&p.sort((g,v)=>g.frame-v.frame||g.seq-v.seq),p}process(u,o,p){let b=this.collectEvents(p,a.currentFrame);return this.fDSPCode.compute(u[0],o[0],b)}handleMessageAux(u){let o=u.data;switch(o.type){case"midi":{this.atTime(o,()=>{let p=o.data[0]&15;o.data[0]>>4===11&&this.isPanic(o.data[1])&&this.acceptsMidiChannel(p)&&this.flushChannelEvents(p),this.midiMessage(o.data)});break}case"ctrlChange":{this.atTime(o,()=>{this.isPanic(o.data[1])&&this.flushChannelEvents(o.data[0]),this.ctrlChange(o.data[0],o.data[1],o.data[2])});break}case"midiChannel":{this.fDSPCode.setMidiChannel(o.data);break}case"pitchWheel":{this.atTime(o,()=>this.pitchWheel(o.data[0],o.data[1]));break}case"keyOn":{this.atTime(o,()=>this.keyOn(o.data[0],o.data[1],o.data[2]));break}case"keyOff":{this.atTime(o,()=>this.keyOff(o.data[0],o.data[1],o.data[2]));break}case"param":{this.atTime(o,()=>this.setParamValue(o.data.path,o.data.value));break}case"setPlotHandler":{o.data?this.fDSPCode.setPlotHandler((p,b,I)=>this.port.postMessage({type:"plot",value:p,index:b,events:I})):this.fDSPCode.setPlotHandler(null);break}case"setNonFiniteHandler":{this.fDSPCode.setNonFiniteHandler(o.data?()=>this.port.postMessage({type:"nonfinite"}):null);break}case"setupWamEventHandler":{this.setupWamEventHandler();break}case"init":{this.fDSPCode.init();break}case"instanceInit":{this.fDSPCode.instanceInit();break}case"instanceClear":{this.flushEvents(),this.fDSPCode.instanceClear();break}case"instanceConstants":{this.fDSPCode.instanceConstants();break}case"instanceResetUserInterface":{this.fDSPCode.instanceResetUserInterface();break}case"start":{this.fDSPCode.start();break}case"stop":{this.flushEvents(),this.fDSPCode.stop();break}case"destroy":{this.flushEvents(),this.port.close(),this.fDSPCode.destroy();break}default:break}}setParamValue(u,o){this.fNodeWrite=!0,this.fDSPCode.setParamValue(u,o),this.fNodeWrite=!1,this.paramValuesCache[u]=o}midiMessage(u){this.fDSPCode.midiMessage(u)}ctrlChange(u,o,p){this.fDSPCode.ctrlChange(u,o,p)}pitchWheel(u,o){this.fDSPCode.pitchWheel(u,o)}keyOn(u,o,p){this.fDSPCode.keyOn(u,o,p)}keyOff(u,o,p){this.fDSPCode.keyOff(u,o,p)}propagateAcc(u,o=!1){this.fDSPCode.propagateAcc(u,o)}propagateGyr(u){this.fDSPCode.propagateGyr(u)}};d(q,"FaustAudioWorkletProcessor");let L=q,K=class K extends L{constructor(u){super(u);this.handleMessageAux=d(u=>{super.handleMessageAux(u)},"handleMessageAux");let{FaustMonoWebAudioDsp:o}=S,{factory:p,sampleSize:b}=u.processorOptions,I=O.createSyncMonoDSPInstance(p);this.fDSPCode=new o(I,r,b,128,p.soundfiles),this.port.addEventListener("message",this.handleMessageAux),this.port.start(),this.fDSPCode.setOutputParamHandler((g,v)=>this.port.postMessage({path:g,value:v,type:"out-param"})),this.fDSPCode.setInputParamHandler((g,v)=>this.port.postMessage({path:g,value:v,type:"in-param",fromNode:this.fNodeWrite})),this.fDSPCode.start()}};d(K,"FaustMonoAudioWorkletProcessor");let R=K,X=class X extends L{constructor(u){super(u);this.handleMessageAux=d(u=>{if(u.data.type==="allNotesOff"){this.flushEvents(),this.allNotesOff(u.data.data);return}super.handleMessageAux(u)},"handleMessageAux");let{FaustPolyWebAudioDsp:o}=S,{voiceFactory:p,mixerModule:b,voices:I,effectFactory:g,sampleSize:v,stopLevel:M}=u.processorOptions,_=O.createSyncPolyDSPInstance(p,b,I,g),me={...g==null?void 0:g.soundfiles,...p.soundfiles};this.fDSPCode=new o(_,r,v,128,me,M),this.port.addEventListener("message",this.handleMessageAux),this.port.start(),this.fDSPCode.setOutputParamHandler((U,Q)=>this.port.postMessage({path:U,value:Q,type:"out-param"})),this.fDSPCode.setInputParamHandler((U,Q)=>this.port.postMessage({path:U,value:Q,type:"in-param",fromNode:this.fNodeWrite})),this.fDSPCode.setActiveVoicesHandler(U=>this.port.postMessage({value:U,type:"active-voices"})),this.fDSPCode.start()}keyOn(u,o,p){this.fDSPCode.keyOn(u,o,p)}keyOff(u,o,p){this.fDSPCode.keyOff(u,o,p)}allNotesOff(u){this.fDSPCode.allNotesOff(u)}};d(X,"FaustPolyAudioWorkletProcessor");let $=X,ce=W?$:R;if(t){let A=z||B||(W?"mydsp_poly":"mydsp"),w=globalThis;w.__faustRegisteredProcessors||(w.__faustRegisteredProcessors=new Set),w.__faustRegisteredProcessors.has(A)||(s(A,ce),w.__faustRegisteredProcessors.add(A))}return W?$:R},"getFaustAudioWorkletProcessor"),oe=de;var Z=class Z{constructor(e){this.port=e,this.supportSharedArrayBuffer=!!globalThis.SharedArrayBuffer,this.byteLength=4*Uint8Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT}initializeBuffer(e){let t=0;this.uin8Invert=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewAccData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewGyrData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.f32Acc=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT,this.f32Gyr=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT}setNewAccDataAvailable(e){this.uin8NewAccData&&(this.uin8NewAccData[0]=+e)}getNewAccDataAvailable(){var e;return!!((e=this.uin8NewAccData)!=null&&e[0])}setNewGyrDataAvailable(e){this.uin8NewGyrData&&(this.uin8NewGyrData[0]=+e)}getNewGyrDataAvailable(){var e;return!!((e=this.uin8NewGyrData)!=null&&e[0])}setAcc({x:e,y:t,z:s},n=!1){if(!this.supportSharedArrayBuffer){let r={type:"acc",data:{x:e,y:t,z:s},invert:n};this.port.postMessage(r)}this.uin8NewAccData&&(this.uin8Invert[0]=+n,this.f32Acc[0]=e,this.f32Acc[1]=t,this.f32Acc[2]=s,this.uin8NewAccData[0]=1)}getAcc(){if(!this.uin8NewAccData)return;let e=!!this.uin8Invert[0],[t,s,n]=this.f32Acc;return{x:t,y:s,z:n,invert:e}}setGyr({alpha:e,beta:t,gamma:s}){if(!this.supportSharedArrayBuffer){let n={type:"gyr",data:{alpha:e,beta:t,gamma:s}};this.port.postMessage(n)}this.uin8NewGyrData&&(this.f32Gyr[0]=e,this.f32Gyr[1]=t,this.f32Gyr[2]=s,this.uin8NewGyrData[0]=1)}getGyr(){if(!this.uin8NewGyrData)return;let[e,t,s]=this.f32Gyr;return{alpha:e,beta:t,gamma:s}}};d(Z,"FaustAudioWorkletCommunicator");var Y=Z;var ee=class ee extends Y{constructor(e){if(super(e),this.supportSharedArrayBuffer)this.port.addEventListener("message",t=>{let{data:s}=t;s.type==="initSab"&&this.initializeBuffer(s.sab)});else{let t=new ArrayBuffer(this.byteLength);this.initializeBuffer(t),this.port.addEventListener("message",s=>{let n=s.data;switch(n.type){case"acc":{this.setAcc(n.data,n.invert);break}case"gyr":{this.setGyr(n.data);break}default:break}})}}};d(ee,"FaustAudioWorkletProcessorCommunicator");var G=ee;var te=class te{constructor(e){this.fExports=e}compute(e,t,s,n){this.fExports.compute(e,t,s,n)}getNumInputs(e){return this.fExports.getNumInputs(e)}getNumOutputs(e){return this.fExports.getNumOutputs(e)}getParamValue(e,t){return this.fExports.getParamValue(e,t)}getSampleRate(e){return this.fExports.getSampleRate(e)}init(e,t){this.fExports.init(e,t)}instanceClear(e){this.fExports.instanceClear(e)}instanceConstants(e,t){this.fExports.instanceConstants(e,t)}instanceInit(e,t){this.fExports.instanceInit(e,t)}instanceResetUserInterface(e){this.fExports.instanceResetUserInterface(e)}prepare(e,t,s,n){var r,a,i;return(i=(a=(r=this.fExports).prepare)==null?void 0:a.call(r,e,t,s,n))!=null?i:0}setParamValue(e,t,s){this.fExports.setParamValue(e,t,s)}};d(te,"FaustDspInstance");var k=te;var ne=class ne{static createWasmImport(e){return{env:{memory:e||new WebAssembly.Memory({initial:100}),memoryBase:0,tableBase:0,_abs:Math.abs,_acosf:Math.acos,_asinf:Math.asin,_atanf:Math.atan,_atan2f:Math.atan2,_ceilf:Math.ceil,_cosf:Math.cos,_expf:Math.exp,_floorf:Math.floor,_fmodf:d((t,s)=>t%s,"_fmodf"),_logf:Math.log,_log10f:Math.log10,_max_f:Math.max,_min_f:Math.min,_remainderf:d((t,s)=>t-Math.round(t/s)*s,"_remainderf"),_powf:Math.pow,_roundf:Math.round,_sinf:Math.sin,_sqrtf:Math.sqrt,_tanf:Math.tan,_acoshf:Math.acosh,_asinhf:Math.asinh,_atanhf:Math.atanh,_coshf:Math.cosh,_sinhf:Math.sinh,_tanhf:Math.tanh,_isnanf:Number.isNaN,_isinff:d(t=>!isFinite(t),"_isinff"),_copysignf:d((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysignf"),_acos:Math.acos,_asin:Math.asin,_atan:Math.atan,_atan2:Math.atan2,_ceil:Math.ceil,_cos:Math.cos,_exp:Math.exp,_floor:Math.floor,_fmod:d((t,s)=>t%s,"_fmod"),_log:Math.log,_log10:Math.log10,_max_:Math.max,_min_:Math.min,_remainder:d((t,s)=>t-Math.round(t/s)*s,"_remainder"),_pow:Math.pow,_round:Math.round,_sin:Math.sin,_sqrt:Math.sqrt,_tan:Math.tan,_acosh:Math.acosh,_asinh:Math.asinh,_atanh:Math.atanh,_cosh:Math.cosh,_sinh:Math.sinh,_tanh:Math.tanh,_isnan:Number.isNaN,_isinf:d(t=>!isFinite(t),"_isinf"),_copysign:d((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysign"),table:new WebAssembly.Table({initial:0,element:"anyfunc"})}}}static createWasmMemoryPoly(e,t,s,n,r){let a=Math.max(4,e),i=t,f=d(m=>{let c=65536;for(;c<m;)c*=2;return c},"pow2limit"),l=n?n.size:0,h=f(l+s.size*a+(s.inputs+s.outputs*2)*(i+r*t))/65536;return h=Math.max(2,h),new WebAssembly.Memory({initial:h})}static createWasmMemoryMono(e,t,s){let n=e,r=(t.size+(t.inputs+t.outputs)*(n+s*e))/65536;return new WebAssembly.Memory({initial:r*2})}static createMonoDSPInstanceAux(e,t,s=null){let n=e.exports,r=new k(n);return{memory:s||e.exports.memory,api:r,json:t}}static createMemoryMono(e){let t=JSON.parse(e.json),s=t.compile_options.match("-double")?8:4;return this.createWasmMemoryMono(s,t,8192)}static createMemoryPoly(e,t,s){let n=JSON.parse(t.json),r=s&&s.json?JSON.parse(s.json):null,a=n.compile_options.match("-double")?8:4;return this.createWasmMemoryPoly(e,a,n,r,8192)}static createMixerAux(e,t){let s={imports:{print:console.log},memory:{memory:t}};return new WebAssembly.Instance(e,s).exports}static async loadDSPFactory(e,t){let s=await fetch(e);if(!s.ok)throw new Error(`=> exception raised while running loadDSPFactory, file not found: ${e}`);let n=await s.arrayBuffer(),r=await WebAssembly.compile(n),i=await(await fetch(t)).text(),h=JSON.parse(i).compile_options.indexOf("wasm-e")!==-1;return{cfactory:0,code:new Uint8Array(n),module:r,json:i,poly:h}}static async loadDSPMixer(e,t){let s=null;return t?s=new Uint8Array(t.readFile(e,{encoding:"binary"})):s=await(await fetch(e)).arrayBuffer(),WebAssembly.compile(s)}static async createAsyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=await WebAssembly.instantiate(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=await WebAssembly.instantiate(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static createSyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=new WebAssembly.Instance(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=new WebAssembly.Instance(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static async createAsyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),i=(await WebAssembly.instantiate(e.module,this.createWasmImport(r))).exports,f=new k(i),l=this.createMixerAux(t,r);if(n){let m=(await WebAssembly.instantiate(n.module,this.createWasmImport(r))).exports,c=new k(m);return{memory:r,voices:s,voiceAPI:f,effectAPI:c,mixerAPI:l,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:f,mixerAPI:l,voiceJSON:e.json}}static createSyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),i=new WebAssembly.Instance(e.module,this.createWasmImport(r)).exports,f=new k(i),l=this.createMixerAux(t,r);if(n){let m=new WebAssembly.Instance(n.module,this.createWasmImport(r)).exports,c=new k(m);return{memory:r,voices:s,voiceAPI:f,effectAPI:c,mixerAPI:l,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:f,mixerAPI:l,voiceJSON:e.json}}};d(ne,"FaustWasmInstantiator");var se=ne,ue=se;function be(S,e,t){if(e===t||S.length===0)return S;let s=t/e,n=Math.min(1,s)*.97,r=32/n,a=8.6,i=d(h=>{let m=1,c=1;for(let P=1;P<64&&(c*=h/(2*P)*(h/(2*P)),m+=c,!(c<1e-17*m));P++);return m},"bessel"),f=i(a),l=new Float32Array(Math.ceil(S.length*s));for(let h=0;h<l.length;h++){let m=h/s,c=Math.max(0,Math.ceil(m-r)),P=Math.min(S.length-1,Math.floor(m+r)),V=0;for(let F=c;F<=P;F++){let O=Math.PI*n*(m-F),C=(m-F)/r;Math.abs(C)>=1||(V+=S[F]*(O===0?1:Math.sin(O)/O)*i(a*Math.sqrt(1-C*C))/f)}l[h]=V*n}return l}d(be,"resample");function fe(S,e,t,s){let n=new Float64Array(e*t);if(!S||S.audioBuffer.length===0)return n;let r=S.sampleRate/s,a=Math.max(1,Math.min(t,Math.floor(s/1e3))),i=S.audioBuffer.map(f=>be(f,S.sampleRate,s));for(let f=0;f<e;f++){let l=i[f%i.length],h=Math.min(l.length,t);for(let m=0;m<h;m++){let c=m-(t-a),P=l.length>t&&c>=0?.5*(1+Math.cos(Math.PI*(c+1)/a)):1;n[f*t+m]=l[m]*r*P}}return n}d(fe,"convolveCoefficients");var y=class y{static convertToAxis(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;default:return console.error("Error: Axis not found value: "+e),0}}static convertToCurve(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;case 3:return 3;default:return console.error("Error: Curve not found value: "+e),0}}static get Range(){return this._Range||(this._Range=class{constructor(e,t){this.fLo=Math.min(e,t),this.fHi=Math.max(e,t)}clip(e){return e<this.fLo?this.fLo:e>this.fHi?this.fHi:e}}),this._Range}static get Interpolator(){return this._Interpolator||(this._Interpolator=class{constructor(e,t,s,n){this.fRange=new y.Range(e,t),t!==e?(this.fCoef=(n-s)/(t-e),this.fOffset=s-e*this.fCoef):(this.fCoef=0,this.fOffset=(s+n)/2)}returnMappedValue(e){let t=this.fRange.clip(e);return this.fOffset+t*this.fCoef}getLowHigh(e,t){return{amin:this.fRange.fLo,amax:this.fRange.fHi}}}),this._Interpolator}static get Interpolator3pt(){return this._Interpolator3pt||(this._Interpolator3pt=class{constructor(e,t,s,n,r,a){this.fSegment1=new y.Interpolator(e,t,n,r),this.fSegment2=new y.Interpolator(t,s,r,a),this.fMid=t}returnMappedValue(e){return e<this.fMid?this.fSegment1.returnMappedValue(e):this.fSegment2.returnMappedValue(e)}getMappingValues(e,t,s){let n=this.fSegment1.getLowHigh(e,t),r=this.fSegment2.getLowHigh(t,s);return{amin:n.amin,amid:r.amin,amax:r.amax}}}),this._Interpolator3pt}static get UpConverter(){return this._UpConverter||(this._UpConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,n,r,a),this.fF2A=new y.Interpolator3pt(n,r,a,e,t,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,n,r,a),this.fF2A=new y.Interpolator3pt(n,r,a,e,t,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpConverter}static get DownConverter(){return this._DownConverter||(this._DownConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,a,r,n),this.fF2A=new y.Interpolator3pt(n,r,a,s,t,e)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,a,r,n),this.fF2A=new y.Interpolator3pt(n,r,a,s,t,e)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownConverter}static get UpDownConverter(){return this._UpDownConverter||(this._UpDownConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,n,a,n),this.fF2A=new y.Interpolator(n,a,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,n,a,n),this.fF2A=new y.Interpolator(n,a,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpDownConverter}static get DownUpConverter(){return this._DownUpConverter||(this._DownUpConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,a,n,a),this.fF2A=new y.Interpolator(n,a,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,a,n,a),this.fF2A=new y.Interpolator(n,a,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownUpConverter}static buildHandler(e,t,s,n,r,a,i){switch(e){case 0:return new y.UpConverter(t,s,n,r,a,i);case 1:return new y.DownConverter(t,s,n,r,a,i);case 2:return new y.UpDownConverter(t,s,n,r,a,i);case 3:return new y.DownUpConverter(t,s,n,r,a,i);default:return new y.UpConverter(t,s,n,r,a,i)}}};d(y,"FaustSensors");var N=y;function x(...S){H.gDebug&&console.log(...S)}d(x,"debugLog");var re=class re{constructor(e,t){this.memory=e,this.allocatedBytes=t}alloc(e){let t=this.allocatedBytes+7&-8,s=t+e,n=this.memory.buffer.byteLength;if(s>n){let r=Math.ceil((s-n)/65536);x(`GROW: ${r} pages`),this.memory.grow(r)}return this.allocatedBytes=s,t}getBuffer(){return this.memory.buffer}getInt32Array(){return new Int32Array(this.memory.buffer)}getInt64Array(){return new BigInt64Array(this.memory.buffer)}getFloat32Array(){return new Float32Array(this.memory.buffer)}getFloat64Array(){return new Float64Array(this.memory.buffer)}};d(re,"WasmAllocator");var J=re,D=class D{static get MAX_SOUNDFILE_PARTS(){return 256}static get MAX_CHAN(){return 64}static get BUFFER_SIZE(){return 1024}static get SAMPLE_RATE(){return 44100}constructor(e,t,s,n,r,a){this.fSampleSize=t,this.fIntSize=this.fSampleSize,this.fPtrSize=4,this.fAllocator=e,x(`Soundfile constructor: curChan: ${s}, length: ${n}, totalParts: ${a}`),this.fPtr=e.alloc(4*this.fPtrSize+12),this.fLength=e.alloc(D.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fSR=e.alloc(D.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fOffset=e.alloc(D.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fBuffers=this.allocBuffers(s,n);let i=this.fAllocator.getInt32Array();i[this.fPtr>>2]=this.fBuffers,i[this.fPtr+this.fPtrSize>>2]=this.fLength,i[this.fPtr+2*this.fPtrSize>>2]=this.fSR,i[this.fPtr+3*this.fPtrSize>>2]=this.fOffset,i[this.fPtr+4*this.fPtrSize>>2]=s,i[this.fPtr+4*this.fPtrSize+4>>2]=a,i[this.fPtr+4*this.fPtrSize+8>>2]=this.fSampleSize===8?1:0;for(let f=0;f<s;f++){let l=i[(this.fBuffers>>2)+f];x(`allocBuffers AFTER: ${f} - ${l}`)}}allocBuffers(e,t){let s=this.fAllocator.alloc(e*this.fPtrSize);x(`allocBuffers buffers: ${s}`);for(let n=0;n<e;n++){let r=this.fAllocator.alloc(t*this.fSampleSize),a=this.fAllocator.getInt32Array();a[(s>>2)+n]=r}return s}copyToOut(e,t,s,n){if(this.fIntSize===4){let r=this.fAllocator.getInt32Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=n.audioBuffer[0].length,r[(this.fSR>>Math.log2(this.fIntSize))+e]=n.sampleRate,r[(this.fOffset>>Math.log2(this.fIntSize))+e]=s}else{let r=this.fAllocator.getInt64Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(n.audioBuffer[0].length),r[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(n.sampleRate),r[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(s)}x(`copyToOut: part: ${e}, maxChannels: ${t}, offset: ${s}, buffer: ${n}`),this.fSampleSize===8?this.copyToOutReal64(t,s,n):this.copyToOutReal32(t,s,n)}copyToOutReal32(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat32Array();for(let a=0;a<s.audioBuffer.length;a++){let i=s.audioBuffer[a],f=n[(this.fBuffers>>2)+a],l=f+t*this.fSampleSize>>Math.log2(this.fSampleSize),h=f+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize);x(`copyToOutReal32 begin: ${l}, end: ${h}, delta: ${h-l}`);let m=r.subarray(f+t*this.fSampleSize>>Math.log2(this.fSampleSize),f+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let c=0;c<i.length;c++)m[c]=i[c]}}copyToOutReal64(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat64Array();for(let a=0;a<s.audioBuffer.length;a++){let i=s.audioBuffer[a],f=n[(this.fBuffers>>2)+a],l=f+t*this.fSampleSize>>Math.log2(this.fSampleSize),h=f+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize);x(`copyToOutReal64 begin: ${l}, end: ${h}, delta: ${h-l}`);let m=r.subarray(f+t*this.fSampleSize>>Math.log2(this.fSampleSize),f+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let c=0;c<i.length;c++)m[c]=i[c]}}emptyFile(e,t){if(this.fIntSize===4){let s=this.fAllocator.getInt32Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=D.BUFFER_SIZE,s[(this.fSR>>Math.log2(this.fIntSize))+e]=D.SAMPLE_RATE,s[(this.fOffset>>Math.log2(this.fIntSize))+e]=t}else{let s=this.fAllocator.getInt64Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(D.BUFFER_SIZE),s[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(D.SAMPLE_RATE),s[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(t)}return t+D.BUFFER_SIZE}displayMemory(e="",t=!1){console.log("Soundfile memory: "+e),console.log(`fPtr: ${this.fPtr}`),console.log(`fBuffers: ${this.fBuffers}`),console.log(`fLength: ${this.fLength}`),console.log(`fSR: ${this.fSR}`),console.log(`fOffset: ${this.fOffset}`);let s=this.fAllocator.getInt32Array();t&&console.log(`HEAP32: ${s}`),console.log(`HEAP32[this.fPtr >> 2]: ${s[this.fPtr>>2]}`),console.log(`HEAP32[(this.fPtr + ptrSize) >> 2]: ${s[this.fPtr+this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 2 * ptrSize) >> 2]: ${s[this.fPtr+2*this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 3 * ptrSize) >> 2]: ${s[this.fPtr+3*this.fPtrSize>>2]}`)}getPtr(){return this.fPtr}getHEAP32(){return this.fAllocator.getInt32Array()}getHEAPFloat32(){return this.fAllocator.getFloat32Array()}getHEAPFloat64(){return this.fAllocator.getFloat64Array()}};d(D,"Soundfile");var T=D,E=class E{constructor(e,t,s){this.fOutputHandler=null;this.fInputHandler=null;this.fComputeHandler=null;this.fNonFiniteHandler=null;this.fNonFiniteReported=!1;this.fPlotHandler=null;this.fCachedEvents=[];this.fBufferNum=0;this.fInChannels=[];this.fOutChannels=[];this.fOutputsTimer=5;this.fInputsItems=[];this.fOutputsItems=[];this.fDescriptor=[];this.fSoundfiles=[];this.fSoundfileBuffers={};this.fConvolves=[];this.fInBase=[];this.fOutBase=[];this.fPitchwheelLabel=[];this.fCtrlLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOnLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOffLabel=new Array(128).fill(null).map(()=>[]);this.fMidiChannel=0;this.fPathTable={};this.fUnknownPaths=new Set;this.fUICallback=d(e=>{var t,s,n;if(e.type==="hbargraph"||e.type==="vbargraph"){let r=d(a=>{this.fPathTable[a]===void 0&&(this.fPathTable[a]=e.index)},"registerPath");this.fOutputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label)}else if(e.type==="vslider"||e.type==="hslider"||e.type==="button"||e.type==="checkbox"||e.type==="nentry"){let r=d(f=>{this.fPathTable[f]===void 0&&(this.fPathTable[f]=e.index)},"registerPath");if(this.fInputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label),this.fDescriptor.push(e),!e.meta)return;let a=(t=e.min)!=null?t:0,i=(s=e.max)!=null?s:1;e.meta.forEach(f=>{let{midi:l,acc:h,gyr:m}=f;if(l){let c=l.trim();if(c==="pitchwheel"){let P=c.match(/^pitchwheel\\s(\\d+)/);P?this.fPitchwheelLabel.push({path:e.address,chan:parseInt(P[1]),min:a,max:i}):this.fPitchwheelLabel.push({path:e.address,chan:0,min:a,max:i})}else{let P=c.match(/^ctrl\\s(\\d+)\\s(\\d+)/),V=c.match(/^ctrl\\s(\\d+)/),F=c.match(/^key\\s+(\\d+)(?:\\s+(\\d+))?$/),O=c.match(/^keyon\\s+(\\d+)(?:\\s+(\\d+))?$/),C=c.match(/^keyoff\\s+(\\d+)(?:\\s+(\\d+))?$/);if(P)this.fCtrlLabel[parseInt(P[1])].push({path:e.address,chan:parseInt(P[2]),min:a,max:i});else if(V)this.fCtrlLabel[parseInt(V[1])].push({path:e.address,chan:0,min:a,max:i});else if(F){let z=parseInt(F[1]),B=F[2]?parseInt(F[2]):0;this.fMidiKeyLabel[z].push({path:e.address,chan:B,min:a,max:i})}else if(O){let z=parseInt(O[1]),B=O[2]?parseInt(O[2]):0;this.fMidiKeyOnLabel[z].push({path:e.address,chan:B,min:a,max:i})}else if(C){let z=parseInt(C[1]),B=C[2]?parseInt(C[2]):0;this.fMidiKeyOffLabel[z].push({path:e.address,chan:B,min:a,max:i})}}}if(h){let c=h.trim().split(" ").map(Number);this.setupAccHandler(e.address,N.convertToAxis(c[0]),N.convertToCurve(c[1]),c[2],c[3],c[4],e.min,e.init,e.max)}if(m){let c=m.trim().split(" ").map(Number);this.setupGyrHandler(e.address,N.convertToAxis(c[0]),N.convertToCurve(c[1]),c[2],c[3],c[4],e.min,e.init,e.max)}})}else if(e.type==="soundfile")this.fSoundfiles.push({name:e.label,url:e.url,index:e.index,basePtr:-1});else if(e.type==="convolve"){let r=(n=e.meta)==null?void 0:n.find(a=>a.clock_ratio);this.fConvolves.push({paths:[e.address,e.shortname,e.label],files:E.splitSoundfileNames(e.url),channels:e.channels,length:e.length,dataBytes:e.data_bytes,index:e.index,ratio:r?Number(r.clock_ratio):1,data:0,current:0})}},"fUICallback");this.fProcessing=!1;this.fDestroyed=!1;this.fFirstCall=!0;this.fBufferSize=t,this.fPtrSize=e,this.fSampleSize=e,this.fSoundfileBuffers=s,this.fAcc={x:[],y:[],z:[]},this.fGyr={x:[],y:[],z:[]}}warnUnknownPath(e,t){this.fUnknownPaths.has(e)||(this.fUnknownPaths.add(e),console.warn(`Faust: unknown parameter path "${e}", ${t}. Use getParams() for the list of valid paths.`))}renderBlock(e,t,s=this.fBufferSize){if(!e||e.length===0){s>0&&t(0,s);return}let n=0;for(let r=0;r<e.length;r++){let a=e[r],i=Math.min(Math.max(a.frame,0),s);i>n&&(t(n,i-n),n=i),a.apply()}n<s&&t(n,s-n)}applyEvents(e){if(e)for(let t=0;t<e.length;t++)e[t].apply()}setInputOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t}setBufferOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t;for(let s=0;s<this.fOutBase.length;s++)this.fHEAP32[(this.fAudioOutputs>>2)+s]=this.fOutBase[s]+t}static remap(e,t,s,n,r){return(e-t)/(s-t)*(r-n)+n}static parseUI(e,t){e.forEach(s=>this.parseGroup(s,t))}static parseGroup(e,t){e.items&&this.parseItems(e.items,t)}static parseItems(e,t){e.forEach(s=>this.parseItem(s,t))}static parseItem(e,t){e.type==="vgroup"||e.type==="hgroup"||e.type==="tgroup"?this.parseItems(e.items,t):t(e)}static splitSoundfileNames(e){return e.replace(/^\\{|\\}$/g,"").split(";").map(s=>s.length<=2?"":s.substring(1,s.length-1)).map(s=>s.trim()).filter(s=>s.length>0)}get hasAccInput(){return this.fAcc.x.length+this.fAcc.y.length+this.fAcc.z.length>0}propagateAcc(e,t=!1){let{x:s,y:n,z:r}=e;t?(s!==null&&this.fAcc.x.forEach(a=>a(-s)),n!==null&&this.fAcc.y.forEach(a=>a(-n)),r!==null&&this.fAcc.z.forEach(a=>a(-r))):(s!==null&&this.fAcc.x.forEach(a=>a(s)),n!==null&&this.fAcc.y.forEach(a=>a(n)),r!==null&&this.fAcc.z.forEach(a=>a(r)))}get hasGyrInput(){return this.fGyr.x.length+this.fGyr.y.length+this.fGyr.z.length>0}propagateGyr(e){let{alpha:t,beta:s,gamma:n}=e;t!==null&&this.fGyr.x.forEach(r=>r(t)),s!==null&&this.fGyr.y.forEach(r=>r(s)),n!==null&&this.fGyr.z.forEach(r=>r(n))}setupAccHandler(e,t,s,n,r,a,i,f,l){let h=N.buildHandler(s,n,r,a,i,f,l);switch(t){case 0:this.fAcc.x.push(m=>this.setParamValue(e,h.uiToFaust(m)));break;case 1:this.fAcc.y.push(m=>this.setParamValue(e,h.uiToFaust(m)));break;case 2:this.fAcc.z.push(m=>this.setParamValue(e,h.uiToFaust(m)));break}}setupGyrHandler(e,t,s,n,r,a,i,f,l){let h=N.buildHandler(s,n,r,a,i,f,l);switch(t){case 0:this.fGyr.x.push(m=>this.setParamValue(e,h.uiToFaust(m)));break;case 1:this.fGyr.y.push(m=>this.setParamValue(e,h.uiToFaust(m)));break;case 2:this.fGyr.z.push(m=>this.setParamValue(e,h.uiToFaust(m)));break}}static extractUrlsFromMeta(e){let t=e.meta.find(s=>s.soundfiles!==void 0);return t?t.soundfiles.split(";").filter(s=>s!==""):[]}loadSoundfile(e,t,s,n){x(`Soundfile ${s} paths: ${n}`);let r=E.splitSoundfileNames(n),a=this.fSoundfiles.find(i=>i.url===n);if(!a)throw new Error(`Soundfile with ${n} cannot be found !}`);if(a.basePtr!==-1){let i=e.getInt32Array();x(`Soundfile CACHE ${n}} : ${s} loaded at ${a.basePtr} in wasm memory with index ${a.index}`),i[t+a.index>>2]=a.basePtr}else{let i=this.createSoundfile(e,r,this.fSoundfileBuffers);if(i){let f=i.getHEAP32();a.basePtr=i.getPtr(),x(`Soundfile ${s} loaded at ${a.basePtr} in wasm memory with index ${a.index}`),f[t+a.index>>2]=a.basePtr}else console.log(`Soundfile ${s} for ${n} cannot be created !}`)}}createSoundfile(e,t,s,n){let r=1,a=0;for(let l of t){let h=0,m=0,c=s==null?void 0:s[l];c?(h=c.audioBuffer.length,m=c.audioBuffer[0].length):(m=T.BUFFER_SIZE,h=1),r=Math.max(r,h),a+=m}a+=(T.MAX_SOUNDFILE_PARTS-t.length)*T.BUFFER_SIZE;let i=new T(e,this.fSampleSize,r,a,r,t.length),f=0;for(let l=0;l<t.length;l++){let h=t[l],m=s==null?void 0:s[h];m?(i.copyToOut(l,r,f,m),f+=m.audioBuffer[0].length):f=i.emptyFile(l,f)}for(let l=t.length;l<T.MAX_SOUNDFILE_PARTS;l++)f=i.emptyFile(l,f);return i}initSoundfileMemory(e,t){for(let{name:s,url:n}of this.fSoundfiles)this.loadSoundfile(e,t,s,n)}prepareConvolves(e,t,s,n,r){for(let a of e){let{channels:i,length:f,dataBytes:l,files:h}=a,m=t.alloc(8*i*f),c=t.alloc(l*h.length+56);a.data=c+63&-64,h.forEach((P,V)=>{var O,C;if(new Float64Array(s.buffer,m,i*f).set(fe((O=this.fSoundfileBuffers)==null?void 0:O[P],i,f,r*a.ratio)),!((C=n.prepare)==null?void 0:C.call(n,0,a.index,m,a.data+V*l)))throw new Error(`Response ${P} cannot be prepared !`)})}}installConvolves(e,t,s){if(e.length===0)return;let n=new Int32Array(t.buffer);for(let{index:r,data:a,files:i,current:f}of e)n.set([f,i.length,a],s+r>>2)}findConvolve(e){return this.fConvolves.find(t=>t.paths.includes(e))}updateOutputs(){this.fOutputsItems.length>0&&this.fOutputHandler&&this.fOutputsTimer--===0&&(this.fOutputsTimer=5,this.fOutputsItems.forEach(e=>{var t;return(t=this.fOutputHandler)==null?void 0:t.call(this,e,this.getParamValue(e))}))}metadata(e){this.fJSONDsp.meta&&this.fJSONDsp.meta.forEach(t=>e(Object.keys(t)[0],t[Object.keys(t)[0]]))}compute(e,t,s,n){return!1}static growMemoryTo(e,t){let s=e.buffer.byteLength;t>s&&e.grow(Math.ceil((t-s)/65536))}blockFrames(e){if(e===void 0)return this.fBufferSize;if(!Number.isInteger(e)||e<0||e>this.fBufferSize)throw new RangeError(`compute: count must be a whole number of frames in [0, ${this.fBufferSize}], not ${e}`);return e}setOutputParamHandler(e){this.fOutputHandler=e}getOutputParamHandler(){return this.fOutputHandler}callOutputParamHandler(e,t){this.fOutputHandler&&this.fOutputHandler(e,t)}setInputParamHandler(e){this.fInputHandler=e}getInputParamHandler(){return this.fInputHandler}callInputParamHandler(e,t){this.fInputHandler&&this.fInputHandler(e,t)}setComputeHandler(e){this.fComputeHandler=e}getComputeHandler(){return this.fComputeHandler}setPlotHandler(e){this.fPlotHandler=e}getPlotHandler(){return this.fPlotHandler}setNonFiniteHandler(e){this.fNonFiniteHandler=e}getNonFiniteHandler(){return this.fNonFiniteHandler}clearNonFinite(){if(!this.fNonFiniteHandler)return;let e=!1,t=this.getNumOutputs();for(let s=0;s<t;s++){let n=this.fOutChannels[s],r=0;for(let a=0;a<n.length;a++)r+=n[a];if(r-r!==0)for(let a=0;a<n.length;a++){let i=n[a];i-i!==0&&(n[a]=0,e=!0)}}e&&!this.fNonFiniteReported&&(this.fNonFiniteReported=!0,this.fNonFiniteHandler())}getNumInputs(){return-1}getNumOutputs(){return-1}static parseMidiChannel(e){if(!e)return 0;let t,s="";for(let r of e)if(typeof r.options=="string"){let a=r.options.match(/\\[midichannel:([^\\]]*)\\]/);a&&(t=a[1],s="[midichannel] option")}if(t===void 0)for(let r of e)typeof r.midichannel=="string"&&(t=r.midichannel,s="midichannel metadata");if(t===void 0||t.trim()==="")return 0;let n=/^\\s*\\d+\\s*$/.test(t)?Number(t):NaN;return n>=0&&n<=16?n:(console.warn(`Faust: invalid MIDI channel \'${t}\' in ${s}: should be in 1..16, or 0 for all channels`),0)}setMidiChannel(e){this.fMidiChannel=Number.isInteger(e)&&e>=0&&e<=16?e:0}getMidiChannel(){return this.fMidiChannel}acceptMidiStatus(e){return this.fMidiChannel===0||e>=240||(e&15)===this.fMidiChannel-1}midiMessage(e){if(!this.acceptMidiStatus(e[0]))return;this.fPlotHandler&&this.fCachedEvents.push({data:e,type:"midi"});let t=e[0]>>4,s=e[0]&15,n=e[1],r=e[2];if(t===11)return this.ctrlChange(s,n,r);if(t===14)return this.pitchWheel(s,r*128+n);if(t===9)return r>0?this.keyOn(s,n,r):this.keyOff(s,n,r);if(t===8)return this.keyOff(s,n,r)}ctrlChange(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"ctrlChange",data:[e,t,s]}),this.fCtrlLabel[t].length&&this.fCtrlLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,E.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOn(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOn",data:[e,t,s]}),this.fMidiKeyOnLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,E.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,E.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOff(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOff",data:[e,t,s]}),this.fMidiKeyOffLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,E.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,0),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}pitchWheel(e,t){this.fPlotHandler&&this.fCachedEvents.push({type:"pitchWheel",data:[e,t]}),this.fPitchwheelLabel.forEach(s=>{let{path:n,chan:r}=s;(r===0||e===r-1)&&(this.setParamValue(n,E.remap(t,0,16383,s.min,s.max)),this.fOutputHandler&&this.fOutputHandler(n,this.getParamValue(n)))})}setParamValue(e,t){}getParamValue(e){return 0}getParams(){return this.fInputsItems}getMeta(){return this.fJSONDsp}getJSON(){return JSON.stringify(this.getMeta())}getUI(){return this.fJSONDsp.ui}getDescriptors(){return this.fDescriptor}hasSoundfiles(){return this.fSoundfiles.length>0}startSensors(){this.startSensors()}stopSensors(){this.stopSensors()}init(){}instanceInit(){}instanceClear(){}instanceConstants(){}instanceResetUserInterface(){}start(){this.fProcessing=!0}stop(){this.fProcessing=!1}destroy(){this.fDestroyed=!0,this.fOutputHandler=null,this.fInputHandler=null,this.fComputeHandler=null,this.fPlotHandler=null}};d(E,"FaustBaseWebAudioDsp"),E.gDebug=!1;var H=E,ae=class ae extends H{constructor(t,s,n,r,a){super(n,r,a);this.fRenderSlice=d((t,s)=>{this.setBufferOffset(t),this.fInstance.api.compute(this.fDSP,s,this.fAudioInputs,this.fAudioOutputs)},"fRenderSlice");if(this.fInstance=t,this.fSampleRate=s,this.fJSONDsp=JSON.parse(this.fInstance.json),this.fMidiChannel=H.parseMidiChannel(this.fJSONDsp.meta),H.parseUI(this.fJSONDsp.ui,this.fUICallback),this.fEndMemory=this.initMemory(),this.fInstance.api.init(this.fDSP,s),this.fSoundfiles.length>0){let i=new J(this.fInstance.memory,this.fEndMemory);this.initSoundfileMemory(i,this.fDSP)}if(this.fConvolves.length>0){let i=new J(this.fInstance.memory,this.fSoundfiles.length>0?this.fInstance.memory.buffer.byteLength:this.fEndMemory);this.prepareConvolves(this.fConvolves,i,this.fInstance.memory,this.fInstance.api,s),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP)}}init(){this.fInstance.api.init(this.fDSP,this.fSampleRate),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP)}instanceInit(){this.fInstance.api.instanceInit(this.fDSP,this.fSampleRate)}instanceClear(){this.fInstance.api.instanceClear(this.fDSP)}instanceConstants(){this.fInstance.api.instanceConstants(this.fDSP,this.fSampleRate)}instanceResetUserInterface(){this.fInstance.api.instanceResetUserInterface(this.fDSP)}initMemory(){this.fDSP=0;let t=this.fJSONDsp.size;this.fAudioInputs=t,this.fAudioOutputs=this.fAudioInputs+this.getNumInputs()*this.fPtrSize;let s=this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize,n=s+this.getNumInputs()*this.fBufferSize*this.fSampleSize,r=n+this.getNumOutputs()*this.fBufferSize*this.fSampleSize;H.growMemoryTo(this.fInstance.memory,r);let a=this.fInstance.memory.buffer,i=new Int32Array(a),f=this.fSampleSize===4?new Float32Array(a):new Float64Array(a);if(this.getNumInputs()>0){for(let h=0;h<this.getNumInputs();h++)i[(this.fAudioInputs>>2)+h]=s+this.fBufferSize*this.fSampleSize*h;let l=i.subarray(this.fAudioInputs>>2,this.fAudioInputs+this.getNumInputs()*this.fPtrSize>>2);for(let h=0;h<this.getNumInputs();h++)this.fInChannels[h]=f.subarray(l[h]>>Math.log2(this.fSampleSize),l[h]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}if(this.getNumOutputs()>0){for(let h=0;h<this.getNumOutputs();h++)i[(this.fAudioOutputs>>2)+h]=n+this.fBufferSize*this.fSampleSize*h;let l=i.subarray(this.fAudioOutputs>>2,this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize>>2);for(let h=0;h<this.getNumOutputs();h++)this.fOutChannels[h]=f.subarray(l[h]>>Math.log2(this.fSampleSize),l[h]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}this.fHEAP32=i,this.fInBase=[];for(let l=0;l<this.getNumInputs();l++)this.fInBase[l]=i[(this.fAudioInputs>>2)+l];this.fOutBase=[];for(let l=0;l<this.getNumOutputs();l++)this.fOutBase[l]=i[(this.fAudioOutputs>>2)+l];return r}toString(){return`============== Mono Memory layout ==============\n        this.fBufferSize: ${this.fBufferSize}\n        this.fJSONDsp.size: ${this.fJSONDsp.size}\n        this.fAudioInputs: ${this.fAudioInputs}\n        this.fAudioOutputs: ${this.fAudioOutputs}\n        this.fDSP: ${this.fDSP}`}compute(t,s,n,r){if(this.fDestroyed)return!1;let a=this.blockFrames(r);if(!this.fProcessing)return this.applyEvents(n),!0;if(this.fFirstCall&&(this.initMemory(),this.fFirstCall=!1),typeof t=="function")t(this.fInChannels);else{if(this.getNumInputs()>0&&(!t||!t[0]||t[0].length===0))return this.applyEvents(n),!0;if(this.getNumOutputs()>0&&typeof s!="function"&&(!s||!s[0]||s[0].length===0))return this.applyEvents(n),!0;if(t!==void 0)for(let f=0;f<Math.min(this.getNumInputs(),t.length);f++)this.fInChannels[f].set(t[f])}this.fComputeHandler&&this.fComputeHandler(a),this.renderBlock(n,this.fRenderSlice,a),this.updateOutputs(),this.clearNonFinite();let i=this.fOutChannels;if(typeof s=="function")s(this.fOutChannels);else{for(let f=0;f<Math.min(this.getNumOutputs(),s.length);f++){let l=this.fOutChannels[f];s[f].set(l)}i=s}return this.fPlotHandler&&(this.fPlotHandler(i,this.fBufferNum++,this.fCachedEvents.length?this.fCachedEvents:void 0),this.fCachedEvents=[]),!0}metadata(t){super.metadata(t)}getNumInputs(){return this.fInstance.api.getNumInputs(this.fDSP)}getNumOutputs(){return this.fInstance.api.getNumOutputs(this.fDSP)}setParamValue(t,s){let n=this.findConvolve(t);if(n)return n.current=Math.trunc(s),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP);let r=this.fPathTable[t];if(r===void 0)return this.warnUnknownPath(t,"ignored");this.fPlotHandler&&this.fCachedEvents.push({type:"param",data:{path:t,value:s}}),this.fInstance.api.setParamValue(this.fDSP,r,s),this.callInputParamHandler(t,this.getParamValue(t))}getParamValue(t){let s=this.findConvolve(t);if(s)return s.current;let n=this.fPathTable[t];return n===void 0?(this.warnUnknownPath(t,"returning 0"),0):this.fInstance.api.getParamValue(this.fDSP,n)}getMeta(){return this.fJSONDsp}getJSON(){return this.fInstance.json}getDescriptors(){return this.fDescriptor}getUI(){return this.fJSONDsp.ui}};d(ae,"FaustMonoWebAudioDsp");var j=ae;oe({FaustBaseWebAudioDsp:H,FaustMonoWebAudioDsp:j,FaustWasmInstantiator:ue,FaustAudioWorkletProcessorCommunicator:G,FaustPolyWebAudioDsp:void 0,FaustWebAudioDspVoice:void 0},faustData);})();\n';
var polyProcessorSource = '(()=>{var be=Object.defineProperty;var d=(M,e)=>be(M,"name",{value:e,configurable:!0});var ge=d((M,e,t=!0)=>{let{registerProcessor:s,AudioWorkletProcessor:n,sampleRate:r}=globalThis,a=globalThis,i=128,u=d(A=>A>=128&&A<240?A&15:-1,"statusChannel"),c=d(A=>{switch(A.type){case"midi":return u(A.data[0]);case"wam-midi":return u(A.data.bytes[0]);case"ctrlChange":case"pitchWheel":case"keyOn":case"keyOff":return A.data[0];default:return-1}},"messageChannel"),h=-2,f=-1,m=d(()=>{},"kCancelled"),S=16,H=16,{FaustBaseWebAudioDsp:O,FaustWasmInstantiator:C,FaustAudioWorkletProcessorCommunicator:D}=M,{processorName:T,dspName:U,dspMeta:ce,effectMeta:ue,poly:$}=e,me=d(A=>{let k=["/gate","/freq","/gain","/key","/vel","/velocity"],l="address"in A&&!!k.find(o=>A.address.endsWith(o));return $&&l?null:A.type==="vslider"||A.type==="hslider"||A.type==="nentry"?{name:A.address,defaultValue:A.init||0,minValue:A.min||0,maxValue:A.max||0}:A.type==="button"||A.type==="checkbox"?{name:A.address,defaultValue:A.init||0,minValue:0,maxValue:1}:null},"analysePolyParameters"),Q=class Q extends n{constructor(l){super(l);this.paramValuesCache={};this.fNodeWrite=!1;this.fEventQueue=[];this.fEventSeq=0;this.fBlockEvents=[];this.fChangedFrames=[];this.fCommunicator=new D(this.port);let{parameterDescriptors:o}=this.constructor;o.forEach(v=>{this.paramValuesCache[v.name]=v.defaultValue||0});let{moduleId:p,instanceId:b}=l.processorOptions;!p||!b||(this.wamInfo={moduleId:p,instanceId:b})}static get parameterDescriptors(){let l=[],o=new Map,p=d(b=>v=>{let g=me(v);if(!g)return;let P=o.get(g.name);if(P===b)throw new Error(`Faust: control "${g.name}" is declared twice in the ${b}. Two widgets resolved to the same path, so one of them would be unreachable. Give them distinct labels or groups.`);if(P!==void 0)throw new Error(`Faust: control "${g.name}" is declared both in the ${P} and in the ${b}. A polyphonic DSP cannot share a control path between \\`process\\` and \\`effect\\`: setParamValue routes a path to one side only, so the other would keep its default. Declare it under a distinct path on each side and have the host write both.`);o.set(g.name,b),l.push(g)},"collect");return O.parseUI(ce.ui,p("voice")),ue&&O.parseUI(ue.ui,p("effect")),l}setupWamEventHandler(){var g;if(!this.wamInfo)return;let{moduleId:l,instanceId:o}=this.wamInfo,{webAudioModules:p}=globalThis,b=p.getModuleScope(l),v=(g=b==null?void 0:b.paramMgrProcessors)==null?void 0:g[o];v&&(v.handleEvent||(v.handleEvent=P=>{P.type==="wam-midi"&&this.atTime(P,()=>this.midiMessage(P.data.bytes))}))}messageFrame(l){let o=Number.isFinite(l.frame)?l.frame:Number.isFinite(l.time)?l.time*r:null;return o===null?null:Math.round(o)}atTime(l,o){let p=this.messageFrame(l);if(p===null){o();return}let b={frame:p,seq:this.fEventSeq++,channel:c(l),apply:d(()=>{try{o()}catch(g){console.error(`Faust: a message timed for frame ${p} threw and was dropped`,g)}},"apply")},v=this.fEventQueue.length;for(;v>0&&this.fEventQueue[v-1].frame>p;)v--;this.fEventQueue.splice(v,0,b)}flushEvents(){this.fEventQueue.length=0;for(let l of this.fBlockEvents)l.seq>=0&&(l.apply=m)}flushChannelEvents(l){let o=this.fEventQueue,p=0;for(let b=0;b<o.length;b++)o[b].channel!==l&&(o[p++]=o[b]);o.length=p;for(let b of this.fBlockEvents)b.seq>=0&&b.channel===l&&(b.apply=m)}acceptsMidiChannel(l){let o=this.fDSPCode.getMidiChannel();return o===0||l===o-1}isPanic(l){return l===120||l===123}collectAutomation(l,o,p){let b=this.fChangedFrames;b.length=0;let v=this.paramValuesCache[l];for(let F=0;F<o.length;F++)o[F]!==v&&(v=o[F],b.push(F));if(b.length===0)return;let g=b.length>S?H:1;for(let F=0;F<b.length;F+=g){let j=b[F];p.push(this.paramEvent(l,o[j],j))}let P=b.length-1;if(P%g){let F=b[P];p.push(this.paramEvent(l,o[F],F))}}paramEvent(l,o,p){return{frame:p,seq:h,apply:d(()=>this.setParamValue(l,o),"apply")}}collectEvents(l,o){let p=this.fBlockEvents;p.length=0;for(let g in l)this.collectAutomation(g,l[g],p);if(this.fCommunicator.getNewAccDataAvailable()){let g=this.fCommunicator.getAcc();if(g){this.fCommunicator.setNewAccDataAvailable(!1);let{invert:P,...F}=g;p.push({frame:0,seq:f,apply:d(()=>this.propagateAcc(F,P),"apply")})}}if(this.fCommunicator.getNewGyrDataAvailable()){let g=this.fCommunicator.getGyr();g&&(this.fCommunicator.setNewGyrDataAvailable(!1),p.push({frame:0,seq:f,apply:d(()=>this.propagateGyr(g),"apply")}))}let b=o+i,v=0;for(;this.fEventQueue.length&&this.fEventQueue[0].frame<b;){let g=this.fEventQueue.shift();g.frame=Math.max(0,g.frame-o),g.seq=v++,p.push(g)}return p.length>1&&p.sort((g,P)=>g.frame-P.frame||g.seq-P.seq),p}process(l,o,p){let b=this.collectEvents(p,a.currentFrame);return this.fDSPCode.compute(l[0],o[0],b)}handleMessageAux(l){let o=l.data;switch(o.type){case"midi":{this.atTime(o,()=>{let p=o.data[0]&15;o.data[0]>>4===11&&this.isPanic(o.data[1])&&this.acceptsMidiChannel(p)&&this.flushChannelEvents(p),this.midiMessage(o.data)});break}case"ctrlChange":{this.atTime(o,()=>{this.isPanic(o.data[1])&&this.flushChannelEvents(o.data[0]),this.ctrlChange(o.data[0],o.data[1],o.data[2])});break}case"midiChannel":{this.fDSPCode.setMidiChannel(o.data);break}case"pitchWheel":{this.atTime(o,()=>this.pitchWheel(o.data[0],o.data[1]));break}case"keyOn":{this.atTime(o,()=>this.keyOn(o.data[0],o.data[1],o.data[2]));break}case"keyOff":{this.atTime(o,()=>this.keyOff(o.data[0],o.data[1],o.data[2]));break}case"param":{this.atTime(o,()=>this.setParamValue(o.data.path,o.data.value));break}case"setPlotHandler":{o.data?this.fDSPCode.setPlotHandler((p,b,v)=>this.port.postMessage({type:"plot",value:p,index:b,events:v})):this.fDSPCode.setPlotHandler(null);break}case"setNonFiniteHandler":{this.fDSPCode.setNonFiniteHandler(o.data?()=>this.port.postMessage({type:"nonfinite"}):null);break}case"setupWamEventHandler":{this.setupWamEventHandler();break}case"init":{this.fDSPCode.init();break}case"instanceInit":{this.fDSPCode.instanceInit();break}case"instanceClear":{this.flushEvents(),this.fDSPCode.instanceClear();break}case"instanceConstants":{this.fDSPCode.instanceConstants();break}case"instanceResetUserInterface":{this.fDSPCode.instanceResetUserInterface();break}case"start":{this.fDSPCode.start();break}case"stop":{this.flushEvents(),this.fDSPCode.stop();break}case"destroy":{this.flushEvents(),this.port.close(),this.fDSPCode.destroy();break}default:break}}setParamValue(l,o){this.fNodeWrite=!0,this.fDSPCode.setParamValue(l,o),this.fNodeWrite=!1,this.paramValuesCache[l]=o}midiMessage(l){this.fDSPCode.midiMessage(l)}ctrlChange(l,o,p){this.fDSPCode.ctrlChange(l,o,p)}pitchWheel(l,o){this.fDSPCode.pitchWheel(l,o)}keyOn(l,o,p){this.fDSPCode.keyOn(l,o,p)}keyOff(l,o,p){this.fDSPCode.keyOff(l,o,p)}propagateAcc(l,o=!1){this.fDSPCode.propagateAcc(l,o)}propagateGyr(l){this.fDSPCode.propagateGyr(l)}};d(Q,"FaustAudioWorkletProcessor");let _=Q,Y=class Y extends _{constructor(l){super(l);this.handleMessageAux=d(l=>{super.handleMessageAux(l)},"handleMessageAux");let{FaustMonoWebAudioDsp:o}=M,{factory:p,sampleSize:b}=l.processorOptions,v=C.createSyncMonoDSPInstance(p);this.fDSPCode=new o(v,r,b,128,p.soundfiles),this.port.addEventListener("message",this.handleMessageAux),this.port.start(),this.fDSPCode.setOutputParamHandler((g,P)=>this.port.postMessage({path:g,value:P,type:"out-param"})),this.fDSPCode.setInputParamHandler((g,P)=>this.port.postMessage({path:g,value:P,type:"in-param",fromNode:this.fNodeWrite})),this.fDSPCode.start()}};d(Y,"FaustMonoAudioWorkletProcessor");let G=Y,Z=class Z extends _{constructor(l){super(l);this.handleMessageAux=d(l=>{if(l.data.type==="allNotesOff"){this.flushEvents(),this.allNotesOff(l.data.data);return}super.handleMessageAux(l)},"handleMessageAux");let{FaustPolyWebAudioDsp:o}=M,{voiceFactory:p,mixerModule:b,voices:v,effectFactory:g,sampleSize:P,stopLevel:F}=l.processorOptions,j=C.createSyncPolyDSPInstance(p,b,v,g),de={...g==null?void 0:g.soundfiles,...p.soundfiles};this.fDSPCode=new o(j,r,P,128,de,F),this.port.addEventListener("message",this.handleMessageAux),this.port.start(),this.fDSPCode.setOutputParamHandler((R,ee)=>this.port.postMessage({path:R,value:ee,type:"out-param"})),this.fDSPCode.setInputParamHandler((R,ee)=>this.port.postMessage({path:R,value:ee,type:"in-param",fromNode:this.fNodeWrite})),this.fDSPCode.setActiveVoicesHandler(R=>this.port.postMessage({value:R,type:"active-voices"})),this.fDSPCode.start()}keyOn(l,o,p){this.fDSPCode.keyOn(l,o,p)}keyOff(l,o,p){this.fDSPCode.keyOff(l,o,p)}allNotesOff(l){this.fDSPCode.allNotesOff(l)}};d(Z,"FaustPolyAudioWorkletProcessor");let J=Z,pe=$?J:G;if(t){let A=T||U||($?"mydsp_poly":"mydsp"),k=globalThis;k.__faustRegisteredProcessors||(k.__faustRegisteredProcessors=new Set),k.__faustRegisteredProcessors.has(A)||(s(A,pe),k.__faustRegisteredProcessors.add(A))}return $?J:G},"getFaustAudioWorkletProcessor"),fe=ge;var se=class se{constructor(e){this.port=e,this.supportSharedArrayBuffer=!!globalThis.SharedArrayBuffer,this.byteLength=4*Uint8Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT}initializeBuffer(e){let t=0;this.uin8Invert=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewAccData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewGyrData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.f32Acc=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT,this.f32Gyr=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT}setNewAccDataAvailable(e){this.uin8NewAccData&&(this.uin8NewAccData[0]=+e)}getNewAccDataAvailable(){var e;return!!((e=this.uin8NewAccData)!=null&&e[0])}setNewGyrDataAvailable(e){this.uin8NewGyrData&&(this.uin8NewGyrData[0]=+e)}getNewGyrDataAvailable(){var e;return!!((e=this.uin8NewGyrData)!=null&&e[0])}setAcc({x:e,y:t,z:s},n=!1){if(!this.supportSharedArrayBuffer){let r={type:"acc",data:{x:e,y:t,z:s},invert:n};this.port.postMessage(r)}this.uin8NewAccData&&(this.uin8Invert[0]=+n,this.f32Acc[0]=e,this.f32Acc[1]=t,this.f32Acc[2]=s,this.uin8NewAccData[0]=1)}getAcc(){if(!this.uin8NewAccData)return;let e=!!this.uin8Invert[0],[t,s,n]=this.f32Acc;return{x:t,y:s,z:n,invert:e}}setGyr({alpha:e,beta:t,gamma:s}){if(!this.supportSharedArrayBuffer){let n={type:"gyr",data:{alpha:e,beta:t,gamma:s}};this.port.postMessage(n)}this.uin8NewGyrData&&(this.f32Gyr[0]=e,this.f32Gyr[1]=t,this.f32Gyr[2]=s,this.uin8NewGyrData[0]=1)}getGyr(){if(!this.uin8NewGyrData)return;let[e,t,s]=this.f32Gyr;return{alpha:e,beta:t,gamma:s}}};d(se,"FaustAudioWorkletCommunicator");var te=se;var ne=class ne extends te{constructor(e){if(super(e),this.supportSharedArrayBuffer)this.port.addEventListener("message",t=>{let{data:s}=t;s.type==="initSab"&&this.initializeBuffer(s.sab)});else{let t=new ArrayBuffer(this.byteLength);this.initializeBuffer(t),this.port.addEventListener("message",s=>{let n=s.data;switch(n.type){case"acc":{this.setAcc(n.data,n.invert);break}case"gyr":{this.setGyr(n.data);break}default:break}})}}};d(ne,"FaustAudioWorkletProcessorCommunicator");var q=ne;var re=class re{constructor(e){this.fExports=e}compute(e,t,s,n){this.fExports.compute(e,t,s,n)}getNumInputs(e){return this.fExports.getNumInputs(e)}getNumOutputs(e){return this.fExports.getNumOutputs(e)}getParamValue(e,t){return this.fExports.getParamValue(e,t)}getSampleRate(e){return this.fExports.getSampleRate(e)}init(e,t){this.fExports.init(e,t)}instanceClear(e){this.fExports.instanceClear(e)}instanceConstants(e,t){this.fExports.instanceConstants(e,t)}instanceInit(e,t){this.fExports.instanceInit(e,t)}instanceResetUserInterface(e){this.fExports.instanceResetUserInterface(e)}prepare(e,t,s,n){var r,a,i;return(i=(a=(r=this.fExports).prepare)==null?void 0:a.call(r,e,t,s,n))!=null?i:0}setParamValue(e,t,s){this.fExports.setParamValue(e,t,s)}};d(re,"FaustDspInstance");var z=re;var ie=class ie{static createWasmImport(e){return{env:{memory:e||new WebAssembly.Memory({initial:100}),memoryBase:0,tableBase:0,_abs:Math.abs,_acosf:Math.acos,_asinf:Math.asin,_atanf:Math.atan,_atan2f:Math.atan2,_ceilf:Math.ceil,_cosf:Math.cos,_expf:Math.exp,_floorf:Math.floor,_fmodf:d((t,s)=>t%s,"_fmodf"),_logf:Math.log,_log10f:Math.log10,_max_f:Math.max,_min_f:Math.min,_remainderf:d((t,s)=>t-Math.round(t/s)*s,"_remainderf"),_powf:Math.pow,_roundf:Math.round,_sinf:Math.sin,_sqrtf:Math.sqrt,_tanf:Math.tan,_acoshf:Math.acosh,_asinhf:Math.asinh,_atanhf:Math.atanh,_coshf:Math.cosh,_sinhf:Math.sinh,_tanhf:Math.tanh,_isnanf:Number.isNaN,_isinff:d(t=>!isFinite(t),"_isinff"),_copysignf:d((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysignf"),_acos:Math.acos,_asin:Math.asin,_atan:Math.atan,_atan2:Math.atan2,_ceil:Math.ceil,_cos:Math.cos,_exp:Math.exp,_floor:Math.floor,_fmod:d((t,s)=>t%s,"_fmod"),_log:Math.log,_log10:Math.log10,_max_:Math.max,_min_:Math.min,_remainder:d((t,s)=>t-Math.round(t/s)*s,"_remainder"),_pow:Math.pow,_round:Math.round,_sin:Math.sin,_sqrt:Math.sqrt,_tan:Math.tan,_acosh:Math.acosh,_asinh:Math.asinh,_atanh:Math.atanh,_cosh:Math.cosh,_sinh:Math.sinh,_tanh:Math.tanh,_isnan:Number.isNaN,_isinf:d(t=>!isFinite(t),"_isinf"),_copysign:d((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysign"),table:new WebAssembly.Table({initial:0,element:"anyfunc"})}}}static createWasmMemoryPoly(e,t,s,n,r){let a=Math.max(4,e),i=t,u=d(f=>{let m=65536;for(;m<f;)m*=2;return m},"pow2limit"),c=n?n.size:0,h=u(c+s.size*a+(s.inputs+s.outputs*2)*(i+r*t))/65536;return h=Math.max(2,h),new WebAssembly.Memory({initial:h})}static createWasmMemoryMono(e,t,s){let n=e,r=(t.size+(t.inputs+t.outputs)*(n+s*e))/65536;return new WebAssembly.Memory({initial:r*2})}static createMonoDSPInstanceAux(e,t,s=null){let n=e.exports,r=new z(n);return{memory:s||e.exports.memory,api:r,json:t}}static createMemoryMono(e){let t=JSON.parse(e.json),s=t.compile_options.match("-double")?8:4;return this.createWasmMemoryMono(s,t,8192)}static createMemoryPoly(e,t,s){let n=JSON.parse(t.json),r=s&&s.json?JSON.parse(s.json):null,a=n.compile_options.match("-double")?8:4;return this.createWasmMemoryPoly(e,a,n,r,8192)}static createMixerAux(e,t){let s={imports:{print:console.log},memory:{memory:t}};return new WebAssembly.Instance(e,s).exports}static async loadDSPFactory(e,t){let s=await fetch(e);if(!s.ok)throw new Error(`=> exception raised while running loadDSPFactory, file not found: ${e}`);let n=await s.arrayBuffer(),r=await WebAssembly.compile(n),i=await(await fetch(t)).text(),h=JSON.parse(i).compile_options.indexOf("wasm-e")!==-1;return{cfactory:0,code:new Uint8Array(n),module:r,json:i,poly:h}}static async loadDSPMixer(e,t){let s=null;return t?s=new Uint8Array(t.readFile(e,{encoding:"binary"})):s=await(await fetch(e)).arrayBuffer(),WebAssembly.compile(s)}static async createAsyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=await WebAssembly.instantiate(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=await WebAssembly.instantiate(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static createSyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=new WebAssembly.Instance(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=new WebAssembly.Instance(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static async createAsyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),i=(await WebAssembly.instantiate(e.module,this.createWasmImport(r))).exports,u=new z(i),c=this.createMixerAux(t,r);if(n){let f=(await WebAssembly.instantiate(n.module,this.createWasmImport(r))).exports,m=new z(f);return{memory:r,voices:s,voiceAPI:u,effectAPI:m,mixerAPI:c,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:u,mixerAPI:c,voiceJSON:e.json}}static createSyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),i=new WebAssembly.Instance(e.module,this.createWasmImport(r)).exports,u=new z(i),c=this.createMixerAux(t,r);if(n){let f=new WebAssembly.Instance(n.module,this.createWasmImport(r)).exports,m=new z(f);return{memory:r,voices:s,voiceAPI:u,effectAPI:m,mixerAPI:c,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:u,mixerAPI:c,voiceJSON:e.json}}};d(ie,"FaustWasmInstantiator");var ae=ie,le=ae;function ye(M,e,t){if(e===t||M.length===0)return M;let s=t/e,n=Math.min(1,s)*.97,r=32/n,a=8.6,i=d(h=>{let f=1,m=1;for(let S=1;S<64&&(m*=h/(2*S)*(h/(2*S)),f+=m,!(m<1e-17*f));S++);return f},"bessel"),u=i(a),c=new Float32Array(Math.ceil(M.length*s));for(let h=0;h<c.length;h++){let f=h/s,m=Math.max(0,Math.ceil(f-r)),S=Math.min(M.length-1,Math.floor(f+r)),H=0;for(let O=m;O<=S;O++){let C=Math.PI*n*(f-O),D=(f-O)/r;Math.abs(D)>=1||(H+=M[O]*(C===0?1:Math.sin(C)/C)*i(a*Math.sqrt(1-D*D))/u)}c[h]=H*n}return c}d(ye,"resample");function he(M,e,t,s){let n=new Float64Array(e*t);if(!M||M.audioBuffer.length===0)return n;let r=M.sampleRate/s,a=Math.max(1,Math.min(t,Math.floor(s/1e3))),i=M.audioBuffer.map(u=>ye(u,M.sampleRate,s));for(let u=0;u<e;u++){let c=i[u%i.length],h=Math.min(c.length,t);for(let f=0;f<h;f++){let m=f-(t-a),S=c.length>t&&m>=0?.5*(1+Math.cos(Math.PI*(m+1)/a)):1;n[u*t+f]=c[f]*r*S}}return n}d(he,"convolveCoefficients");var y=class y{static convertToAxis(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;default:return console.error("Error: Axis not found value: "+e),0}}static convertToCurve(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;case 3:return 3;default:return console.error("Error: Curve not found value: "+e),0}}static get Range(){return this._Range||(this._Range=class{constructor(e,t){this.fLo=Math.min(e,t),this.fHi=Math.max(e,t)}clip(e){return e<this.fLo?this.fLo:e>this.fHi?this.fHi:e}}),this._Range}static get Interpolator(){return this._Interpolator||(this._Interpolator=class{constructor(e,t,s,n){this.fRange=new y.Range(e,t),t!==e?(this.fCoef=(n-s)/(t-e),this.fOffset=s-e*this.fCoef):(this.fCoef=0,this.fOffset=(s+n)/2)}returnMappedValue(e){let t=this.fRange.clip(e);return this.fOffset+t*this.fCoef}getLowHigh(e,t){return{amin:this.fRange.fLo,amax:this.fRange.fHi}}}),this._Interpolator}static get Interpolator3pt(){return this._Interpolator3pt||(this._Interpolator3pt=class{constructor(e,t,s,n,r,a){this.fSegment1=new y.Interpolator(e,t,n,r),this.fSegment2=new y.Interpolator(t,s,r,a),this.fMid=t}returnMappedValue(e){return e<this.fMid?this.fSegment1.returnMappedValue(e):this.fSegment2.returnMappedValue(e)}getMappingValues(e,t,s){let n=this.fSegment1.getLowHigh(e,t),r=this.fSegment2.getLowHigh(t,s);return{amin:n.amin,amid:r.amin,amax:r.amax}}}),this._Interpolator3pt}static get UpConverter(){return this._UpConverter||(this._UpConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,n,r,a),this.fF2A=new y.Interpolator3pt(n,r,a,e,t,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,n,r,a),this.fF2A=new y.Interpolator3pt(n,r,a,e,t,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpConverter}static get DownConverter(){return this._DownConverter||(this._DownConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,a,r,n),this.fF2A=new y.Interpolator3pt(n,r,a,s,t,e)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,a,r,n),this.fF2A=new y.Interpolator3pt(n,r,a,s,t,e)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownConverter}static get UpDownConverter(){return this._UpDownConverter||(this._UpDownConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,n,a,n),this.fF2A=new y.Interpolator(n,a,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,n,a,n),this.fF2A=new y.Interpolator(n,a,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpDownConverter}static get DownUpConverter(){return this._DownUpConverter||(this._DownUpConverter=class{constructor(e,t,s,n,r,a){this.fActive=!0;this.fA2F=new y.Interpolator3pt(e,t,s,a,n,a),this.fF2A=new y.Interpolator(n,a,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,a){this.fA2F=new y.Interpolator3pt(e,t,s,a,n,a),this.fF2A=new y.Interpolator(n,a,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownUpConverter}static buildHandler(e,t,s,n,r,a,i){switch(e){case 0:return new y.UpConverter(t,s,n,r,a,i);case 1:return new y.DownConverter(t,s,n,r,a,i);case 2:return new y.UpDownConverter(t,s,n,r,a,i);case 3:return new y.DownUpConverter(t,s,n,r,a,i);default:return new y.UpConverter(t,s,n,r,a,i)}}};d(y,"FaustSensors");var V=y;function E(...M){w.gDebug&&console.log(...M)}d(E,"debugLog");var oe=class oe{constructor(e,t){this.memory=e,this.allocatedBytes=t}alloc(e){let t=this.allocatedBytes+7&-8,s=t+e,n=this.memory.buffer.byteLength;if(s>n){let r=Math.ceil((s-n)/65536);E(`GROW: ${r} pages`),this.memory.grow(r)}return this.allocatedBytes=s,t}getBuffer(){return this.memory.buffer}getInt32Array(){return new Int32Array(this.memory.buffer)}getInt64Array(){return new BigInt64Array(this.memory.buffer)}getFloat32Array(){return new Float32Array(this.memory.buffer)}getFloat64Array(){return new Float64Array(this.memory.buffer)}};d(oe,"WasmAllocator");var K=oe,N=class N{static get MAX_SOUNDFILE_PARTS(){return 256}static get MAX_CHAN(){return 64}static get BUFFER_SIZE(){return 1024}static get SAMPLE_RATE(){return 44100}constructor(e,t,s,n,r,a){this.fSampleSize=t,this.fIntSize=this.fSampleSize,this.fPtrSize=4,this.fAllocator=e,E(`Soundfile constructor: curChan: ${s}, length: ${n}, totalParts: ${a}`),this.fPtr=e.alloc(4*this.fPtrSize+12),this.fLength=e.alloc(N.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fSR=e.alloc(N.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fOffset=e.alloc(N.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fBuffers=this.allocBuffers(s,n);let i=this.fAllocator.getInt32Array();i[this.fPtr>>2]=this.fBuffers,i[this.fPtr+this.fPtrSize>>2]=this.fLength,i[this.fPtr+2*this.fPtrSize>>2]=this.fSR,i[this.fPtr+3*this.fPtrSize>>2]=this.fOffset,i[this.fPtr+4*this.fPtrSize>>2]=s,i[this.fPtr+4*this.fPtrSize+4>>2]=a,i[this.fPtr+4*this.fPtrSize+8>>2]=this.fSampleSize===8?1:0;for(let u=0;u<s;u++){let c=i[(this.fBuffers>>2)+u];E(`allocBuffers AFTER: ${u} - ${c}`)}}allocBuffers(e,t){let s=this.fAllocator.alloc(e*this.fPtrSize);E(`allocBuffers buffers: ${s}`);for(let n=0;n<e;n++){let r=this.fAllocator.alloc(t*this.fSampleSize),a=this.fAllocator.getInt32Array();a[(s>>2)+n]=r}return s}copyToOut(e,t,s,n){if(this.fIntSize===4){let r=this.fAllocator.getInt32Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=n.audioBuffer[0].length,r[(this.fSR>>Math.log2(this.fIntSize))+e]=n.sampleRate,r[(this.fOffset>>Math.log2(this.fIntSize))+e]=s}else{let r=this.fAllocator.getInt64Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(n.audioBuffer[0].length),r[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(n.sampleRate),r[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(s)}E(`copyToOut: part: ${e}, maxChannels: ${t}, offset: ${s}, buffer: ${n}`),this.fSampleSize===8?this.copyToOutReal64(t,s,n):this.copyToOutReal32(t,s,n)}copyToOutReal32(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat32Array();for(let a=0;a<s.audioBuffer.length;a++){let i=s.audioBuffer[a],u=n[(this.fBuffers>>2)+a],c=u+t*this.fSampleSize>>Math.log2(this.fSampleSize),h=u+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize);E(`copyToOutReal32 begin: ${c}, end: ${h}, delta: ${h-c}`);let f=r.subarray(u+t*this.fSampleSize>>Math.log2(this.fSampleSize),u+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let m=0;m<i.length;m++)f[m]=i[m]}}copyToOutReal64(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat64Array();for(let a=0;a<s.audioBuffer.length;a++){let i=s.audioBuffer[a],u=n[(this.fBuffers>>2)+a],c=u+t*this.fSampleSize>>Math.log2(this.fSampleSize),h=u+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize);E(`copyToOutReal64 begin: ${c}, end: ${h}, delta: ${h-c}`);let f=r.subarray(u+t*this.fSampleSize>>Math.log2(this.fSampleSize),u+(t+i.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let m=0;m<i.length;m++)f[m]=i[m]}}emptyFile(e,t){if(this.fIntSize===4){let s=this.fAllocator.getInt32Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=N.BUFFER_SIZE,s[(this.fSR>>Math.log2(this.fIntSize))+e]=N.SAMPLE_RATE,s[(this.fOffset>>Math.log2(this.fIntSize))+e]=t}else{let s=this.fAllocator.getInt64Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(N.BUFFER_SIZE),s[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(N.SAMPLE_RATE),s[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(t)}return t+N.BUFFER_SIZE}displayMemory(e="",t=!1){console.log("Soundfile memory: "+e),console.log(`fPtr: ${this.fPtr}`),console.log(`fBuffers: ${this.fBuffers}`),console.log(`fLength: ${this.fLength}`),console.log(`fSR: ${this.fSR}`),console.log(`fOffset: ${this.fOffset}`);let s=this.fAllocator.getInt32Array();t&&console.log(`HEAP32: ${s}`),console.log(`HEAP32[this.fPtr >> 2]: ${s[this.fPtr>>2]}`),console.log(`HEAP32[(this.fPtr + ptrSize) >> 2]: ${s[this.fPtr+this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 2 * ptrSize) >> 2]: ${s[this.fPtr+2*this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 3 * ptrSize) >> 2]: ${s[this.fPtr+3*this.fPtrSize>>2]}`)}getPtr(){return this.fPtr}getHEAP32(){return this.fAllocator.getInt32Array()}getHEAPFloat32(){return this.fAllocator.getFloat32Array()}getHEAPFloat64(){return this.fAllocator.getFloat64Array()}};d(N,"Soundfile");var W=N,x=class x{constructor(e,t,s){this.fOutputHandler=null;this.fInputHandler=null;this.fComputeHandler=null;this.fNonFiniteHandler=null;this.fNonFiniteReported=!1;this.fPlotHandler=null;this.fCachedEvents=[];this.fBufferNum=0;this.fInChannels=[];this.fOutChannels=[];this.fOutputsTimer=5;this.fInputsItems=[];this.fOutputsItems=[];this.fDescriptor=[];this.fSoundfiles=[];this.fSoundfileBuffers={};this.fConvolves=[];this.fInBase=[];this.fOutBase=[];this.fPitchwheelLabel=[];this.fCtrlLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOnLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOffLabel=new Array(128).fill(null).map(()=>[]);this.fMidiChannel=0;this.fPathTable={};this.fUnknownPaths=new Set;this.fUICallback=d(e=>{var t,s,n;if(e.type==="hbargraph"||e.type==="vbargraph"){let r=d(a=>{this.fPathTable[a]===void 0&&(this.fPathTable[a]=e.index)},"registerPath");this.fOutputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label)}else if(e.type==="vslider"||e.type==="hslider"||e.type==="button"||e.type==="checkbox"||e.type==="nentry"){let r=d(u=>{this.fPathTable[u]===void 0&&(this.fPathTable[u]=e.index)},"registerPath");if(this.fInputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label),this.fDescriptor.push(e),!e.meta)return;let a=(t=e.min)!=null?t:0,i=(s=e.max)!=null?s:1;e.meta.forEach(u=>{let{midi:c,acc:h,gyr:f}=u;if(c){let m=c.trim();if(m==="pitchwheel"){let S=m.match(/^pitchwheel\\s(\\d+)/);S?this.fPitchwheelLabel.push({path:e.address,chan:parseInt(S[1]),min:a,max:i}):this.fPitchwheelLabel.push({path:e.address,chan:0,min:a,max:i})}else{let S=m.match(/^ctrl\\s(\\d+)\\s(\\d+)/),H=m.match(/^ctrl\\s(\\d+)/),O=m.match(/^key\\s+(\\d+)(?:\\s+(\\d+))?$/),C=m.match(/^keyon\\s+(\\d+)(?:\\s+(\\d+))?$/),D=m.match(/^keyoff\\s+(\\d+)(?:\\s+(\\d+))?$/);if(S)this.fCtrlLabel[parseInt(S[1])].push({path:e.address,chan:parseInt(S[2]),min:a,max:i});else if(H)this.fCtrlLabel[parseInt(H[1])].push({path:e.address,chan:0,min:a,max:i});else if(O){let T=parseInt(O[1]),U=O[2]?parseInt(O[2]):0;this.fMidiKeyLabel[T].push({path:e.address,chan:U,min:a,max:i})}else if(C){let T=parseInt(C[1]),U=C[2]?parseInt(C[2]):0;this.fMidiKeyOnLabel[T].push({path:e.address,chan:U,min:a,max:i})}else if(D){let T=parseInt(D[1]),U=D[2]?parseInt(D[2]):0;this.fMidiKeyOffLabel[T].push({path:e.address,chan:U,min:a,max:i})}}}if(h){let m=h.trim().split(" ").map(Number);this.setupAccHandler(e.address,V.convertToAxis(m[0]),V.convertToCurve(m[1]),m[2],m[3],m[4],e.min,e.init,e.max)}if(f){let m=f.trim().split(" ").map(Number);this.setupGyrHandler(e.address,V.convertToAxis(m[0]),V.convertToCurve(m[1]),m[2],m[3],m[4],e.min,e.init,e.max)}})}else if(e.type==="soundfile")this.fSoundfiles.push({name:e.label,url:e.url,index:e.index,basePtr:-1});else if(e.type==="convolve"){let r=(n=e.meta)==null?void 0:n.find(a=>a.clock_ratio);this.fConvolves.push({paths:[e.address,e.shortname,e.label],files:x.splitSoundfileNames(e.url),channels:e.channels,length:e.length,dataBytes:e.data_bytes,index:e.index,ratio:r?Number(r.clock_ratio):1,data:0,current:0})}},"fUICallback");this.fProcessing=!1;this.fDestroyed=!1;this.fFirstCall=!0;this.fBufferSize=t,this.fPtrSize=e,this.fSampleSize=e,this.fSoundfileBuffers=s,this.fAcc={x:[],y:[],z:[]},this.fGyr={x:[],y:[],z:[]}}warnUnknownPath(e,t){this.fUnknownPaths.has(e)||(this.fUnknownPaths.add(e),console.warn(`Faust: unknown parameter path "${e}", ${t}. Use getParams() for the list of valid paths.`))}renderBlock(e,t,s=this.fBufferSize){if(!e||e.length===0){s>0&&t(0,s);return}let n=0;for(let r=0;r<e.length;r++){let a=e[r],i=Math.min(Math.max(a.frame,0),s);i>n&&(t(n,i-n),n=i),a.apply()}n<s&&t(n,s-n)}applyEvents(e){if(e)for(let t=0;t<e.length;t++)e[t].apply()}setInputOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t}setBufferOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t;for(let s=0;s<this.fOutBase.length;s++)this.fHEAP32[(this.fAudioOutputs>>2)+s]=this.fOutBase[s]+t}static remap(e,t,s,n,r){return(e-t)/(s-t)*(r-n)+n}static parseUI(e,t){e.forEach(s=>this.parseGroup(s,t))}static parseGroup(e,t){e.items&&this.parseItems(e.items,t)}static parseItems(e,t){e.forEach(s=>this.parseItem(s,t))}static parseItem(e,t){e.type==="vgroup"||e.type==="hgroup"||e.type==="tgroup"?this.parseItems(e.items,t):t(e)}static splitSoundfileNames(e){return e.replace(/^\\{|\\}$/g,"").split(";").map(s=>s.length<=2?"":s.substring(1,s.length-1)).map(s=>s.trim()).filter(s=>s.length>0)}get hasAccInput(){return this.fAcc.x.length+this.fAcc.y.length+this.fAcc.z.length>0}propagateAcc(e,t=!1){let{x:s,y:n,z:r}=e;t?(s!==null&&this.fAcc.x.forEach(a=>a(-s)),n!==null&&this.fAcc.y.forEach(a=>a(-n)),r!==null&&this.fAcc.z.forEach(a=>a(-r))):(s!==null&&this.fAcc.x.forEach(a=>a(s)),n!==null&&this.fAcc.y.forEach(a=>a(n)),r!==null&&this.fAcc.z.forEach(a=>a(r)))}get hasGyrInput(){return this.fGyr.x.length+this.fGyr.y.length+this.fGyr.z.length>0}propagateGyr(e){let{alpha:t,beta:s,gamma:n}=e;t!==null&&this.fGyr.x.forEach(r=>r(t)),s!==null&&this.fGyr.y.forEach(r=>r(s)),n!==null&&this.fGyr.z.forEach(r=>r(n))}setupAccHandler(e,t,s,n,r,a,i,u,c){let h=V.buildHandler(s,n,r,a,i,u,c);switch(t){case 0:this.fAcc.x.push(f=>this.setParamValue(e,h.uiToFaust(f)));break;case 1:this.fAcc.y.push(f=>this.setParamValue(e,h.uiToFaust(f)));break;case 2:this.fAcc.z.push(f=>this.setParamValue(e,h.uiToFaust(f)));break}}setupGyrHandler(e,t,s,n,r,a,i,u,c){let h=V.buildHandler(s,n,r,a,i,u,c);switch(t){case 0:this.fGyr.x.push(f=>this.setParamValue(e,h.uiToFaust(f)));break;case 1:this.fGyr.y.push(f=>this.setParamValue(e,h.uiToFaust(f)));break;case 2:this.fGyr.z.push(f=>this.setParamValue(e,h.uiToFaust(f)));break}}static extractUrlsFromMeta(e){let t=e.meta.find(s=>s.soundfiles!==void 0);return t?t.soundfiles.split(";").filter(s=>s!==""):[]}loadSoundfile(e,t,s,n){E(`Soundfile ${s} paths: ${n}`);let r=x.splitSoundfileNames(n),a=this.fSoundfiles.find(i=>i.url===n);if(!a)throw new Error(`Soundfile with ${n} cannot be found !}`);if(a.basePtr!==-1){let i=e.getInt32Array();E(`Soundfile CACHE ${n}} : ${s} loaded at ${a.basePtr} in wasm memory with index ${a.index}`),i[t+a.index>>2]=a.basePtr}else{let i=this.createSoundfile(e,r,this.fSoundfileBuffers);if(i){let u=i.getHEAP32();a.basePtr=i.getPtr(),E(`Soundfile ${s} loaded at ${a.basePtr} in wasm memory with index ${a.index}`),u[t+a.index>>2]=a.basePtr}else console.log(`Soundfile ${s} for ${n} cannot be created !}`)}}createSoundfile(e,t,s,n){let r=1,a=0;for(let c of t){let h=0,f=0,m=s==null?void 0:s[c];m?(h=m.audioBuffer.length,f=m.audioBuffer[0].length):(f=W.BUFFER_SIZE,h=1),r=Math.max(r,h),a+=f}a+=(W.MAX_SOUNDFILE_PARTS-t.length)*W.BUFFER_SIZE;let i=new W(e,this.fSampleSize,r,a,r,t.length),u=0;for(let c=0;c<t.length;c++){let h=t[c],f=s==null?void 0:s[h];f?(i.copyToOut(c,r,u,f),u+=f.audioBuffer[0].length):u=i.emptyFile(c,u)}for(let c=t.length;c<W.MAX_SOUNDFILE_PARTS;c++)u=i.emptyFile(c,u);return i}initSoundfileMemory(e,t){for(let{name:s,url:n}of this.fSoundfiles)this.loadSoundfile(e,t,s,n)}prepareConvolves(e,t,s,n,r){for(let a of e){let{channels:i,length:u,dataBytes:c,files:h}=a,f=t.alloc(8*i*u),m=t.alloc(c*h.length+56);a.data=m+63&-64,h.forEach((S,H)=>{var C,D;if(new Float64Array(s.buffer,f,i*u).set(he((C=this.fSoundfileBuffers)==null?void 0:C[S],i,u,r*a.ratio)),!((D=n.prepare)==null?void 0:D.call(n,0,a.index,f,a.data+H*c)))throw new Error(`Response ${S} cannot be prepared !`)})}}installConvolves(e,t,s){if(e.length===0)return;let n=new Int32Array(t.buffer);for(let{index:r,data:a,files:i,current:u}of e)n.set([u,i.length,a],s+r>>2)}findConvolve(e){return this.fConvolves.find(t=>t.paths.includes(e))}updateOutputs(){this.fOutputsItems.length>0&&this.fOutputHandler&&this.fOutputsTimer--===0&&(this.fOutputsTimer=5,this.fOutputsItems.forEach(e=>{var t;return(t=this.fOutputHandler)==null?void 0:t.call(this,e,this.getParamValue(e))}))}metadata(e){this.fJSONDsp.meta&&this.fJSONDsp.meta.forEach(t=>e(Object.keys(t)[0],t[Object.keys(t)[0]]))}compute(e,t,s,n){return!1}static growMemoryTo(e,t){let s=e.buffer.byteLength;t>s&&e.grow(Math.ceil((t-s)/65536))}blockFrames(e){if(e===void 0)return this.fBufferSize;if(!Number.isInteger(e)||e<0||e>this.fBufferSize)throw new RangeError(`compute: count must be a whole number of frames in [0, ${this.fBufferSize}], not ${e}`);return e}setOutputParamHandler(e){this.fOutputHandler=e}getOutputParamHandler(){return this.fOutputHandler}callOutputParamHandler(e,t){this.fOutputHandler&&this.fOutputHandler(e,t)}setInputParamHandler(e){this.fInputHandler=e}getInputParamHandler(){return this.fInputHandler}callInputParamHandler(e,t){this.fInputHandler&&this.fInputHandler(e,t)}setComputeHandler(e){this.fComputeHandler=e}getComputeHandler(){return this.fComputeHandler}setPlotHandler(e){this.fPlotHandler=e}getPlotHandler(){return this.fPlotHandler}setNonFiniteHandler(e){this.fNonFiniteHandler=e}getNonFiniteHandler(){return this.fNonFiniteHandler}clearNonFinite(){if(!this.fNonFiniteHandler)return;let e=!1,t=this.getNumOutputs();for(let s=0;s<t;s++){let n=this.fOutChannels[s],r=0;for(let a=0;a<n.length;a++)r+=n[a];if(r-r!==0)for(let a=0;a<n.length;a++){let i=n[a];i-i!==0&&(n[a]=0,e=!0)}}e&&!this.fNonFiniteReported&&(this.fNonFiniteReported=!0,this.fNonFiniteHandler())}getNumInputs(){return-1}getNumOutputs(){return-1}static parseMidiChannel(e){if(!e)return 0;let t,s="";for(let r of e)if(typeof r.options=="string"){let a=r.options.match(/\\[midichannel:([^\\]]*)\\]/);a&&(t=a[1],s="[midichannel] option")}if(t===void 0)for(let r of e)typeof r.midichannel=="string"&&(t=r.midichannel,s="midichannel metadata");if(t===void 0||t.trim()==="")return 0;let n=/^\\s*\\d+\\s*$/.test(t)?Number(t):NaN;return n>=0&&n<=16?n:(console.warn(`Faust: invalid MIDI channel \'${t}\' in ${s}: should be in 1..16, or 0 for all channels`),0)}setMidiChannel(e){this.fMidiChannel=Number.isInteger(e)&&e>=0&&e<=16?e:0}getMidiChannel(){return this.fMidiChannel}acceptMidiStatus(e){return this.fMidiChannel===0||e>=240||(e&15)===this.fMidiChannel-1}midiMessage(e){if(!this.acceptMidiStatus(e[0]))return;this.fPlotHandler&&this.fCachedEvents.push({data:e,type:"midi"});let t=e[0]>>4,s=e[0]&15,n=e[1],r=e[2];if(t===11)return this.ctrlChange(s,n,r);if(t===14)return this.pitchWheel(s,r*128+n);if(t===9)return r>0?this.keyOn(s,n,r):this.keyOff(s,n,r);if(t===8)return this.keyOff(s,n,r)}ctrlChange(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"ctrlChange",data:[e,t,s]}),this.fCtrlLabel[t].length&&this.fCtrlLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,x.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOn(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOn",data:[e,t,s]}),this.fMidiKeyOnLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,x.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,x.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOff(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOff",data:[e,t,s]}),this.fMidiKeyOffLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,x.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:a}=n;(a===0||e===a-1)&&(this.setParamValue(r,0),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}pitchWheel(e,t){this.fPlotHandler&&this.fCachedEvents.push({type:"pitchWheel",data:[e,t]}),this.fPitchwheelLabel.forEach(s=>{let{path:n,chan:r}=s;(r===0||e===r-1)&&(this.setParamValue(n,x.remap(t,0,16383,s.min,s.max)),this.fOutputHandler&&this.fOutputHandler(n,this.getParamValue(n)))})}setParamValue(e,t){}getParamValue(e){return 0}getParams(){return this.fInputsItems}getMeta(){return this.fJSONDsp}getJSON(){return JSON.stringify(this.getMeta())}getUI(){return this.fJSONDsp.ui}getDescriptors(){return this.fDescriptor}hasSoundfiles(){return this.fSoundfiles.length>0}startSensors(){this.startSensors()}stopSensors(){this.stopSensors()}init(){}instanceInit(){}instanceClear(){}instanceConstants(){}instanceResetUserInterface(){}start(){this.fProcessing=!0}stop(){this.fProcessing=!1}destroy(){this.fDestroyed=!0,this.fOutputHandler=null,this.fInputHandler=null,this.fComputeHandler=null,this.fPlotHandler=null}};d(x,"FaustBaseWebAudioDsp"),x.gDebug=!1;var w=x;var B=class B{constructor(e,t,s,n,r){this.fFreqLabel=[];this.fGateLabel=[];this.fGainLabel=[];this.fKeyLabel=[];this.fVelLabel=[];this.fCurNote=B.kFreeVoice;this.fNextNote=-1;this.fNextVel=-1;this.fChannel=0;this.fDate=0;this.fLevel=0;this.fDSP=e,this.fAPI=t,this.fSampleRate=r,this.init(r),this.extractPaths(s,n)}static get kActiveVoice(){return 0}static get kFreeVoice(){return-1}static get kReleaseVoice(){return-2}static get kLegatoVoice(){return-3}static get kNoVoice(){return-4}static get VOICE_STOP_LEVEL(){return 3162e-8}static midiToFreq(e){return 440*2**((e-69)/12)}static normalizeVelocity(e){return e/127}init(e){this.fAPI.init(this.fDSP,e)}instanceInit(){this.fAPI.instanceInit(this.fDSP,this.fSampleRate)}instanceClear(){this.fAPI.instanceClear(this.fDSP)}instanceConstants(){this.fAPI.instanceConstants(this.fDSP,this.fSampleRate)}instanceResetUserInterface(){this.fAPI.instanceResetUserInterface(this.fDSP)}extractPaths(e,t){e.forEach(s=>{s.endsWith("/gate")?this.fGateLabel.push(t[s]):s.endsWith("/freq")?this.fFreqLabel.push(t[s]):s.endsWith("/key")?this.fKeyLabel.push(t[s]):s.endsWith("/gain")?this.fGainLabel.push(t[s]):(s.endsWith("/vel")||s.endsWith("/velocity"))&&this.fVelLabel.push(t[s])})}keyOn(e,t,s=!1){s?(this.fNextNote=e,this.fNextVel=t):(this.fFreqLabel.forEach(n=>this.fAPI.setParamValue(this.fDSP,n,B.midiToFreq(e))),this.fGateLabel.forEach(n=>this.fAPI.setParamValue(this.fDSP,n,1)),this.fGainLabel.forEach(n=>this.fAPI.setParamValue(this.fDSP,n,B.normalizeVelocity(t))),this.fKeyLabel.forEach(n=>this.fAPI.setParamValue(this.fDSP,n,e)),this.fVelLabel.forEach(n=>this.fAPI.setParamValue(this.fDSP,n,t)),this.fCurNote=e)}keyOff(e=!1){this.fGateLabel.forEach(t=>this.fAPI.setParamValue(this.fDSP,t,0)),e?this.fCurNote=B.kFreeVoice:this.fCurNote=B.kReleaseVoice}computeLegato(e,t,s,n,r){let a=e>>1;this.fGateLabel.forEach(i=>this.fAPI.setParamValue(this.fDSP,i,0)),this.fAPI.compute(this.fDSP,a,t,s),this.keyOn(this.fNextNote,this.fNextVel),r==null||r(),this.fAPI.compute(this.fDSP,e-a,t,n)}compute(e,t,s){this.fAPI.compute(this.fDSP,e,t,s)}setParamValue(e,t){this.fAPI.setParamValue(this.fDSP,e,t)}getParamValue(e){return this.fAPI.getParamValue(this.fDSP,e)}};d(B,"FaustWebAudioDspVoice");var I=B,L=class L extends w{constructor(t,s,n,r,a,i=I.VOICE_STOP_LEVEL){super(n,r,a);this.fVoiceConvolves=0;this.fMixingBase=[];this.fStolen=[];this.fActiveVoices=0;this.fActiveVoicesHandler=null;this.fStopLevel=I.VOICE_STOP_LEVEL;this.fRenderSlice=d((t,s)=>{this.setBufferOffset(t),this.setMixingOffset(t,s),this.fVoiceTable.forEach(n=>{if(n.fCurNote===I.kFreeVoice||this.fStolen.length&&this.fStolen.indexOf(n)!==-1)return;n.compute(s,this.fAudioInputs,this.fAudioMixing);let r=this.fInstance.mixerAPI.mixCheckVoice(s,this.getNumOutputs(),this.fAudioMixing,this.fAudioOutputs);r>n.fLevel&&(n.fLevel=r)}),this.fInstance.effectAPI&&this.fInstance.effectAPI.compute(this.fEffect,s,this.fAudioOutputs,this.fAudioOutputs)},"fRenderSlice");this.fDate=0;this.fInstance=t,this.fSampleRate=s,typeof i=="number"&&i>0&&i<=.01?this.fStopLevel=i:console.warn(`Invalid stop level ${i}, using default`),this.fJSONDsp=JSON.parse(this.fInstance.voiceJSON),this.fMidiChannel=w.parseMidiChannel(this.fJSONDsp.meta),this.fJSONEffect=this.fInstance.effectAPI&&this.fInstance.effectJSON?JSON.parse(this.fInstance.effectJSON):null,w.parseUI(this.fJSONDsp.ui,this.fUICallback),this.fVoiceConvolves=this.fConvolves.length,this.fJSONEffect&&w.parseUI(this.fJSONEffect.ui,this.fUICallback),this.fEndMemory=this.initMemory(),this.fVoiceTable=[];for(let u=0;u<this.fInstance.voices;u++)this.fVoiceTable.push(new I(this.fJSONDsp.size*u,this.fInstance.voiceAPI,this.fInputsItems,this.fPathTable,s));if(this.fInstance.effectAPI&&this.fInstance.effectAPI.init(this.fEffect,s),this.fSoundfiles.length>0){let u=new K(this.fInstance.memory,this.fEndMemory);for(let c=0;c<this.fInstance.voices;c++)this.initSoundfileMemory(u,this.fJSONDsp.size*c)}if(this.fConvolves.length>0){let u=new K(this.fInstance.memory,this.fSoundfiles.length>0?this.fInstance.memory.buffer.byteLength:this.fEndMemory),{memory:c,voiceAPI:h,effectAPI:f}=this.fInstance;this.prepareConvolves(this.fConvolves.slice(0,this.fVoiceConvolves),u,c,h,s),f&&this.prepareConvolves(this.fConvolves.slice(this.fVoiceConvolves),u,c,f,s),this.installAllConvolves()}}renderStolenVoices(t){let s=this.fStolen;s.length=0,this.fVoiceTable.forEach(n=>{n.fCurNote===I.kLegatoVoice&&(s.push(n),n.computeLegato(t,this.fAudioInputs,this.fAudioMixing,this.fAudioMixingHalf,()=>this.setInputOffset(t>>1)),this.setInputOffset(0),this.fInstance.mixerAPI.fadeOut(t>>1,this.getNumOutputs(),this.fAudioMixing),this.fadeIn(t-(t>>1),this.getNumOutputs(),this.fAudioMixingHalf),n.fLevel=this.fInstance.mixerAPI.mixCheckVoice(t,this.getNumOutputs(),this.fAudioMixing,this.fAudioOutputs))})}fadeIn(t,s,n){let r=Math.log2(this.fSampleSize),a=this.fHEAPF;for(let i=0;i<s;i++){let u=this.fHEAP32[(n>>2)+i]>>r;for(let c=0;c<t;c++)a[u+c]*=(c+1)/t}}setMixingOffset(t,s){let n=t*this.fSampleSize,r=(t+(s>>1))*this.fSampleSize;for(let a=0;a<this.fMixingBase.length;a++)this.fHEAP32[(this.fAudioMixing>>2)+a]=this.fMixingBase[a]+n,this.fHEAP32[(this.fAudioMixingHalf>>2)+a]=this.fMixingBase[a]+r}installAllConvolves(){let{memory:t,voices:s}=this.fInstance,n=this.fConvolves.slice(0,this.fVoiceConvolves);for(let r=0;r<s;r++)this.installConvolves(n,t,this.fJSONDsp.size*r);this.installConvolves(this.fConvolves.slice(this.fVoiceConvolves),t,this.fEffect)}init(){this.fVoiceTable.forEach(t=>t.init(this.fSampleRate)),this.fInstance.effectAPI&&this.fInstance.effectAPI.init(this.fEffect,this.fSampleRate),this.installAllConvolves()}instanceInit(){this.fVoiceTable.forEach(t=>t.instanceInit()),this.fInstance.effectAPI&&this.fInstance.effectAPI.instanceInit(this.fEffect,this.fSampleRate)}instanceClear(){this.fVoiceTable.forEach(t=>t.instanceClear()),this.fInstance.effectAPI&&this.fInstance.effectAPI.instanceClear(this.fEffect)}instanceConstants(){this.fVoiceTable.forEach(t=>t.instanceConstants()),this.fInstance.effectAPI&&this.fInstance.effectAPI.instanceConstants(this.fEffect,this.fSampleRate)}instanceResetUserInterface(){this.fVoiceTable.forEach(t=>t.instanceResetUserInterface()),this.fInstance.effectAPI&&this.fInstance.effectAPI.instanceResetUserInterface(this.fEffect)}initMemory(){this.fEffect=this.fJSONDsp.size*this.fInstance.voices;let t=this.fEffect+(this.fJSONEffect?this.fJSONEffect.size:0);this.fAudioInputs=t,this.fAudioOutputs=this.fAudioInputs+this.getNumInputs()*this.fPtrSize,this.fAudioMixing=this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize,this.fAudioMixingHalf=this.fAudioMixing+this.getNumOutputs()*this.fPtrSize;let s=this.fAudioMixingHalf+this.getNumOutputs()*this.fPtrSize,n=s+this.getNumInputs()*this.fBufferSize*this.fSampleSize,r=n+this.getNumOutputs()*this.fBufferSize*this.fSampleSize,a=r+this.getNumOutputs()*this.fBufferSize*this.fSampleSize;w.growMemoryTo(this.fInstance.memory,a);let i=this.fInstance.memory.buffer,u=new Int32Array(i),c=this.fSampleSize===4?new Float32Array(i):new Float64Array(i);if(this.getNumInputs()>0){for(let f=0;f<this.getNumInputs();f++)u[(this.fAudioInputs>>2)+f]=s+this.fBufferSize*this.fSampleSize*f;let h=u.subarray(this.fAudioInputs>>2,this.fAudioInputs+this.getNumInputs()*this.fPtrSize>>2);for(let f=0;f<this.getNumInputs();f++)this.fInChannels[f]=c.subarray(h[f]>>Math.log2(this.fSampleSize),h[f]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}if(this.getNumOutputs()>0){for(let f=0;f<this.getNumOutputs();f++)u[(this.fAudioOutputs>>2)+f]=n+this.fBufferSize*this.fSampleSize*f,u[(this.fAudioMixing>>2)+f]=r+this.fBufferSize*this.fSampleSize*f,u[(this.fAudioMixingHalf>>2)+f]=r+this.fBufferSize*this.fSampleSize*f+this.fBufferSize/2*this.fSampleSize;let h=u.subarray(this.fAudioOutputs>>2,this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize>>2);for(let f=0;f<this.getNumOutputs();f++)this.fOutChannels[f]=c.subarray(h[f]>>Math.log2(this.fSampleSize),h[f]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}this.fHEAP32=u,this.fInBase=[];for(let h=0;h<this.getNumInputs();h++)this.fInBase[h]=u[(this.fAudioInputs>>2)+h];this.fHEAPF=c,this.fOutBase=[],this.fMixingBase=[];for(let h=0;h<this.getNumOutputs();h++)this.fOutBase[h]=u[(this.fAudioOutputs>>2)+h],this.fMixingBase[h]=u[(this.fAudioMixing>>2)+h];return a}toString(){return`============== Poly Memory layout ==============\n        this.fBufferSize: ${this.fBufferSize}\n        this.fJSONDsp.size: ${this.fJSONDsp.size}\n        this.fAudioInputs: ${this.fAudioInputs}\n        this.fAudioOutputs: ${this.fAudioOutputs}\n        this.fAudioMixing: ${this.fAudioMixing}\n        this.fAudioMixingHalf: ${this.fAudioMixingHalf}`}allocVoice(t,s){return this.fVoiceTable[t].fDate=this.fDate++,this.fVoiceTable[t].fCurNote=s,t}getPlayingVoice(t,s){let n=I.kNoVoice,r=Number.MAX_VALUE;for(let a=0;a<this.fInstance.voices;a++){if(this.fVoiceTable[a].fChannel!==t)continue;let i=this.fVoiceTable[a].fCurNote,u=this.fVoiceTable[a].fNextNote;(i===s||i===I.kLegatoVoice&&u===s)&&this.fVoiceTable[a].fDate<r&&(r=this.fVoiceTable[a].fDate,n=a)}return n}getFreeVoice(){for(let a=0;a<this.fInstance.voices;a++)if(this.fVoiceTable[a].fCurNote===I.kFreeVoice)return this.allocVoice(a,I.kActiveVoice);let t=I.kNoVoice,s=I.kNoVoice,n=Number.MAX_VALUE,r=Number.MAX_VALUE;for(let a=0;a<this.fInstance.voices;a++)this.fVoiceTable[a].fCurNote===I.kReleaseVoice?this.fVoiceTable[a].fDate<n&&(n=this.fVoiceTable[a].fDate,t=a):this.fVoiceTable[a].fDate<r&&(r=this.fVoiceTable[a].fDate,s=a);return n!==Number.MAX_VALUE?(E(`Steal release voice : voice_date = ${this.fVoiceTable[t].fDate} voice = ${t}`),this.allocVoice(t,I.kLegatoVoice)):r!==Number.MAX_VALUE?(E(`Steal playing voice : voice_date = ${this.fVoiceTable[s].fDate} voice = ${s}`),this.allocVoice(s,I.kLegatoVoice)):I.kNoVoice}compute(t,s,n,r){if(this.fDestroyed)return!1;let a=this.blockFrames(r);if(this.fFirstCall&&(this.initMemory(),this.fFirstCall=!1),!this.fProcessing)return this.applyEvents(n),!0;if(this.getNumInputs()>0&&(!t||!t[0]||t[0].length===0))return this.applyEvents(n),!0;if(this.getNumOutputs()>0&&(!s||!s[0]||s[0].length===0))return this.applyEvents(n),!0;if(t!==void 0)for(let i=0;i<Math.min(this.getNumInputs(),t.length);++i)this.fInChannels[i].set(t[i]);if(this.fComputeHandler&&this.fComputeHandler(a),this.setBufferOffset(0),this.setMixingOffset(0,a),this.fInstance.mixerAPI.clearOutput(a,this.getNumOutputs(),this.fAudioOutputs),this.fVoiceTable.forEach(i=>i.fLevel=0),this.renderStolenVoices(a),this.renderBlock(n,this.fRenderSlice,a),this.fVoiceTable.forEach(i=>{i.fCurNote===I.kReleaseVoice&&i.fLevel<this.fStopLevel&&(i.fCurNote=I.kFreeVoice)}),this.fActiveVoicesHandler){let i=this.getNumActiveVoices();i!==this.fActiveVoices&&(this.fActiveVoices=i,this.fActiveVoicesHandler(i))}if(this.updateOutputs(),this.clearNonFinite(),s!==void 0){for(let i=0;i<Math.min(this.getNumOutputs(),s.length);i++){let u=this.fOutChannels[i];s[i].set(u)}this.fPlotHandler&&(this.fPlotHandler(s,this.fBufferNum++,this.fCachedEvents.length?this.fCachedEvents:void 0),this.fCachedEvents=[])}return!0}getNumInputs(){return this.fInstance.voiceAPI.getNumInputs(0)}getNumOutputs(){return this.fInstance.voiceAPI.getNumOutputs(0)}static findPath(t,s){if(typeof t!="object")return!1;if(t.address)return t.address===s;for(let n in t)if(L.findPath(t[n],s))return!0;return!1}setParamValue(t,s){let n=this.findConvolve(t);if(n)return n.current=Math.trunc(s),this.installAllConvolves();let r=this.fPathTable[t];if(r===void 0)return this.warnUnknownPath(t,"ignored");this.fPlotHandler&&this.fCachedEvents.push({type:"param",data:{path:t,value:s}}),this.fJSONEffect&&L.findPath(this.fJSONEffect.ui,t)&&this.fInstance.effectAPI?this.fInstance.effectAPI.setParamValue(this.fEffect,r,s):this.fVoiceTable.forEach(a=>a.setParamValue(r,s)),this.callInputParamHandler(t,this.getParamValue(t))}getParamValue(t){let s=this.findConvolve(t);if(s)return s.current;let n=this.fPathTable[t];return n===void 0?(this.warnUnknownPath(t,"returning 0"),0):this.fJSONEffect&&L.findPath(this.fJSONEffect.ui,t)&&this.fInstance.effectAPI?this.fInstance.effectAPI.getParamValue(this.fEffect,n):this.fVoiceTable[0].getParamValue(n)}getMeta(){let t=this.fJSONDsp,s=this.fJSONEffect,n={...t};return s?n.ui=[{type:"tgroup",label:"Sequencer",items:[{type:"vgroup",label:"Instrument",items:t.ui},{type:"vgroup",label:"Effect",items:s.ui}]}]:n.ui=[{type:"tgroup",label:"Polyphonic",items:[{type:"vgroup",label:"Voices",items:t.ui}]}],n}getJSON(){return JSON.stringify(this.getMeta())}getUI(){return this.getMeta().ui}getDescriptors(){return this.fDescriptor}midiMessage(t){if(!this.acceptMidiStatus(t[0]))return;let s=t[0]>>4,n=t[0]&15,r=t[1],a=t[2];if(s===8||s===9&&a===0)return this.keyOff(n,r,a);if(s===9)return this.keyOn(n,r,a);super.midiMessage(t)}ctrlChange(t,s,n){s===123?this.channelNotesOff(t,!1):s===120?this.channelNotesOff(t,!0):super.ctrlChange(t,s,n)}channelNotesOff(t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"ctrlChange",data:[t,s?120:123,0]});for(let n=0;n<this.fVoiceTable.length;n++){let r=this.fVoiceTable[n];r.fChannel===t&&r.fCurNote!==I.kFreeVoice&&r.keyOff(s)}}keyOn(t,s,n){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOn",data:[t,s,n]});let r=this.getFreeVoice();this.fVoiceTable[r].fChannel=t,this.fVoiceTable[r].keyOn(s,n,this.fVoiceTable[r].fCurNote==I.kLegatoVoice)}keyOff(t,s,n){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOff",data:[t,s,n]});let r=this.getPlayingVoice(t,s);r!==I.kNoVoice?this.fVoiceTable[r].keyOff():E(`Playing pitch = %d not found\n`,s)}allNotesOff(t=!0){this.fCachedEvents.push({type:"ctrlChange",data:[0,123,0]}),this.fVoiceTable.forEach(s=>s.keyOff(t))}getNumActiveVoices(){let t=0;for(let s=0;s<this.fVoiceTable.length;s++)this.fVoiceTable[s].fCurNote!==I.kFreeVoice&&t++;return t}setActiveVoicesHandler(t){this.fActiveVoicesHandler=t,this.fActiveVoices=this.getNumActiveVoices()}getActiveVoicesHandler(){return this.fActiveVoicesHandler}};d(L,"FaustPolyWebAudioDsp");var X=L;fe({FaustBaseWebAudioDsp:w,FaustMonoWebAudioDsp:void 0,FaustPolyWebAudioDsp:X,FaustWebAudioDspVoice:I,FaustWasmInstantiator:le,FaustAudioWorkletProcessorCommunicator:q},faustData);})();\n';
var fftProcessorSource = '(()=>{var ye=Object.defineProperty;var y=(D,e)=>ye(D,"name",{value:e,configurable:!0});var Ie=y((D,e,t=!0)=>{let{registerProcessor:s,AudioWorkletProcessor:n,sampleRate:r}=globalThis,i=globalThis,a=128,{FaustBaseWebAudioDsp:o,FaustWasmInstantiator:f,FaustMonoWebAudioDsp:l,FaustAudioWorkletProcessorCommunicator:g,FFTUtils:m}=D,{processorName:M,dspName:B,dspMeta:V,fftOptions:P}=e,{windowFunctions:C,getFFT:k,fftToSignal:L,signalToFFT:ce,signalToNoFFT:me}=m,pe=y((A,F)=>Math.abs(F)<1?Math.ceil(A*(1/F))/(1/F):Math.ceil(A/F)*F,"ceil"),_=y((A,F)=>(A%F+F)%F,"mod"),de=y((A,F)=>{for(let p=0;p<A.length;p++)A[p]*=F(p,A.length)},"apply"),q=["/fftSize","/fftHopSize","/fftOverlap","/windowFunction","/noIFFT"],X=y((A,F,p=0,c=0)=>{let h=A.length,u=F.length,d=Math.min(h,u),b=0,S=_(p,h)||0,E=_(c,u)||0;for(;b<d;){let I=Math.min(d-b,h-S,u-E),O=E+I;E===0&&O===u?A.set(F,S):A.set(F.subarray(E,O),S),S=(S+I)%h,E=O%u,b+=I}return S},"setTypedArray"),be=y(A=>"address"in A&&!!q.find(p=>A.address.endsWith(p))?null:A.type==="vslider"||A.type==="hslider"||A.type==="nentry"?{name:A.address,defaultValue:A.init||0,minValue:A.min||0,maxValue:A.max||0}:A.type==="button"||A.type==="checkbox"?{name:A.address,defaultValue:A.init||0,minValue:0,maxValue:1}:null,"analyseParameters"),Z=class Z extends n{constructor(p){super(p);this.paramValuesCache={};this.fEventQueue=[];this.destroyed=!1;this.$inputWrite=0;this.$inputRead=0;this.$outputWrite=0;this.$outputRead=0;this.noIFFT=!1;this.fftInput=[];this.fftOutput=[];this.fftOverlap=0;this.fftHopSize=0;this.fftSize=0;this.fftBufferSize=0;this.fPlotHandler=null;this.fNonFiniteHandler=null;this.fCachedEvents=[];this.fBufferNum=0;this.soundfiles={};this.windowFunction=null;this.handleMessageAux=y(p=>{var h,u,d,b;let c=p.data;switch(c.type){case"midi":this.atTime(c,()=>this.midiMessage(c.data));break;case"ctrlChange":this.atTime(c,()=>this.ctrlChange(c.data[0],c.data[1],c.data[2]));break;case"pitchWheel":this.atTime(c,()=>this.pitchWheel(c.data[0],c.data[1]));break;case"param":this.atTime(c,()=>this.setParamValue(c.data.path,c.data.value));break;case"setPlotHandler":{c.data?this.fPlotHandler=(S,E,I)=>{I&&this.fCachedEvents.push(...I)}:this.fPlotHandler=null,(h=this.fDSPCode)==null||h.setPlotHandler(this.fPlotHandler);break}case"setNonFiniteHandler":{this.fNonFiniteHandler=c.data?()=>this.port.postMessage({type:"nonfinite"}):null,(u=this.fDSPCode)==null||u.setNonFiniteHandler(this.fNonFiniteHandler);break}case"setupWamEventHandler":{this.setupWamEventHandler();break}case"start":{(d=this.fDSPCode)==null||d.start();break}case"stop":{this.fEventQueue.length=0,(b=this.fDSPCode)==null||b.stop();break}case"destroy":{this.fEventQueue.length=0,this.port.close(),this.destroy();break}default:break}},"handleMessageAux");this.port.addEventListener("message",this.handleMessageAux),this.port.start(),this.communicator=new g(this.port);let{parameterDescriptors:c}=this.constructor;c.forEach(S=>{this.paramValuesCache[S.name]=S.defaultValue||0});let{factory:h,sampleSize:u}=p.processorOptions;this.dspInstance=f.createSyncMonoDSPInstance(h),this.sampleSize=u,this.soundfiles=h.soundfiles,this.initFFT();let{moduleId:d,instanceId:b}=p.processorOptions;!d||!b||(this.wamInfo={moduleId:d,instanceId:b})}get fftProcessorBufferSize(){return this.fftSize/2+1}async initFFT(){return this.FFT=await k(),await this.createFFTProcessor(),!0}static get parameterDescriptors(){let p=[],c=y(h=>{let u=be(h);u&&p.push(u)},"callback");return o.parseUI(V.ui,c),[...p,{defaultValue:(P==null?void 0:P.fftSize)||1024,maxValue:4294967296,minValue:2,name:"fftSize"},{defaultValue:(P==null?void 0:P.fftOverlap)||2,maxValue:32,minValue:1,name:"fftOverlap"},{defaultValue:typeof(P==null?void 0:P.defaultWindowFunction)=="number"?P.defaultWindowFunction+1:0,maxValue:(C==null?void 0:C.length)||0,minValue:0,name:"windowFunction"},{defaultValue:+!!(P!=null&&P.noIFFT)||0,maxValue:1,minValue:0,name:"noIFFT"}]}setupWamEventHandler(){var b;if(!this.wamInfo)return;let{moduleId:p,instanceId:c}=this.wamInfo,{webAudioModules:h}=globalThis,u=h.getModuleScope(p),d=(b=u==null?void 0:u.paramMgrProcessors)==null?void 0:b[c];d&&(d.handleEvent||(d.handleEvent=S=>{S.type==="wam-midi"&&this.atTime(S,()=>this.midiMessage(S.data.bytes))}))}processFFT(){let p=_(this.$inputWrite-this.$inputRead,this.fftBufferSize)||this.fftBufferSize;for(;p>=this.fftSize;){let c=[];this.fDSPCode.compute(h=>{for(let u=0;u<Math.min(this.fftInput.length,Math.ceil(h.length/3));u++){let d=this.rfft.forward(b=>{X(b,this.fftInput[u],0,this.$inputRead);for(let S=0;S<b.length;S++)b[S]*=this.window[S]});L(d,h[u*3],h[u*3+1],h[u*3+2])}for(let u=this.fftInput.length*3;u<h.length;u++)u%3===2?h[u].forEach((d,b)=>h[u][b]=b):h[u].fill(0)},h=>{c=h}),this.$inputRead+=this.fftHopSize,this.$inputRead%=this.fftBufferSize,p-=this.fftHopSize;for(let h=0;h<this.fftOutput.length;h++){let u;this.noIFFT?(u=this.noIFFTBuffer,me(c[h*2]||this.fftProcessorZeros,c[h*2+1]||this.fftProcessorZeros,u)):u=this.rfft.inverse(b=>{ce(c[h*2]||this.fftProcessorZeros,c[h*2+1]||this.fftProcessorZeros,b)});for(let b=0;b<u.length;b++)u[b]*=this.window[b];let d;for(let b=0;b<u.length-this.fftHopSize;b++)d=_(this.$outputWrite+b,this.fftBufferSize),this.fftOutput[h][d]+=u[b],h===0&&(this.windowSumSquare[d]+=this.noIFFT?this.window[b]:this.window[b]**2);for(let b=u.length-this.fftHopSize;b<u.length;b++)d=_(this.$outputWrite+b,this.fftBufferSize),this.fftOutput[h][d]=u[b],h===0&&(this.windowSumSquare[d]=this.noIFFT?this.window[b]:this.window[b]**2)}this.$outputWrite+=this.fftHopSize,this.$outputWrite%=this.fftBufferSize}}process(p,c,h){if(this.destroyed)return!1;if(!this.FFT)return!0;let u=p[0],d=c[0],b=(u==null?void 0:u.length)||0,S=(d==null?void 0:d.length)||0,E=u!=null&&u.length&&Math.max(...u.map(I=>I.length))||128;if(this.noIFFT=!!h.noIFFT[0],this.resetFFT(~~h.fftSize[0],~~h.fftOverlap[0],~~h.windowFunction[0],b,S,E),!this.fDSPCode)return!0;this.applyDueEvents(i.currentFrame);for(let I in h){if(q.find(w=>`/${I}`.endsWith(w)))continue;let[O]=h[I];O!==this.paramValuesCache[I]&&this.setParamValue(I,O)}if(this.communicator.getNewAccDataAvailable()){let I=this.communicator.getAcc();if(I){this.communicator.setNewAccDataAvailable(!1);let{invert:O,...w}=I;this.propagateAcc(w,O)}}if(this.communicator.getNewGyrDataAvailable()){let I=this.communicator.getGyr();I&&(this.communicator.setNewGyrDataAvailable(!1),this.propagateGyr(I))}if(u!=null&&u.length){let I=0;for(let O=0;O<u.length;O++){let w=this.fftInput[O],$=u[O].length?u[O]:new Float32Array(E);I=X(w,$,this.$inputWrite)}this.$inputWrite=I}else this.$inputWrite+=E,this.$inputWrite%=this.fftBufferSize;this.processFFT();for(let I=0;I<d.length;I++){X(d[I],this.fftOutput[I],0,this.$outputRead);let O=0;for(let w=0;w<E;w++)O=this.windowSumSquare[_(this.$outputRead+w,this.fftBufferSize)],d[I][w]/=O<1e-8?1:O}return this.$outputRead+=E,this.$outputRead%=this.fftBufferSize,this.fPlotHandler&&(this.port.postMessage({type:"plot",value:d,index:this.fBufferNum++,events:this.fCachedEvents}),this.fCachedEvents=[]),!0}messageFrame(p){let c=Number.isFinite(p.frame)?p.frame:Number.isFinite(p.time)?p.time*r:null;return c===null?null:Math.round(c)}atTime(p,c){let h=this.messageFrame(p);if(h===null){c();return}let u=y(()=>{try{c()}catch(b){console.error(`Faust: a message timed for frame ${h} threw and was dropped`,b)}},"guarded"),d=this.fEventQueue.length;for(;d>0&&this.fEventQueue[d-1].frame>h;)d--;this.fEventQueue.splice(d,0,{frame:h,apply:u})}applyDueEvents(p){let c=p+a;for(;this.fEventQueue.length&&this.fEventQueue[0].frame<c;)this.fEventQueue.shift().apply()}setParamValue(p,c){var h;(h=this.fDSPCode)==null||h.setParamValue(p,c),this.paramValuesCache[p]=c}midiMessage(p){var c;(c=this.fDSPCode)==null||c.midiMessage(p)}ctrlChange(p,c,h){var u;(u=this.fDSPCode)==null||u.ctrlChange(p,c,h)}pitchWheel(p,c){var h;(h=this.fDSPCode)==null||h.pitchWheel(p,c)}propagateAcc(p,c=!1){this.fDSPCode.propagateAcc(p,c)}propagateGyr(p){this.fDSPCode.propagateGyr(p)}resetFFT(p,c,h,u,d,b){var oe,ue;let S=~~pe(Math.max(2,p||1024),2),E=~~Math.min(S,Math.max(1,c)),I=~~Math.max(1,S/E),O=S-Math.min(I,b),w=null;h!==0&&(w=typeof C=="object"&&C[~~h-1]||null);let $=S!==this.fftSize,Q=E!==this.fftOverlap;if(($||Q)&&(this.fftSize=S,this.fftOverlap=E,this.fftHopSize=I,this.$inputWrite=0,this.$inputRead=0,this.$outputWrite=0,this.$outputRead=-O,this.fftBufferSize=Math.max(S*2-this.fftHopSize,b*2),!$&&this.fftHopSizeParam&&((oe=this.fDSPCode)==null||oe.setParamValue(this.fftHopSizeParam,this.fftHopSize))),$&&((ue=this.rfft)==null||ue.dispose(),this.rfft=new this.FFT(S),this.noIFFTBuffer=new Float32Array(this.fftSize),this.createFFTProcessor()),($||Q||w!==this.windowFunction)&&(this.windowFunction=w,this.window=new Float32Array(S),this.window.fill(1),w&&de(this.window,w),this.windowSumSquare=new Float32Array(this.fftBufferSize)),this.fftInput.length>u&&this.fftInput.splice(u),this.fftOutput.length>d&&this.fftOutput.splice(d),$||Q){for(let N=0;N<u;N++)this.fftInput[N]=new Float32Array(this.fftBufferSize);for(let N=0;N<d;N++)this.fftOutput[N]=new Float32Array(this.fftBufferSize)}else{if(this.fftInput.length<u)for(let N=this.fftInput.length;N<u;N++)this.fftInput[N]=new Float32Array(this.fftBufferSize);if(this.fftOutput.length<d)for(let N=this.fftOutput.length;N<d;N++)this.fftOutput[N]=new Float32Array(this.fftBufferSize)}}async createFFTProcessor(){var h,u;(h=this.fDSPCode)==null||h.stop(),(u=this.fDSPCode)==null||u.destroy(),this.fDSPCode=new l(this.dspInstance,r,this.sampleSize,this.fftProcessorBufferSize,this.soundfiles),this.fDSPCode.setOutputParamHandler((d,b)=>this.port.postMessage({path:d,value:b,type:"out-param"})),this.fDSPCode.setInputParamHandler((d,b)=>this.port.postMessage({path:d,value:b,type:"in-param"})),this.fDSPCode.setNonFiniteHandler(this.fNonFiniteHandler),this.fDSPCode.setPlotHandler(this.fPlotHandler);let p=this.fDSPCode.getParams();this.fDSPCode.start();for(let d in this.paramValuesCache)q.find(b=>`/${d}`.endsWith(b))||this.fDSPCode.setParamValue(d,this.paramValuesCache[d]);let c=p.find(d=>d.endsWith("/fftSize"));c&&this.fDSPCode.setParamValue(c,this.fftSize),this.fftHopSizeParam=p.find(d=>d.endsWith("/fftHopSize")),this.fftHopSizeParam&&this.fDSPCode.setParamValue(this.fftHopSizeParam,this.fftHopSize),this.fftProcessorZeros=new Float32Array(this.fftProcessorBufferSize)}destroy(){var p,c,h;(p=this.fDSPCode)==null||p.stop(),(c=this.fDSPCode)==null||c.destroy(),(h=this.rfft)==null||h.dispose(),this.destroyed=!0}};y(Z,"FaustFFTAudioWorkletProcessor");let G=Z,ge=G;if(t){let A=M||B||"myfftdsp",F=globalThis;F.__faustRegisteredProcessors||(F.__faustRegisteredProcessors=new Set),F.__faustRegisteredProcessors.has(A)||(s(A,ge),F.__faustRegisteredProcessors.add(A))}return G},"getFaustFFTAudioWorkletProcessor"),fe=Ie;var ee=class ee{constructor(e){this.port=e,this.supportSharedArrayBuffer=!!globalThis.SharedArrayBuffer,this.byteLength=4*Uint8Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT+3*Float32Array.BYTES_PER_ELEMENT}initializeBuffer(e){let t=0;this.uin8Invert=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewAccData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.uin8NewGyrData=new Uint8ClampedArray(e,t,1),t+=Uint8ClampedArray.BYTES_PER_ELEMENT,t+=Uint8ClampedArray.BYTES_PER_ELEMENT,this.f32Acc=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT,this.f32Gyr=new Float32Array(e,t,3),t+=3*Float32Array.BYTES_PER_ELEMENT}setNewAccDataAvailable(e){this.uin8NewAccData&&(this.uin8NewAccData[0]=+e)}getNewAccDataAvailable(){var e;return!!((e=this.uin8NewAccData)!=null&&e[0])}setNewGyrDataAvailable(e){this.uin8NewGyrData&&(this.uin8NewGyrData[0]=+e)}getNewGyrDataAvailable(){var e;return!!((e=this.uin8NewGyrData)!=null&&e[0])}setAcc({x:e,y:t,z:s},n=!1){if(!this.supportSharedArrayBuffer){let r={type:"acc",data:{x:e,y:t,z:s},invert:n};this.port.postMessage(r)}this.uin8NewAccData&&(this.uin8Invert[0]=+n,this.f32Acc[0]=e,this.f32Acc[1]=t,this.f32Acc[2]=s,this.uin8NewAccData[0]=1)}getAcc(){if(!this.uin8NewAccData)return;let e=!!this.uin8Invert[0],[t,s,n]=this.f32Acc;return{x:t,y:s,z:n,invert:e}}setGyr({alpha:e,beta:t,gamma:s}){if(!this.supportSharedArrayBuffer){let n={type:"gyr",data:{alpha:e,beta:t,gamma:s}};this.port.postMessage(n)}this.uin8NewGyrData&&(this.f32Gyr[0]=e,this.f32Gyr[1]=t,this.f32Gyr[2]=s,this.uin8NewGyrData[0]=1)}getGyr(){if(!this.uin8NewGyrData)return;let[e,t,s]=this.f32Gyr;return{alpha:e,beta:t,gamma:s}}};y(ee,"FaustAudioWorkletCommunicator");var Y=ee;var te=class te extends Y{constructor(e){if(super(e),this.supportSharedArrayBuffer)this.port.addEventListener("message",t=>{let{data:s}=t;s.type==="initSab"&&this.initializeBuffer(s.sab)});else{let t=new ArrayBuffer(this.byteLength);this.initializeBuffer(t),this.port.addEventListener("message",s=>{let n=s.data;switch(n.type){case"acc":{this.setAcc(n.data,n.invert);break}case"gyr":{this.setGyr(n.data);break}default:break}})}}};y(te,"FaustAudioWorkletProcessorCommunicator");var J=te;var se=class se{constructor(e){this.fExports=e}compute(e,t,s,n){this.fExports.compute(e,t,s,n)}getNumInputs(e){return this.fExports.getNumInputs(e)}getNumOutputs(e){return this.fExports.getNumOutputs(e)}getParamValue(e,t){return this.fExports.getParamValue(e,t)}getSampleRate(e){return this.fExports.getSampleRate(e)}init(e,t){this.fExports.init(e,t)}instanceClear(e){this.fExports.instanceClear(e)}instanceConstants(e,t){this.fExports.instanceConstants(e,t)}instanceInit(e,t){this.fExports.instanceInit(e,t)}instanceResetUserInterface(e){this.fExports.instanceResetUserInterface(e)}prepare(e,t,s,n){var r,i,a;return(a=(i=(r=this.fExports).prepare)==null?void 0:i.call(r,e,t,s,n))!=null?a:0}setParamValue(e,t,s){this.fExports.setParamValue(e,t,s)}};y(se,"FaustDspInstance");var W=se;var re=class re{static createWasmImport(e){return{env:{memory:e||new WebAssembly.Memory({initial:100}),memoryBase:0,tableBase:0,_abs:Math.abs,_acosf:Math.acos,_asinf:Math.asin,_atanf:Math.atan,_atan2f:Math.atan2,_ceilf:Math.ceil,_cosf:Math.cos,_expf:Math.exp,_floorf:Math.floor,_fmodf:y((t,s)=>t%s,"_fmodf"),_logf:Math.log,_log10f:Math.log10,_max_f:Math.max,_min_f:Math.min,_remainderf:y((t,s)=>t-Math.round(t/s)*s,"_remainderf"),_powf:Math.pow,_roundf:Math.round,_sinf:Math.sin,_sqrtf:Math.sqrt,_tanf:Math.tan,_acoshf:Math.acosh,_asinhf:Math.asinh,_atanhf:Math.atanh,_coshf:Math.cosh,_sinhf:Math.sinh,_tanhf:Math.tanh,_isnanf:Number.isNaN,_isinff:y(t=>!isFinite(t),"_isinff"),_copysignf:y((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysignf"),_acos:Math.acos,_asin:Math.asin,_atan:Math.atan,_atan2:Math.atan2,_ceil:Math.ceil,_cos:Math.cos,_exp:Math.exp,_floor:Math.floor,_fmod:y((t,s)=>t%s,"_fmod"),_log:Math.log,_log10:Math.log10,_max_:Math.max,_min_:Math.min,_remainder:y((t,s)=>t-Math.round(t/s)*s,"_remainder"),_pow:Math.pow,_round:Math.round,_sin:Math.sin,_sqrt:Math.sqrt,_tan:Math.tan,_acosh:Math.acosh,_asinh:Math.asinh,_atanh:Math.atanh,_cosh:Math.cosh,_sinh:Math.sinh,_tanh:Math.tanh,_isnan:Number.isNaN,_isinf:y(t=>!isFinite(t),"_isinf"),_copysign:y((t,s)=>Math.sign(t)===Math.sign(s)?t:-t,"_copysign"),table:new WebAssembly.Table({initial:0,element:"anyfunc"})}}}static createWasmMemoryPoly(e,t,s,n,r){let i=Math.max(4,e),a=t,o=y(g=>{let m=65536;for(;m<g;)m*=2;return m},"pow2limit"),f=n?n.size:0,l=o(f+s.size*i+(s.inputs+s.outputs*2)*(a+r*t))/65536;return l=Math.max(2,l),new WebAssembly.Memory({initial:l})}static createWasmMemoryMono(e,t,s){let n=e,r=(t.size+(t.inputs+t.outputs)*(n+s*e))/65536;return new WebAssembly.Memory({initial:r*2})}static createMonoDSPInstanceAux(e,t,s=null){let n=e.exports,r=new W(n);return{memory:s||e.exports.memory,api:r,json:t}}static createMemoryMono(e){let t=JSON.parse(e.json),s=t.compile_options.match("-double")?8:4;return this.createWasmMemoryMono(s,t,8192)}static createMemoryPoly(e,t,s){let n=JSON.parse(t.json),r=s&&s.json?JSON.parse(s.json):null,i=n.compile_options.match("-double")?8:4;return this.createWasmMemoryPoly(e,i,n,r,8192)}static createMixerAux(e,t){let s={imports:{print:console.log},memory:{memory:t}};return new WebAssembly.Instance(e,s).exports}static async loadDSPFactory(e,t){let s=await fetch(e);if(!s.ok)throw new Error(`=> exception raised while running loadDSPFactory, file not found: ${e}`);let n=await s.arrayBuffer(),r=await WebAssembly.compile(n),a=await(await fetch(t)).text(),l=JSON.parse(a).compile_options.indexOf("wasm-e")!==-1;return{cfactory:0,code:new Uint8Array(n),module:r,json:a,poly:l}}static async loadDSPMixer(e,t){let s=null;return t?s=new Uint8Array(t.readFile(e,{encoding:"binary"})):s=await(await fetch(e)).arrayBuffer(),WebAssembly.compile(s)}static async createAsyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=await WebAssembly.instantiate(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=await WebAssembly.instantiate(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static createSyncMonoDSPInstance(e){if(/"type":\\s*"soundfile"/.test(e.json)){let n=this.createMemoryMono(e),r=new WebAssembly.Instance(e.module,this.createWasmImport(n));return this.createMonoDSPInstanceAux(r,e.json,n)}else{let n=new WebAssembly.Instance(e.module,this.createWasmImport());return this.createMonoDSPInstanceAux(n,e.json)}}static async createAsyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),a=(await WebAssembly.instantiate(e.module,this.createWasmImport(r))).exports,o=new W(a),f=this.createMixerAux(t,r);if(n){let g=(await WebAssembly.instantiate(n.module,this.createWasmImport(r))).exports,m=new W(g);return{memory:r,voices:s,voiceAPI:o,effectAPI:m,mixerAPI:f,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:o,mixerAPI:f,voiceJSON:e.json}}static createSyncPolyDSPInstance(e,t,s,n){let r=this.createMemoryPoly(s,e,n),a=new WebAssembly.Instance(e.module,this.createWasmImport(r)).exports,o=new W(a),f=this.createMixerAux(t,r);if(n){let g=new WebAssembly.Instance(n.module,this.createWasmImport(r)).exports,m=new W(g);return{memory:r,voices:s,voiceAPI:o,effectAPI:m,mixerAPI:f,voiceJSON:e.json,effectJSON:n.json}}else return{memory:r,voices:s,voiceAPI:o,mixerAPI:f,voiceJSON:e.json}}};y(re,"FaustWasmInstantiator");var ne=re,le=ne;function Ae(D,e,t){if(e===t||D.length===0)return D;let s=t/e,n=Math.min(1,s)*.97,r=32/n,i=8.6,a=y(l=>{let g=1,m=1;for(let M=1;M<64&&(m*=l/(2*M)*(l/(2*M)),g+=m,!(m<1e-17*g));M++);return g},"bessel"),o=a(i),f=new Float32Array(Math.ceil(D.length*s));for(let l=0;l<f.length;l++){let g=l/s,m=Math.max(0,Math.ceil(g-r)),M=Math.min(D.length-1,Math.floor(g+r)),B=0;for(let V=m;V<=M;V++){let P=Math.PI*n*(g-V),C=(g-V)/r;Math.abs(C)>=1||(B+=D[V]*(P===0?1:Math.sin(P)/P)*a(i*Math.sqrt(1-C*C))/o)}f[l]=B*n}return f}y(Ae,"resample");function he(D,e,t,s){let n=new Float64Array(e*t);if(!D||D.audioBuffer.length===0)return n;let r=D.sampleRate/s,i=Math.max(1,Math.min(t,Math.floor(s/1e3))),a=D.audioBuffer.map(o=>Ae(o,D.sampleRate,s));for(let o=0;o<e;o++){let f=a[o%a.length],l=Math.min(f.length,t);for(let g=0;g<l;g++){let m=g-(t-i),M=f.length>t&&m>=0?.5*(1+Math.cos(Math.PI*(m+1)/i)):1;n[o*t+g]=f[g]*r*M}}return n}y(he,"convolveCoefficients");var v=class v{static convertToAxis(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;default:return console.error("Error: Axis not found value: "+e),0}}static convertToCurve(e){switch(e){case 0:return 0;case 1:return 1;case 2:return 2;case 3:return 3;default:return console.error("Error: Curve not found value: "+e),0}}static get Range(){return this._Range||(this._Range=class{constructor(e,t){this.fLo=Math.min(e,t),this.fHi=Math.max(e,t)}clip(e){return e<this.fLo?this.fLo:e>this.fHi?this.fHi:e}}),this._Range}static get Interpolator(){return this._Interpolator||(this._Interpolator=class{constructor(e,t,s,n){this.fRange=new v.Range(e,t),t!==e?(this.fCoef=(n-s)/(t-e),this.fOffset=s-e*this.fCoef):(this.fCoef=0,this.fOffset=(s+n)/2)}returnMappedValue(e){let t=this.fRange.clip(e);return this.fOffset+t*this.fCoef}getLowHigh(e,t){return{amin:this.fRange.fLo,amax:this.fRange.fHi}}}),this._Interpolator}static get Interpolator3pt(){return this._Interpolator3pt||(this._Interpolator3pt=class{constructor(e,t,s,n,r,i){this.fSegment1=new v.Interpolator(e,t,n,r),this.fSegment2=new v.Interpolator(t,s,r,i),this.fMid=t}returnMappedValue(e){return e<this.fMid?this.fSegment1.returnMappedValue(e):this.fSegment2.returnMappedValue(e)}getMappingValues(e,t,s){let n=this.fSegment1.getLowHigh(e,t),r=this.fSegment2.getLowHigh(t,s);return{amin:n.amin,amid:r.amin,amax:r.amax}}}),this._Interpolator3pt}static get UpConverter(){return this._UpConverter||(this._UpConverter=class{constructor(e,t,s,n,r,i){this.fActive=!0;this.fA2F=new v.Interpolator3pt(e,t,s,n,r,i),this.fF2A=new v.Interpolator3pt(n,r,i,e,t,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,i){this.fA2F=new v.Interpolator3pt(e,t,s,n,r,i),this.fF2A=new v.Interpolator3pt(n,r,i,e,t,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpConverter}static get DownConverter(){return this._DownConverter||(this._DownConverter=class{constructor(e,t,s,n,r,i){this.fActive=!0;this.fA2F=new v.Interpolator3pt(e,t,s,i,r,n),this.fF2A=new v.Interpolator3pt(n,r,i,s,t,e)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,i){this.fA2F=new v.Interpolator3pt(e,t,s,i,r,n),this.fF2A=new v.Interpolator3pt(n,r,i,s,t,e)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownConverter}static get UpDownConverter(){return this._UpDownConverter||(this._UpDownConverter=class{constructor(e,t,s,n,r,i){this.fActive=!0;this.fA2F=new v.Interpolator3pt(e,t,s,n,i,n),this.fF2A=new v.Interpolator(n,i,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,i){this.fA2F=new v.Interpolator3pt(e,t,s,n,i,n),this.fF2A=new v.Interpolator(n,i,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._UpDownConverter}static get DownUpConverter(){return this._DownUpConverter||(this._DownUpConverter=class{constructor(e,t,s,n,r,i){this.fActive=!0;this.fA2F=new v.Interpolator3pt(e,t,s,i,n,i),this.fF2A=new v.Interpolator(n,i,e,s)}uiToFaust(e){return this.fA2F.returnMappedValue(e)}faustToUi(e){return this.fF2A.returnMappedValue(e)}setMappingValues(e,t,s,n,r,i){this.fA2F=new v.Interpolator3pt(e,t,s,i,n,i),this.fF2A=new v.Interpolator(n,i,e,s)}getMappingValues(e,t,s){return this.fA2F.getMappingValues(e,t,s)}setActive(e){this.fActive=e}getActive(){return this.fActive}}),this._DownUpConverter}static buildHandler(e,t,s,n,r,i,a){switch(e){case 0:return new v.UpConverter(t,s,n,r,i,a);case 1:return new v.DownConverter(t,s,n,r,i,a);case 2:return new v.UpDownConverter(t,s,n,r,i,a);case 3:return new v.DownUpConverter(t,s,n,r,i,a);default:return new v.UpConverter(t,s,n,r,i,a)}}};y(v,"FaustSensors");var z=v;function T(...D){U.gDebug&&console.log(...D)}y(T,"debugLog");var ie=class ie{constructor(e,t){this.memory=e,this.allocatedBytes=t}alloc(e){let t=this.allocatedBytes+7&-8,s=t+e,n=this.memory.buffer.byteLength;if(s>n){let r=Math.ceil((s-n)/65536);T(`GROW: ${r} pages`),this.memory.grow(r)}return this.allocatedBytes=s,t}getBuffer(){return this.memory.buffer}getInt32Array(){return new Int32Array(this.memory.buffer)}getInt64Array(){return new BigInt64Array(this.memory.buffer)}getFloat32Array(){return new Float32Array(this.memory.buffer)}getFloat64Array(){return new Float64Array(this.memory.buffer)}};y(ie,"WasmAllocator");var j=ie,x=class x{static get MAX_SOUNDFILE_PARTS(){return 256}static get MAX_CHAN(){return 64}static get BUFFER_SIZE(){return 1024}static get SAMPLE_RATE(){return 44100}constructor(e,t,s,n,r,i){this.fSampleSize=t,this.fIntSize=this.fSampleSize,this.fPtrSize=4,this.fAllocator=e,T(`Soundfile constructor: curChan: ${s}, length: ${n}, totalParts: ${i}`),this.fPtr=e.alloc(4*this.fPtrSize+12),this.fLength=e.alloc(x.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fSR=e.alloc(x.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fOffset=e.alloc(x.MAX_SOUNDFILE_PARTS*this.fIntSize),this.fBuffers=this.allocBuffers(s,n);let a=this.fAllocator.getInt32Array();a[this.fPtr>>2]=this.fBuffers,a[this.fPtr+this.fPtrSize>>2]=this.fLength,a[this.fPtr+2*this.fPtrSize>>2]=this.fSR,a[this.fPtr+3*this.fPtrSize>>2]=this.fOffset,a[this.fPtr+4*this.fPtrSize>>2]=s,a[this.fPtr+4*this.fPtrSize+4>>2]=i,a[this.fPtr+4*this.fPtrSize+8>>2]=this.fSampleSize===8?1:0;for(let o=0;o<s;o++){let f=a[(this.fBuffers>>2)+o];T(`allocBuffers AFTER: ${o} - ${f}`)}}allocBuffers(e,t){let s=this.fAllocator.alloc(e*this.fPtrSize);T(`allocBuffers buffers: ${s}`);for(let n=0;n<e;n++){let r=this.fAllocator.alloc(t*this.fSampleSize),i=this.fAllocator.getInt32Array();i[(s>>2)+n]=r}return s}copyToOut(e,t,s,n){if(this.fIntSize===4){let r=this.fAllocator.getInt32Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=n.audioBuffer[0].length,r[(this.fSR>>Math.log2(this.fIntSize))+e]=n.sampleRate,r[(this.fOffset>>Math.log2(this.fIntSize))+e]=s}else{let r=this.fAllocator.getInt64Array();r[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(n.audioBuffer[0].length),r[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(n.sampleRate),r[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(s)}T(`copyToOut: part: ${e}, maxChannels: ${t}, offset: ${s}, buffer: ${n}`),this.fSampleSize===8?this.copyToOutReal64(t,s,n):this.copyToOutReal32(t,s,n)}copyToOutReal32(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat32Array();for(let i=0;i<s.audioBuffer.length;i++){let a=s.audioBuffer[i],o=n[(this.fBuffers>>2)+i],f=o+t*this.fSampleSize>>Math.log2(this.fSampleSize),l=o+(t+a.length)*this.fSampleSize>>Math.log2(this.fSampleSize);T(`copyToOutReal32 begin: ${f}, end: ${l}, delta: ${l-f}`);let g=r.subarray(o+t*this.fSampleSize>>Math.log2(this.fSampleSize),o+(t+a.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let m=0;m<a.length;m++)g[m]=a[m]}}copyToOutReal64(e,t,s){let n=this.fAllocator.getInt32Array(),r=this.fAllocator.getFloat64Array();for(let i=0;i<s.audioBuffer.length;i++){let a=s.audioBuffer[i],o=n[(this.fBuffers>>2)+i],f=o+t*this.fSampleSize>>Math.log2(this.fSampleSize),l=o+(t+a.length)*this.fSampleSize>>Math.log2(this.fSampleSize);T(`copyToOutReal64 begin: ${f}, end: ${l}, delta: ${l-f}`);let g=r.subarray(o+t*this.fSampleSize>>Math.log2(this.fSampleSize),o+(t+a.length)*this.fSampleSize>>Math.log2(this.fSampleSize));for(let m=0;m<a.length;m++)g[m]=a[m]}}emptyFile(e,t){if(this.fIntSize===4){let s=this.fAllocator.getInt32Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=x.BUFFER_SIZE,s[(this.fSR>>Math.log2(this.fIntSize))+e]=x.SAMPLE_RATE,s[(this.fOffset>>Math.log2(this.fIntSize))+e]=t}else{let s=this.fAllocator.getInt64Array();s[(this.fLength>>Math.log2(this.fIntSize))+e]=BigInt(x.BUFFER_SIZE),s[(this.fSR>>Math.log2(this.fIntSize))+e]=BigInt(x.SAMPLE_RATE),s[(this.fOffset>>Math.log2(this.fIntSize))+e]=BigInt(t)}return t+x.BUFFER_SIZE}displayMemory(e="",t=!1){console.log("Soundfile memory: "+e),console.log(`fPtr: ${this.fPtr}`),console.log(`fBuffers: ${this.fBuffers}`),console.log(`fLength: ${this.fLength}`),console.log(`fSR: ${this.fSR}`),console.log(`fOffset: ${this.fOffset}`);let s=this.fAllocator.getInt32Array();t&&console.log(`HEAP32: ${s}`),console.log(`HEAP32[this.fPtr >> 2]: ${s[this.fPtr>>2]}`),console.log(`HEAP32[(this.fPtr + ptrSize) >> 2]: ${s[this.fPtr+this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 2 * ptrSize) >> 2]: ${s[this.fPtr+2*this.fPtrSize>>2]}`),console.log(`HEAP32[(this.fPtr + 3 * ptrSize) >> 2]: ${s[this.fPtr+3*this.fPtrSize>>2]}`)}getPtr(){return this.fPtr}getHEAP32(){return this.fAllocator.getInt32Array()}getHEAPFloat32(){return this.fAllocator.getFloat32Array()}getHEAPFloat64(){return this.fAllocator.getFloat64Array()}};y(x,"Soundfile");var R=x,H=class H{constructor(e,t,s){this.fOutputHandler=null;this.fInputHandler=null;this.fComputeHandler=null;this.fNonFiniteHandler=null;this.fNonFiniteReported=!1;this.fPlotHandler=null;this.fCachedEvents=[];this.fBufferNum=0;this.fInChannels=[];this.fOutChannels=[];this.fOutputsTimer=5;this.fInputsItems=[];this.fOutputsItems=[];this.fDescriptor=[];this.fSoundfiles=[];this.fSoundfileBuffers={};this.fConvolves=[];this.fInBase=[];this.fOutBase=[];this.fPitchwheelLabel=[];this.fCtrlLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOnLabel=new Array(128).fill(null).map(()=>[]);this.fMidiKeyOffLabel=new Array(128).fill(null).map(()=>[]);this.fMidiChannel=0;this.fPathTable={};this.fUnknownPaths=new Set;this.fUICallback=y(e=>{var t,s,n;if(e.type==="hbargraph"||e.type==="vbargraph"){let r=y(i=>{this.fPathTable[i]===void 0&&(this.fPathTable[i]=e.index)},"registerPath");this.fOutputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label)}else if(e.type==="vslider"||e.type==="hslider"||e.type==="button"||e.type==="checkbox"||e.type==="nentry"){let r=y(o=>{this.fPathTable[o]===void 0&&(this.fPathTable[o]=e.index)},"registerPath");if(this.fInputsItems.push(e.address),r(e.address),r(e.shortname),r(e.label),this.fDescriptor.push(e),!e.meta)return;let i=(t=e.min)!=null?t:0,a=(s=e.max)!=null?s:1;e.meta.forEach(o=>{let{midi:f,acc:l,gyr:g}=o;if(f){let m=f.trim();if(m==="pitchwheel"){let M=m.match(/^pitchwheel\\s(\\d+)/);M?this.fPitchwheelLabel.push({path:e.address,chan:parseInt(M[1]),min:i,max:a}):this.fPitchwheelLabel.push({path:e.address,chan:0,min:i,max:a})}else{let M=m.match(/^ctrl\\s(\\d+)\\s(\\d+)/),B=m.match(/^ctrl\\s(\\d+)/),V=m.match(/^key\\s+(\\d+)(?:\\s+(\\d+))?$/),P=m.match(/^keyon\\s+(\\d+)(?:\\s+(\\d+))?$/),C=m.match(/^keyoff\\s+(\\d+)(?:\\s+(\\d+))?$/);if(M)this.fCtrlLabel[parseInt(M[1])].push({path:e.address,chan:parseInt(M[2]),min:i,max:a});else if(B)this.fCtrlLabel[parseInt(B[1])].push({path:e.address,chan:0,min:i,max:a});else if(V){let k=parseInt(V[1]),L=V[2]?parseInt(V[2]):0;this.fMidiKeyLabel[k].push({path:e.address,chan:L,min:i,max:a})}else if(P){let k=parseInt(P[1]),L=P[2]?parseInt(P[2]):0;this.fMidiKeyOnLabel[k].push({path:e.address,chan:L,min:i,max:a})}else if(C){let k=parseInt(C[1]),L=C[2]?parseInt(C[2]):0;this.fMidiKeyOffLabel[k].push({path:e.address,chan:L,min:i,max:a})}}}if(l){let m=l.trim().split(" ").map(Number);this.setupAccHandler(e.address,z.convertToAxis(m[0]),z.convertToCurve(m[1]),m[2],m[3],m[4],e.min,e.init,e.max)}if(g){let m=g.trim().split(" ").map(Number);this.setupGyrHandler(e.address,z.convertToAxis(m[0]),z.convertToCurve(m[1]),m[2],m[3],m[4],e.min,e.init,e.max)}})}else if(e.type==="soundfile")this.fSoundfiles.push({name:e.label,url:e.url,index:e.index,basePtr:-1});else if(e.type==="convolve"){let r=(n=e.meta)==null?void 0:n.find(i=>i.clock_ratio);this.fConvolves.push({paths:[e.address,e.shortname,e.label],files:H.splitSoundfileNames(e.url),channels:e.channels,length:e.length,dataBytes:e.data_bytes,index:e.index,ratio:r?Number(r.clock_ratio):1,data:0,current:0})}},"fUICallback");this.fProcessing=!1;this.fDestroyed=!1;this.fFirstCall=!0;this.fBufferSize=t,this.fPtrSize=e,this.fSampleSize=e,this.fSoundfileBuffers=s,this.fAcc={x:[],y:[],z:[]},this.fGyr={x:[],y:[],z:[]}}warnUnknownPath(e,t){this.fUnknownPaths.has(e)||(this.fUnknownPaths.add(e),console.warn(`Faust: unknown parameter path "${e}", ${t}. Use getParams() for the list of valid paths.`))}renderBlock(e,t,s=this.fBufferSize){if(!e||e.length===0){s>0&&t(0,s);return}let n=0;for(let r=0;r<e.length;r++){let i=e[r],a=Math.min(Math.max(i.frame,0),s);a>n&&(t(n,a-n),n=a),i.apply()}n<s&&t(n,s-n)}applyEvents(e){if(e)for(let t=0;t<e.length;t++)e[t].apply()}setInputOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t}setBufferOffset(e){let t=e*this.fSampleSize;for(let s=0;s<this.fInBase.length;s++)this.fHEAP32[(this.fAudioInputs>>2)+s]=this.fInBase[s]+t;for(let s=0;s<this.fOutBase.length;s++)this.fHEAP32[(this.fAudioOutputs>>2)+s]=this.fOutBase[s]+t}static remap(e,t,s,n,r){return(e-t)/(s-t)*(r-n)+n}static parseUI(e,t){e.forEach(s=>this.parseGroup(s,t))}static parseGroup(e,t){e.items&&this.parseItems(e.items,t)}static parseItems(e,t){e.forEach(s=>this.parseItem(s,t))}static parseItem(e,t){e.type==="vgroup"||e.type==="hgroup"||e.type==="tgroup"?this.parseItems(e.items,t):t(e)}static splitSoundfileNames(e){return e.replace(/^\\{|\\}$/g,"").split(";").map(s=>s.length<=2?"":s.substring(1,s.length-1)).map(s=>s.trim()).filter(s=>s.length>0)}get hasAccInput(){return this.fAcc.x.length+this.fAcc.y.length+this.fAcc.z.length>0}propagateAcc(e,t=!1){let{x:s,y:n,z:r}=e;t?(s!==null&&this.fAcc.x.forEach(i=>i(-s)),n!==null&&this.fAcc.y.forEach(i=>i(-n)),r!==null&&this.fAcc.z.forEach(i=>i(-r))):(s!==null&&this.fAcc.x.forEach(i=>i(s)),n!==null&&this.fAcc.y.forEach(i=>i(n)),r!==null&&this.fAcc.z.forEach(i=>i(r)))}get hasGyrInput(){return this.fGyr.x.length+this.fGyr.y.length+this.fGyr.z.length>0}propagateGyr(e){let{alpha:t,beta:s,gamma:n}=e;t!==null&&this.fGyr.x.forEach(r=>r(t)),s!==null&&this.fGyr.y.forEach(r=>r(s)),n!==null&&this.fGyr.z.forEach(r=>r(n))}setupAccHandler(e,t,s,n,r,i,a,o,f){let l=z.buildHandler(s,n,r,i,a,o,f);switch(t){case 0:this.fAcc.x.push(g=>this.setParamValue(e,l.uiToFaust(g)));break;case 1:this.fAcc.y.push(g=>this.setParamValue(e,l.uiToFaust(g)));break;case 2:this.fAcc.z.push(g=>this.setParamValue(e,l.uiToFaust(g)));break}}setupGyrHandler(e,t,s,n,r,i,a,o,f){let l=z.buildHandler(s,n,r,i,a,o,f);switch(t){case 0:this.fGyr.x.push(g=>this.setParamValue(e,l.uiToFaust(g)));break;case 1:this.fGyr.y.push(g=>this.setParamValue(e,l.uiToFaust(g)));break;case 2:this.fGyr.z.push(g=>this.setParamValue(e,l.uiToFaust(g)));break}}static extractUrlsFromMeta(e){let t=e.meta.find(s=>s.soundfiles!==void 0);return t?t.soundfiles.split(";").filter(s=>s!==""):[]}loadSoundfile(e,t,s,n){T(`Soundfile ${s} paths: ${n}`);let r=H.splitSoundfileNames(n),i=this.fSoundfiles.find(a=>a.url===n);if(!i)throw new Error(`Soundfile with ${n} cannot be found !}`);if(i.basePtr!==-1){let a=e.getInt32Array();T(`Soundfile CACHE ${n}} : ${s} loaded at ${i.basePtr} in wasm memory with index ${i.index}`),a[t+i.index>>2]=i.basePtr}else{let a=this.createSoundfile(e,r,this.fSoundfileBuffers);if(a){let o=a.getHEAP32();i.basePtr=a.getPtr(),T(`Soundfile ${s} loaded at ${i.basePtr} in wasm memory with index ${i.index}`),o[t+i.index>>2]=i.basePtr}else console.log(`Soundfile ${s} for ${n} cannot be created !}`)}}createSoundfile(e,t,s,n){let r=1,i=0;for(let f of t){let l=0,g=0,m=s==null?void 0:s[f];m?(l=m.audioBuffer.length,g=m.audioBuffer[0].length):(g=R.BUFFER_SIZE,l=1),r=Math.max(r,l),i+=g}i+=(R.MAX_SOUNDFILE_PARTS-t.length)*R.BUFFER_SIZE;let a=new R(e,this.fSampleSize,r,i,r,t.length),o=0;for(let f=0;f<t.length;f++){let l=t[f],g=s==null?void 0:s[l];g?(a.copyToOut(f,r,o,g),o+=g.audioBuffer[0].length):o=a.emptyFile(f,o)}for(let f=t.length;f<R.MAX_SOUNDFILE_PARTS;f++)o=a.emptyFile(f,o);return a}initSoundfileMemory(e,t){for(let{name:s,url:n}of this.fSoundfiles)this.loadSoundfile(e,t,s,n)}prepareConvolves(e,t,s,n,r){for(let i of e){let{channels:a,length:o,dataBytes:f,files:l}=i,g=t.alloc(8*a*o),m=t.alloc(f*l.length+56);i.data=m+63&-64,l.forEach((M,B)=>{var P,C;if(new Float64Array(s.buffer,g,a*o).set(he((P=this.fSoundfileBuffers)==null?void 0:P[M],a,o,r*i.ratio)),!((C=n.prepare)==null?void 0:C.call(n,0,i.index,g,i.data+B*f)))throw new Error(`Response ${M} cannot be prepared !`)})}}installConvolves(e,t,s){if(e.length===0)return;let n=new Int32Array(t.buffer);for(let{index:r,data:i,files:a,current:o}of e)n.set([o,a.length,i],s+r>>2)}findConvolve(e){return this.fConvolves.find(t=>t.paths.includes(e))}updateOutputs(){this.fOutputsItems.length>0&&this.fOutputHandler&&this.fOutputsTimer--===0&&(this.fOutputsTimer=5,this.fOutputsItems.forEach(e=>{var t;return(t=this.fOutputHandler)==null?void 0:t.call(this,e,this.getParamValue(e))}))}metadata(e){this.fJSONDsp.meta&&this.fJSONDsp.meta.forEach(t=>e(Object.keys(t)[0],t[Object.keys(t)[0]]))}compute(e,t,s,n){return!1}static growMemoryTo(e,t){let s=e.buffer.byteLength;t>s&&e.grow(Math.ceil((t-s)/65536))}blockFrames(e){if(e===void 0)return this.fBufferSize;if(!Number.isInteger(e)||e<0||e>this.fBufferSize)throw new RangeError(`compute: count must be a whole number of frames in [0, ${this.fBufferSize}], not ${e}`);return e}setOutputParamHandler(e){this.fOutputHandler=e}getOutputParamHandler(){return this.fOutputHandler}callOutputParamHandler(e,t){this.fOutputHandler&&this.fOutputHandler(e,t)}setInputParamHandler(e){this.fInputHandler=e}getInputParamHandler(){return this.fInputHandler}callInputParamHandler(e,t){this.fInputHandler&&this.fInputHandler(e,t)}setComputeHandler(e){this.fComputeHandler=e}getComputeHandler(){return this.fComputeHandler}setPlotHandler(e){this.fPlotHandler=e}getPlotHandler(){return this.fPlotHandler}setNonFiniteHandler(e){this.fNonFiniteHandler=e}getNonFiniteHandler(){return this.fNonFiniteHandler}clearNonFinite(){if(!this.fNonFiniteHandler)return;let e=!1,t=this.getNumOutputs();for(let s=0;s<t;s++){let n=this.fOutChannels[s],r=0;for(let i=0;i<n.length;i++)r+=n[i];if(r-r!==0)for(let i=0;i<n.length;i++){let a=n[i];a-a!==0&&(n[i]=0,e=!0)}}e&&!this.fNonFiniteReported&&(this.fNonFiniteReported=!0,this.fNonFiniteHandler())}getNumInputs(){return-1}getNumOutputs(){return-1}static parseMidiChannel(e){if(!e)return 0;let t,s="";for(let r of e)if(typeof r.options=="string"){let i=r.options.match(/\\[midichannel:([^\\]]*)\\]/);i&&(t=i[1],s="[midichannel] option")}if(t===void 0)for(let r of e)typeof r.midichannel=="string"&&(t=r.midichannel,s="midichannel metadata");if(t===void 0||t.trim()==="")return 0;let n=/^\\s*\\d+\\s*$/.test(t)?Number(t):NaN;return n>=0&&n<=16?n:(console.warn(`Faust: invalid MIDI channel \'${t}\' in ${s}: should be in 1..16, or 0 for all channels`),0)}setMidiChannel(e){this.fMidiChannel=Number.isInteger(e)&&e>=0&&e<=16?e:0}getMidiChannel(){return this.fMidiChannel}acceptMidiStatus(e){return this.fMidiChannel===0||e>=240||(e&15)===this.fMidiChannel-1}midiMessage(e){if(!this.acceptMidiStatus(e[0]))return;this.fPlotHandler&&this.fCachedEvents.push({data:e,type:"midi"});let t=e[0]>>4,s=e[0]&15,n=e[1],r=e[2];if(t===11)return this.ctrlChange(s,n,r);if(t===14)return this.pitchWheel(s,r*128+n);if(t===9)return r>0?this.keyOn(s,n,r):this.keyOff(s,n,r);if(t===8)return this.keyOff(s,n,r)}ctrlChange(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"ctrlChange",data:[e,t,s]}),this.fCtrlLabel[t].length&&this.fCtrlLabel[t].forEach(n=>{let{path:r,chan:i}=n;(i===0||e===i-1)&&(this.setParamValue(r,H.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOn(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOn",data:[e,t,s]}),this.fMidiKeyOnLabel[t].forEach(n=>{let{path:r,chan:i}=n;(i===0||e===i-1)&&(this.setParamValue(r,H.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:i}=n;(i===0||e===i-1)&&(this.setParamValue(r,H.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}keyOff(e,t,s){this.fPlotHandler&&this.fCachedEvents.push({type:"keyOff",data:[e,t,s]}),this.fMidiKeyOffLabel[t].forEach(n=>{let{path:r,chan:i}=n;(i===0||e===i-1)&&(this.setParamValue(r,H.remap(s,0,127,n.min,n.max)),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))}),this.fMidiKeyLabel[t].forEach(n=>{let{path:r,chan:i}=n;(i===0||e===i-1)&&(this.setParamValue(r,0),this.fOutputHandler&&this.fOutputHandler(r,this.getParamValue(r)))})}pitchWheel(e,t){this.fPlotHandler&&this.fCachedEvents.push({type:"pitchWheel",data:[e,t]}),this.fPitchwheelLabel.forEach(s=>{let{path:n,chan:r}=s;(r===0||e===r-1)&&(this.setParamValue(n,H.remap(t,0,16383,s.min,s.max)),this.fOutputHandler&&this.fOutputHandler(n,this.getParamValue(n)))})}setParamValue(e,t){}getParamValue(e){return 0}getParams(){return this.fInputsItems}getMeta(){return this.fJSONDsp}getJSON(){return JSON.stringify(this.getMeta())}getUI(){return this.fJSONDsp.ui}getDescriptors(){return this.fDescriptor}hasSoundfiles(){return this.fSoundfiles.length>0}startSensors(){this.startSensors()}stopSensors(){this.stopSensors()}init(){}instanceInit(){}instanceClear(){}instanceConstants(){}instanceResetUserInterface(){}start(){this.fProcessing=!0}stop(){this.fProcessing=!1}destroy(){this.fDestroyed=!0,this.fOutputHandler=null,this.fInputHandler=null,this.fComputeHandler=null,this.fPlotHandler=null}};y(H,"FaustBaseWebAudioDsp"),H.gDebug=!1;var U=H,ae=class ae extends U{constructor(t,s,n,r,i){super(n,r,i);this.fRenderSlice=y((t,s)=>{this.setBufferOffset(t),this.fInstance.api.compute(this.fDSP,s,this.fAudioInputs,this.fAudioOutputs)},"fRenderSlice");if(this.fInstance=t,this.fSampleRate=s,this.fJSONDsp=JSON.parse(this.fInstance.json),this.fMidiChannel=U.parseMidiChannel(this.fJSONDsp.meta),U.parseUI(this.fJSONDsp.ui,this.fUICallback),this.fEndMemory=this.initMemory(),this.fInstance.api.init(this.fDSP,s),this.fSoundfiles.length>0){let a=new j(this.fInstance.memory,this.fEndMemory);this.initSoundfileMemory(a,this.fDSP)}if(this.fConvolves.length>0){let a=new j(this.fInstance.memory,this.fSoundfiles.length>0?this.fInstance.memory.buffer.byteLength:this.fEndMemory);this.prepareConvolves(this.fConvolves,a,this.fInstance.memory,this.fInstance.api,s),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP)}}init(){this.fInstance.api.init(this.fDSP,this.fSampleRate),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP)}instanceInit(){this.fInstance.api.instanceInit(this.fDSP,this.fSampleRate)}instanceClear(){this.fInstance.api.instanceClear(this.fDSP)}instanceConstants(){this.fInstance.api.instanceConstants(this.fDSP,this.fSampleRate)}instanceResetUserInterface(){this.fInstance.api.instanceResetUserInterface(this.fDSP)}initMemory(){this.fDSP=0;let t=this.fJSONDsp.size;this.fAudioInputs=t,this.fAudioOutputs=this.fAudioInputs+this.getNumInputs()*this.fPtrSize;let s=this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize,n=s+this.getNumInputs()*this.fBufferSize*this.fSampleSize,r=n+this.getNumOutputs()*this.fBufferSize*this.fSampleSize;U.growMemoryTo(this.fInstance.memory,r);let i=this.fInstance.memory.buffer,a=new Int32Array(i),o=this.fSampleSize===4?new Float32Array(i):new Float64Array(i);if(this.getNumInputs()>0){for(let l=0;l<this.getNumInputs();l++)a[(this.fAudioInputs>>2)+l]=s+this.fBufferSize*this.fSampleSize*l;let f=a.subarray(this.fAudioInputs>>2,this.fAudioInputs+this.getNumInputs()*this.fPtrSize>>2);for(let l=0;l<this.getNumInputs();l++)this.fInChannels[l]=o.subarray(f[l]>>Math.log2(this.fSampleSize),f[l]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}if(this.getNumOutputs()>0){for(let l=0;l<this.getNumOutputs();l++)a[(this.fAudioOutputs>>2)+l]=n+this.fBufferSize*this.fSampleSize*l;let f=a.subarray(this.fAudioOutputs>>2,this.fAudioOutputs+this.getNumOutputs()*this.fPtrSize>>2);for(let l=0;l<this.getNumOutputs();l++)this.fOutChannels[l]=o.subarray(f[l]>>Math.log2(this.fSampleSize),f[l]+this.fBufferSize*this.fSampleSize>>Math.log2(this.fSampleSize))}this.fHEAP32=a,this.fInBase=[];for(let f=0;f<this.getNumInputs();f++)this.fInBase[f]=a[(this.fAudioInputs>>2)+f];this.fOutBase=[];for(let f=0;f<this.getNumOutputs();f++)this.fOutBase[f]=a[(this.fAudioOutputs>>2)+f];return r}toString(){return`============== Mono Memory layout ==============\n        this.fBufferSize: ${this.fBufferSize}\n        this.fJSONDsp.size: ${this.fJSONDsp.size}\n        this.fAudioInputs: ${this.fAudioInputs}\n        this.fAudioOutputs: ${this.fAudioOutputs}\n        this.fDSP: ${this.fDSP}`}compute(t,s,n,r){if(this.fDestroyed)return!1;let i=this.blockFrames(r);if(!this.fProcessing)return this.applyEvents(n),!0;if(this.fFirstCall&&(this.initMemory(),this.fFirstCall=!1),typeof t=="function")t(this.fInChannels);else{if(this.getNumInputs()>0&&(!t||!t[0]||t[0].length===0))return this.applyEvents(n),!0;if(this.getNumOutputs()>0&&typeof s!="function"&&(!s||!s[0]||s[0].length===0))return this.applyEvents(n),!0;if(t!==void 0)for(let o=0;o<Math.min(this.getNumInputs(),t.length);o++)this.fInChannels[o].set(t[o])}this.fComputeHandler&&this.fComputeHandler(i),this.renderBlock(n,this.fRenderSlice,i),this.updateOutputs(),this.clearNonFinite();let a=this.fOutChannels;if(typeof s=="function")s(this.fOutChannels);else{for(let o=0;o<Math.min(this.getNumOutputs(),s.length);o++){let f=this.fOutChannels[o];s[o].set(f)}a=s}return this.fPlotHandler&&(this.fPlotHandler(a,this.fBufferNum++,this.fCachedEvents.length?this.fCachedEvents:void 0),this.fCachedEvents=[]),!0}metadata(t){super.metadata(t)}getNumInputs(){return this.fInstance.api.getNumInputs(this.fDSP)}getNumOutputs(){return this.fInstance.api.getNumOutputs(this.fDSP)}setParamValue(t,s){let n=this.findConvolve(t);if(n)return n.current=Math.trunc(s),this.installConvolves(this.fConvolves,this.fInstance.memory,this.fDSP);let r=this.fPathTable[t];if(r===void 0)return this.warnUnknownPath(t,"ignored");this.fPlotHandler&&this.fCachedEvents.push({type:"param",data:{path:t,value:s}}),this.fInstance.api.setParamValue(this.fDSP,r,s),this.callInputParamHandler(t,this.getParamValue(t))}getParamValue(t){let s=this.findConvolve(t);if(s)return s.current;let n=this.fPathTable[t];return n===void 0?(this.warnUnknownPath(t,"returning 0"),0):this.fInstance.api.getParamValue(this.fDSP,n)}getMeta(){return this.fJSONDsp}getJSON(){return this.fInstance.json}getDescriptors(){return this.fDescriptor}getUI(){return this.fJSONDsp.ui}};y(ae,"FaustMonoWebAudioDsp");var K=ae;fe({FaustBaseWebAudioDsp:U,FaustMonoWebAudioDsp:K,FaustWasmInstantiator:le,FaustAudioWorkletProcessorCommunicator:J,FFTUtils},faustData);})();\n';

// src/worklet/sharedProcessorNames.ts
var kSharedMonoProcessor = "faustwasm-mono";
var kSharedPolyProcessor = "faustwasm-poly";
var kSharedFFTProcessor = "faustwasm-fft";

// src/FaustDspGenerator.ts
var createWorkletNode = (processorName, create, usualCause = "") => {
  try {
    return create();
  } catch (error) {
    throw new Error(
      `Faust: the AudioWorkletProcessor "${processorName}" did not register. The module loaded, so the failure happened while it ran \u2014 its error is reported in the AudioWorklet scope and appears in the browser console above this one.${usualCause ? ` ${usualCause}` : ""} Original error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};
var gSharedWorkletModules = /* @__PURE__ */ new WeakMap();
var addSharedWorkletModule = (context, url, expected = kProcessorModule) => {
  const key = String(url);
  let modules = gSharedWorkletModules.get(context);
  if (!modules) {
    modules = /* @__PURE__ */ new Map();
    gSharedWorkletModules.set(context, modules);
  }
  let added = modules.get(key);
  if (!added) {
    const forget = modules;
    added = context.audioWorklet.addModule(key).catch((error) => {
      forget.delete(key);
      const failure = new Error(
        `Faust: the AudioWorklet module at ${key} did not load. It has to be ${expected}, served as JavaScript, from an origin the page's Content Security Policy allows in script-src. Original error: ${error instanceof Error ? error.message : String(error)}`
      );
      failure.cause = error;
      throw failure;
    });
    modules.set(key, added);
  }
  return added;
};
var isFFTUtils = (x) => typeof x === "function" || typeof (x == null ? void 0 : x.getFFT) === "function";
var kProcessorModule = "dist/worklet/faust-processor.js of the same version of @grame/faustwasm";
var kFFTProcessorModule = "a module that imports dist/worklet/faust-fft-processor.js of the same version of @grame/faustwasm and calls registerFaustFFTProcessor with its FFTUtils, under the processorName given to createFFTNode if any";
var sharedModuleCause = (url, expected = kProcessorModule) => `The module at ${String(url)} has to be ${expected}.`;
var _FaustMonoDspGenerator = class _FaustMonoDspGenerator {
  constructor() {
    this.factory = null;
  }
  async compile(compiler, name, code, args) {
    this.factory = await compiler.createMonoDSPFactory(name, code, args);
    if (this.factory) {
      this.name = name;
      return this;
    } else {
      return null;
    }
  }
  addSoundfiles(soundfileMap) {
    if (!this.factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    for (const id in soundfileMap) {
      this.factory.soundfiles[id] = soundfileMap[id];
    }
  }
  getSoundfileList() {
    if (!this.factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(this.factory.json);
    const map = SoundfileReader_default.findSoundfilesFromMeta(meta);
    if (!map) return [];
    return Object.keys(map);
  }
  createNode(context, nameOrOptions, ...rest) {
    if (nameOrOptions === null || typeof nameOrOptions !== "object")
      return this.createNodeAux(context, nameOrOptions, ...rest);
    const {
      name,
      factory,
      sp,
      bufferSize,
      processorName,
      processorOptions,
      workletURL
    } = nameOrOptions;
    return this.createNodeAux(
      context,
      name,
      factory,
      sp,
      bufferSize,
      processorName,
      processorOptions,
      workletURL
    );
  }
  async createNodeAux(context, name = this.name, factory = this.factory, sp = false, bufferSize = 1024, processorName = (factory == null ? void 0 : factory.shaKey) || name, processorOptions = {}, workletURL) {
    var _a, _b;
    if (!factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(factory.json);
    const sampleSize = meta.compile_options.match("-double") ? 8 : 4;
    factory.soundfiles = await SoundfileReader_default.loadSoundfiles(
      meta,
      factory.soundfiles || {},
      context
    );
    if (sp) {
      const instance = await FaustWasmInstantiator_default.createAsyncMonoDSPInstance(factory);
      const monoDsp = new FaustMonoWebAudioDsp(
        instance,
        context.sampleRate,
        sampleSize,
        bufferSize,
        factory.soundfiles
      );
      const sp2 = context.createScriptProcessor(
        bufferSize,
        monoDsp.getNumInputs(),
        monoDsp.getNumOutputs()
      );
      Object.setPrototypeOf(sp2, FaustMonoScriptProcessorNode.prototype);
      sp2.setupNode(monoDsp);
      return sp2;
    } else if (workletURL) {
      await addSharedWorkletModule(context, workletURL);
      const node = createWorkletNode(
        kSharedMonoProcessor,
        () => new FaustMonoAudioWorkletNode(context, {
          sharedProcessor: true,
          processorOptions: {
            factory,
            sampleSize,
            ...processorOptions,
            // Last: the processor the node is made of
            name: kSharedMonoProcessor
          }
        }),
        sharedModuleCause(workletURL)
      );
      return node;
    } else {
      if (!_FaustMonoDspGenerator.gWorkletProcessors.has(context))
        _FaustMonoDspGenerator.gWorkletProcessors.set(
          context,
          /* @__PURE__ */ new Set()
        );
      if (!((_a = _FaustMonoDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _a.has(processorName))) {
        const processorCode = `
// DSP name and JSON string for DSP are generated
const faustData = ${JSON.stringify({
          processorName,
          dspName: name,
          dspMeta: meta,
          poly: false
        })};
// The processor itself, bundled at this package's build time into one
// self-contained string (see build-worklets.js), so that no bundler minifying
// the application can break its internal references.
${monoProcessorSource}
`;
        const url = URL.createObjectURL(
          new Blob([processorCode], { type: "text/javascript" })
        );
        await context.audioWorklet.addModule(url);
        (_b = _FaustMonoDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _b.add(processorName);
      }
      const node = createWorkletNode(
        processorName,
        () => new FaustMonoAudioWorkletNode(context, {
          processorOptions: {
            name: processorName,
            factory,
            sampleSize,
            ...processorOptions
          }
        })
      );
      return node;
    }
  }
  createFFTNode(context, fftUtilsOrOptions, ...rest) {
    if (isFFTUtils(fftUtilsOrOptions))
      return this.createFFTNodeAux(context, fftUtilsOrOptions, ...rest);
    const {
      fftUtils,
      name,
      factory,
      fftOptions,
      processorName,
      processorOptions,
      workletURL
    } = fftUtilsOrOptions;
    if (!workletURL && !fftUtils)
      return Promise.reject(
        new TypeError(
          "Faust: createFFTNode needs fftUtils, or a workletURL whose module brings its own"
        )
      );
    return this.createFFTNodeAux(
      context,
      fftUtils,
      name,
      factory,
      fftOptions,
      // The shared processor goes by its own name, unless the module
      // registered it under another
      processorName != null ? processorName : workletURL ? kSharedFFTProcessor : void 0,
      processorOptions,
      workletURL
    );
  }
  async createFFTNodeAux(context, fftUtils, name = this.name, factory = this.factory, fftOptions = {}, processorName = (factory == null ? void 0 : factory.shaKey) ? `${factory.shaKey}_fft` : name, processorOptions = {}, workletURL) {
    if (!factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(factory.json);
    const sampleSize = meta.compile_options.match("-double") ? 8 : 4;
    factory.soundfiles = await SoundfileReader_default.loadSoundfiles(
      meta,
      factory.soundfiles || {},
      context
    );
    let node;
    if (workletURL) {
      await addSharedWorkletModule(
        context,
        workletURL,
        kFFTProcessorModule
      );
      node = createWorkletNode(
        processorName,
        () => new FaustMonoAudioWorkletNode(context, {
          channelCount: Math.max(1, Math.ceil(meta.inputs / 3)),
          outputChannelCount: [Math.ceil(meta.outputs / 2)],
          sharedProcessor: true,
          processorOptions: {
            factory,
            sampleSize,
            ...processorOptions,
            // Last: the processor the node is made of
            name: processorName
          }
        }),
        sharedModuleCause(workletURL, kFFTProcessorModule)
      );
    } else {
      node = await this.createFFTBlobNode(
        context,
        fftUtils,
        name,
        factory,
        meta,
        sampleSize,
        fftOptions,
        processorName,
        processorOptions
      );
    }
    if (!node) return node;
    if (fftOptions.fftSize) {
      const param = node.parameters.get("fftSize");
      if (param) param.value = fftOptions.fftSize;
    }
    if (fftOptions.fftOverlap) {
      const param = node.parameters.get("fftOverlap");
      if (param) param.value = fftOptions.fftOverlap;
    }
    if (typeof fftOptions.defaultWindowFunction === "number") {
      const param = node.parameters.get("windowFunction");
      if (param) param.value = fftOptions.defaultWindowFunction + 1;
    }
    if (typeof fftOptions.noIFFT === "boolean") {
      const param = node.parameters.get("noIFFT");
      if (param) param.value = +fftOptions.noIFFT;
    }
    return node;
  }
  /** The FFT node of a processor module loaded from a `blob:` URL */
  async createFFTBlobNode(context, fftUtils, name, factory, meta, sampleSize, fftOptions, processorName, processorOptions) {
    var _a, _b;
    if (!_FaustMonoDspGenerator.gWorkletProcessors.has(context))
      _FaustMonoDspGenerator.gWorkletProcessors.set(context, /* @__PURE__ */ new Set());
    if (!((_a = _FaustMonoDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _a.has(processorName))) {
      const processorCode = `
// DSP name and JSON string for DSP are generated
const faustData = ${JSON.stringify({
        processorName,
        dspName: name,
        dspMeta: meta,
        fftOptions
      })};
// The caller's FFT implementation
var FFTUtils = ${fftUtils.toString()};
// The processor itself, bundled at this package's build time into one
// self-contained string (see build-worklets.js), so that no bundler minifying
// the application can break its internal references.
${fftProcessorSource}
`;
      const url = URL.createObjectURL(
        new Blob([processorCode], { type: "text/javascript" })
      );
      await context.audioWorklet.addModule(url);
      (_b = _FaustMonoDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _b.add(processorName);
    }
    return createWorkletNode(
      processorName,
      () => new FaustMonoAudioWorkletNode(context, {
        channelCount: Math.max(1, Math.ceil(meta.inputs / 3)),
        outputChannelCount: [Math.ceil(meta.outputs / 2)],
        processorOptions: {
          name: processorName,
          factory,
          sampleSize,
          ...processorOptions
        }
      }),
      "The `FFTUtils` class passed to `createFFTNode` runs there too, from its source text alone: it may not refer to anything outside its own body."
    );
  }
  async createAudioWorkletProcessor(name = this.name, factory = this.factory, processorName = (factory == null ? void 0 : factory.shaKey) || name) {
    if (!factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(factory.json);
    const dependencies = {
      FaustBaseWebAudioDsp,
      FaustMonoWebAudioDsp,
      FaustWasmInstantiator: FaustWasmInstantiator_default,
      FaustAudioWorkletProcessorCommunicator,
      FaustPolyWebAudioDsp: void 0,
      FaustWebAudioDspVoice: void 0
    };
    const faustData = {
      processorName,
      dspName: name,
      dspMeta: meta,
      poly: false
    };
    const Processor = FaustAudioWorkletProcessor_default(
      dependencies,
      faustData
    );
    return Processor;
  }
  async createOfflineProcessor(sampleRate, bufferSize, factory = this.factory, context) {
    if (!factory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(factory.json);
    const instance = await FaustWasmInstantiator_default.createAsyncMonoDSPInstance(factory);
    const sampleSize = meta.compile_options.match("-double") ? 8 : 4;
    if (context)
      factory.soundfiles = await SoundfileReader_default.loadSoundfiles(
        meta,
        factory.soundfiles || {},
        context
      );
    const monoDsp = new FaustMonoWebAudioDsp(
      instance,
      sampleRate,
      sampleSize,
      bufferSize,
      factory.soundfiles
    );
    return new FaustMonoOfflineProcessor(monoDsp, bufferSize);
  }
  getMeta() {
    return JSON.parse(this.factory.json);
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.getMeta().ui;
  }
};
// Set of all created WorkletProcessors, each of them has to be unique
_FaustMonoDspGenerator.gWorkletProcessors = /* @__PURE__ */ new Map();
var FaustMonoDspGenerator = _FaustMonoDspGenerator;
var _FaustPolyDspGenerator = class _FaustPolyDspGenerator {
  constructor() {
    this.voiceFactory = null;
    this.effectFactory = null;
  }
  async compile(compiler, name, dspCodeAux, args, effectCodeAux = `dsp_code = environment{
                ${dspCodeAux}
            };
            process = dsp_code.effect;`) {
    try {
      this.effectFactory = await compiler.createPolyDSPFactory(
        name,
        effectCodeAux,
        args
      );
      if (this.effectFactory) {
        const effectJSON = JSON.parse(this.effectFactory.json);
        const ins = effectJSON.inputs;
        const outs = effectJSON.outputs;
        const adaptors = `bus(n) = par(i,n,_);
pad(n,w) = bus(n), par(i,w-n,0);
width(F) = max(outputs(F), max(${ins},${outs}));
adapt(1,n,m) = bus(n) <: bus(m);
adapt(0,n,m) = bus(n) :> bus(m);
// n channels to w: split when the effect takes w inputs, padded with silent channels otherwise
widen(1,d,n,w) = bus(n);
widen(0,1,n,w) = adapt(1,n,w);
widen(0,0,n,w) = pad(n,w);
// the voice's n channels out of the w of the buffers, the silent ones dropped
real(1,n,w) = bus(n);
real(0,n,w) = bus(n), par(i,w-n,!);
// the w channels to the effect's e inputs: the voice's own channels adapted to them
narrow(1,n,w,e) = bus(w);
narrow(0,n,w,e) = real(n == w, n, w) : adapt(n <= e, n, e);
`;
        const dspCode = `${adaptors}
adaptor(F) = widen(outputs(F) == width(F), ${ins} == width(F), outputs(F), width(F));
dsp_code = environment{
    ${dspCodeAux}
};
process = dsp_code.process : adaptor(dsp_code.process);
`;
        const effectCode = `${adaptors}
adaptorIns(F) = narrow(width(F) == ${ins}, outputs(F), width(F), ${ins});
adaptorOuts(F) = widen(${outs} == width(F), 0, ${outs}, width(F));
dsp_code = environment{
    ${dspCodeAux}
};
process = adaptorIns(dsp_code.process) : dsp_code.effect : adaptorOuts(dsp_code.process);
`;
        this.voiceFactory = await compiler.createPolyDSPFactory(
          name,
          dspCode,
          args
        );
        try {
          this.effectFactory = await compiler.createPolyDSPFactory(
            name,
            effectCode,
            args + " -inpl"
          );
        } catch (e) {
          console.warn(e);
          this.effectFactory = null;
          this.voiceFactory = await compiler.createPolyDSPFactory(
            name,
            dspCodeAux,
            args
          );
        }
      }
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e != null ? e : "unknown error");
      if (!errorMessage.includes("undefined symbol : effect")) {
        console.warn(e);
      }
      this.effectFactory = null;
      this.voiceFactory = await compiler.createPolyDSPFactory(
        name,
        dspCodeAux,
        args
      );
    }
    if (this.voiceFactory) {
      this.name = name;
      const voiceMeta = JSON.parse(this.voiceFactory.json);
      const isDouble = voiceMeta.compile_options.match("-double");
      const { mixerBuffer, mixerModule } = await compiler.getAsyncInternalMixerModule(!!isDouble);
      this.mixerBuffer = mixerBuffer;
      this.mixerModule = mixerModule;
      return this;
    } else {
      return null;
    }
  }
  addSoundfiles(soundfileMap) {
    if (!this.voiceFactory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    for (const id in soundfileMap) {
      this.voiceFactory.soundfiles[id] = soundfileMap[id];
    }
  }
  getSoundfileList() {
    if (!this.voiceFactory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const meta = JSON.parse(this.voiceFactory.json);
    const map = SoundfileReader_default.findSoundfilesFromMeta(meta);
    if (!map) return [];
    if (!this.effectFactory) return Object.keys(map);
    const effectMeta = JSON.parse(this.effectFactory.json);
    const effectMap = SoundfileReader_default.findSoundfilesFromMeta(effectMeta);
    return Object.keys({ ...effectMap, ...map });
  }
  createNode(context, voicesOrOptions, ...rest) {
    if (voicesOrOptions === null || typeof voicesOrOptions !== "object")
      return this.createNodeAux(context, voicesOrOptions, ...rest);
    const {
      voices,
      name,
      voiceFactory,
      mixerModule,
      effectFactory,
      sp,
      bufferSize,
      processorName,
      processorOptions,
      workletURL
    } = voicesOrOptions;
    return this.createNodeAux(
      context,
      voices,
      name,
      voiceFactory,
      mixerModule,
      effectFactory,
      sp,
      bufferSize,
      processorName,
      processorOptions,
      workletURL
    );
  }
  async createNodeAux(context, voices, name = this.name, voiceFactory = this.voiceFactory, mixerModule = this.mixerModule, effectFactory = this.effectFactory, sp = false, bufferSize = 1024, processorName = ((voiceFactory == null ? void 0 : voiceFactory.shaKey) || "") + ((effectFactory == null ? void 0 : effectFactory.shaKey) || "") || `${name}_poly`, processorOptions = {}, workletURL) {
    var _a, _b;
    if (!voiceFactory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const voiceMeta = JSON.parse(voiceFactory.json);
    const effectMeta = effectFactory ? JSON.parse(effectFactory.json) : void 0;
    const sampleSize = voiceMeta.compile_options.match("-double") ? 8 : 4;
    voiceFactory.soundfiles = await SoundfileReader_default.loadSoundfiles(
      voiceMeta,
      voiceFactory.soundfiles || {},
      context
    );
    if (effectFactory)
      effectFactory.soundfiles = await SoundfileReader_default.loadSoundfiles(
        effectMeta,
        effectFactory.soundfiles || {},
        context
      );
    if (sp) {
      const instance = await FaustWasmInstantiator_default.createAsyncPolyDSPInstance(
        voiceFactory,
        mixerModule,
        voices,
        effectFactory || void 0
      );
      const soundfiles = {
        ...effectFactory == null ? void 0 : effectFactory.soundfiles,
        ...voiceFactory.soundfiles
      };
      const polyDsp = new FaustPolyWebAudioDsp(
        instance,
        context.sampleRate,
        sampleSize,
        bufferSize,
        soundfiles,
        processorOptions.stopLevel
      );
      const sp2 = context.createScriptProcessor(
        bufferSize,
        polyDsp.getNumInputs(),
        polyDsp.getNumOutputs()
      );
      Object.setPrototypeOf(sp2, FaustPolyScriptProcessorNode.prototype);
      sp2.setupNode(polyDsp);
      return sp2;
    } else if (workletURL) {
      await addSharedWorkletModule(context, workletURL);
      const node = createWorkletNode(
        kSharedPolyProcessor,
        () => new FaustPolyAudioWorkletNode(context, {
          sharedProcessor: true,
          processorOptions: {
            voiceFactory,
            mixerModule,
            voices,
            sampleSize,
            effectFactory: effectFactory || void 0,
            ...processorOptions,
            // Last: the processor the node is made of
            name: kSharedPolyProcessor
          }
        }),
        sharedModuleCause(workletURL)
      );
      return node;
    } else {
      if (!_FaustPolyDspGenerator.gWorkletProcessors.has(context))
        _FaustPolyDspGenerator.gWorkletProcessors.set(
          context,
          /* @__PURE__ */ new Set()
        );
      if (!((_a = _FaustPolyDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _a.has(processorName))) {
        const processorCode = `
// DSP name and JSON string for DSP are generated
const faustData = ${JSON.stringify({
          processorName,
          dspName: name,
          dspMeta: voiceMeta,
          poly: true,
          effectMeta
        })};
// The processor itself, bundled at this package's build time into one
// self-contained string (see build-worklets.js), so that no bundler minifying
// the application can break its internal references.
${polyProcessorSource}
`;
        const url = URL.createObjectURL(
          new Blob([processorCode], { type: "text/javascript" })
        );
        await context.audioWorklet.addModule(url);
        (_b = _FaustPolyDspGenerator.gWorkletProcessors.get(context)) == null ? void 0 : _b.add(processorName);
      }
      const node = createWorkletNode(
        processorName,
        () => new FaustPolyAudioWorkletNode(context, {
          processorOptions: {
            name: processorName,
            voiceFactory,
            mixerModule,
            voices,
            sampleSize,
            effectFactory: effectFactory || void 0,
            ...processorOptions
          }
        }),
        "A duplicate control path shared between `process` and `effect` is the usual cause."
      );
      return node;
    }
  }
  async createAudioWorkletProcessor(name = this.name, voiceFactory = this.voiceFactory, effectFactory = this.effectFactory, processorName = ((voiceFactory == null ? void 0 : voiceFactory.shaKey) || "") + ((effectFactory == null ? void 0 : effectFactory.shaKey) || "") || `${name}_poly`) {
    if (!voiceFactory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const voiceMeta = JSON.parse(voiceFactory.json);
    const effectMeta = effectFactory ? JSON.parse(effectFactory.json) : void 0;
    const dependencies = {
      FaustBaseWebAudioDsp,
      FaustMonoWebAudioDsp: void 0,
      FaustWasmInstantiator: FaustWasmInstantiator_default,
      FaustPolyWebAudioDsp,
      FaustWebAudioDspVoice,
      FaustAudioWorkletProcessorCommunicator
    };
    const faustData = {
      processorName,
      dspName: name,
      dspMeta: voiceMeta,
      poly: true,
      effectMeta
    };
    const Processor = FaustAudioWorkletProcessor_default(
      dependencies,
      faustData
    );
    return Processor;
  }
  async createOfflineProcessor(sampleRate, bufferSize, voices, voiceFactory = this.voiceFactory, mixerModule = this.mixerModule, effectFactory = this.effectFactory, context, stopLevel) {
    if (!voiceFactory)
      throw new Error(
        "Code is not compiled, please define the factory or call `await this.compile()` first."
      );
    const voiceMeta = JSON.parse(voiceFactory.json);
    const effectMeta = effectFactory ? JSON.parse(effectFactory.json) : void 0;
    const instance = await FaustWasmInstantiator_default.createAsyncPolyDSPInstance(
      voiceFactory,
      mixerModule,
      voices,
      effectFactory || void 0
    );
    const sampleSize = voiceMeta.compile_options.match("-double") ? 8 : 4;
    if (context) {
      voiceFactory.soundfiles = await SoundfileReader_default.loadSoundfiles(
        voiceMeta,
        voiceFactory.soundfiles || {},
        context
      );
      if (effectFactory)
        effectFactory.soundfiles = await SoundfileReader_default.loadSoundfiles(
          effectMeta,
          effectFactory.soundfiles || {},
          context
        );
    }
    const soundfiles = {
      ...effectFactory == null ? void 0 : effectFactory.soundfiles,
      ...voiceFactory.soundfiles
    };
    const polyDsp = new FaustPolyWebAudioDsp(
      instance,
      sampleRate,
      sampleSize,
      bufferSize,
      soundfiles,
      stopLevel
    );
    return new FaustPolyOfflineProcessor(polyDsp, bufferSize);
  }
  getMeta() {
    const o = this.voiceFactory ? JSON.parse(this.voiceFactory.json) : null;
    const e = this.effectFactory ? JSON.parse(this.effectFactory.json) : null;
    const r = { ...o };
    if (e) {
      r.ui = [
        {
          type: "tgroup",
          label: "Sequencer",
          items: [
            { type: "vgroup", label: "Instrument", items: o.ui },
            { type: "vgroup", label: "Effect", items: e.ui }
          ]
        }
      ];
    } else {
      r.ui = [
        {
          type: "tgroup",
          label: "Polyphonic",
          items: [{ type: "vgroup", label: "Voices", items: o.ui }]
        }
      ];
    }
    return r;
  }
  getJSON() {
    return JSON.stringify(this.getMeta());
  }
  getUI() {
    return this.getMeta().ui;
  }
};
// Set of all created WorkletProcessors, each of them has to be unique
_FaustPolyDspGenerator.gWorkletProcessors = /* @__PURE__ */ new Map();
var FaustPolyDspGenerator = _FaustPolyDspGenerator;
var _FaustDspGenerator = class _FaustDspGenerator {
  // Analyze the metadata of a Faust JSON file and extract the [midi:on] and [nvoices:n] options
  extractMidiAndNvoices(jsonData) {
    const optionsMetadata = jsonData.meta.find((meta) => meta.options);
    if (optionsMetadata && optionsMetadata.options) {
      const options = optionsMetadata.options;
      const midiRegex = /\[midi:(on|off)\]/;
      const nvoicesRegex = /\[nvoices:(\d+)\]/;
      const midiMatch = options.match(midiRegex);
      const nvoicesMatch = options.match(nvoicesRegex);
      const midi = midiMatch ? midiMatch[1] === "on" : false;
      const nvoices = nvoicesMatch ? parseInt(nvoicesMatch[1], 10) : -1;
      return { midi, nvoices };
    } else {
      return { midi: false, nvoices: -1 };
    }
  }
  async createFaustNode(context, nameOrOptions, code, sp, bufferSize) {
    const options = nameOrOptions !== null && typeof nameOrOptions === "object" ? nameOrOptions : { name: nameOrOptions, code, sp, bufferSize };
    return this.createFaustNodeAux(context, options);
  }
  async createFaustNodeAux(context, { name, code, sp, bufferSize, workletURL, compiler }) {
    const getCompiler = async () => {
      if (compiler) return compiler;
      if (!_FaustDspGenerator.compilerPromise) {
        const baseURL = (typeof document !== "undefined" ? "src" in (document.currentScript || {}) ? document.currentScript.src : document.baseURI : void 0) || (typeof window !== "undefined" ? window.location.href : void 0);
        if (!baseURL)
          throw new Error("Cannot resolve libfaust-wasm location.");
        const jsURL = new URL(
          "../libfaust-wasm/libfaust-wasm.js",
          baseURL
        ).href;
        const dataURL = jsURL.replace(/c?js$/, "data");
        const wasmURL = jsURL.replace(/c?js$/, "wasm");
        _FaustDspGenerator.compilerPromise = instantiateFaustModuleFromFile_default(
          jsURL,
          dataURL,
          wasmURL
        ).then((module) => new FaustCompiler_default(new LibFaust_default(module)));
      }
      return _FaustDspGenerator.compilerPromise;
    };
    const args = "-ftz 2";
    try {
      const compiler2 = await getCompiler();
      const monoGenerator = new FaustMonoDspGenerator();
      const compiledMono = await monoGenerator.compile(
        compiler2,
        name,
        code,
        args
      );
      if (!compiledMono) return null;
      const { nvoices } = this.extractMidiAndNvoices(
        monoGenerator.getMeta()
      );
      if (nvoices > 0) {
        const polyGenerator = new FaustPolyDspGenerator();
        const compiledPoly = await polyGenerator.compile(
          compiler2,
          name,
          code,
          args
        );
        if (!compiledPoly) return null;
        return await polyGenerator.createNode(context, {
          voices: nvoices,
          name,
          sp,
          bufferSize,
          workletURL
        });
      }
      return await monoGenerator.createNode(context, {
        name,
        sp,
        bufferSize,
        workletURL
      });
    } catch (e) {
      console.error(e);
      return null;
    }
  }
};
_FaustDspGenerator.compilerPromise = null;
var FaustDspGenerator = _FaustDspGenerator;

// src/loadFaustModule.ts
var readFile = async (file, what) => {
  const source = await file;
  if (typeof source === "string" || source instanceof URL) {
    const response = await fetch(source);
    if (!response.ok)
      throw new Error(
        `Faust: cannot fetch ${what} from ${String(source)}: ${response.status} ${response.statusText}`
      );
    return response.arrayBuffer();
  }
  if (ArrayBuffer.isView(source))
    return new Uint8Array(
      source.buffer,
      source.byteOffset,
      source.byteLength
    ).slice().buffer;
  if (source instanceof ArrayBuffer || typeof SharedArrayBuffer !== "undefined" && source instanceof SharedArrayBuffer)
    return new Uint8Array(source).slice().buffer;
  if (source && typeof source.arrayBuffer === "function") {
    const response = source;
    if (response.ok === false)
      throw new Error(
        `Faust: cannot read ${what} from a response with status ${response.status} ${response.statusText}`
      );
    return source.arrayBuffer();
  }
  throw new TypeError(
    `Faust: ${what} must be an ArrayBuffer, a typed array, a Blob, a Response or a URL`
  );
};
var instantiateFaustModule = async (FaustModule, files) => {
  if (typeof FaustModule !== "function")
    throw new TypeError(
      "Faust: instantiateFaustModule takes the FaustModule function of libfaust-wasm first"
    );
  if (!files || files.wasm == null || files.data == null)
    throw new TypeError(
      "Faust: instantiateFaustModule needs both files, { wasm, data }"
    );
  const [wasmBinary, dataBinary] = await Promise.all([
    readFile(files.wasm, "libfaust-wasm.wasm"),
    readFile(files.data, "libfaust-wasm.data")
  ]);
  const g = globalThis;
  const inWorklet = !!g.AudioWorkletGlobalScope;
  if (inWorklet) {
    g.importScripts = () => {
    };
    g.self = { location: { href: "" } };
  }
  try {
    return await FaustModule({
      // Given, so the loader fetches neither file itself: where it would
      // look for them depends on the page, not on this package.
      wasmBinary,
      // libfaust-wasm preloads a single package, its .data file
      getPreloadedPackage: () => dataBinary
    });
  } finally {
    if (inWorklet) {
      delete g.importScripts;
      delete g.self;
    }
  }
};
var loadFaustModule_default = instantiateFaustModule;
export {
  FaustAudioWorkletNode,
  FaustBaseWebAudioDsp,
  FaustCmajor_default as FaustCmajor,
  FaustCompiler_default as FaustCompiler,
  FaustDspGenerator,
  FaustDspInstance,
  FaustMonoAudioWorkletNode,
  FaustMonoDspGenerator,
  FaustMonoOfflineProcessor,
  FaustMonoScriptProcessorNode,
  FaustMonoWebAudioDsp,
  FaustOfflineProcessor_default as FaustOfflineProcessor,
  FaustPolyAudioWorkletNode,
  FaustPolyDspGenerator,
  FaustPolyOfflineProcessor,
  FaustPolyScriptProcessorNode,
  FaustPolyWebAudioDsp,
  FaustScriptProcessorNode,
  FaustSvgDiagrams_default as FaustSvgDiagrams,
  FaustWasmInstantiator_default as FaustWasmInstantiator,
  FaustWebAudioDspVoice,
  LibFaust_default as LibFaust,
  Soundfile,
  SoundfileReader_default as SoundfileReader,
  WasmAllocator,
  WavDecoder_default as WavDecoder,
  WavEncoder_default as WavEncoder,
  ab2str,
  FaustAudioWorkletProcessor_default as getFaustAudioWorkletProcessor,
  FaustFFTAudioWorkletProcessor_default as getFaustFFTAudioWorkletProcessor,
  loadFaustModule_default as instantiateFaustModule,
  instantiateFaustModuleFromFile_default as instantiateFaustModuleFromFile,
  str2ab
};
//# sourceMappingURL=index.js.map
