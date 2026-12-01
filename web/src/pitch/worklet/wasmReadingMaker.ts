// The `detector-wasm` module (crates/detector-wasm) behind a small typed
// face. It calls the module's C ABI exports directly: no glue generator. One
// instance holds one reading maker, so each processor instantiates its own.

/** The exports of crates/detector-wasm/src/lib.rs. */
interface DetectorExports {
  memory: WebAssembly.Memory;
  openstar_detector_start: (sampleRate: number, localMic: number) => number;
  openstar_detector_block_capacity: () => number;
  openstar_detector_push: (len: number) => number;
  openstar_detector_pitch: () => number;
  openstar_detector_clarity: () => number;
  openstar_detector_loudness: () => number;
  openstar_detector_end_frame: () => number;
  openstar_detector_window_len: () => number;
}

/**
 * A reading as the module reports it; `endFrame` counts frames fed to it,
 * and `windowLen` is the frames in its window (1024 or 1536).
 */
export interface WasmReading {
  pitch: number | null;
  clarity: number;
  loudness: number;
  endFrame: number;
  windowLen: number;
}

export interface WasmReadingMaker {
  /** The most samples one `push` takes. */
  readonly capacity: number;
  /** Feeds one block of at most `capacity` samples; the reading made at its end, if one was due. */
  push: (block: Float32Array) => WasmReading | null;
}

/**
 * A reading maker at `sampleRate`, on a Local mic's cadence (a reading every
 * 5 ms) when `localMic`, else a Phone's (every 10 ms).
 */
export function createWasmReadingMaker(
  module: WebAssembly.Module,
  sampleRate: number,
  localMic = false,
): WasmReadingMaker {
  const instance = new WebAssembly.Instance(module, {});
  const detector = instance.exports as unknown as DetectorExports;
  const input = detector.openstar_detector_start(sampleRate, localMic ? 1 : 0);
  const capacity = detector.openstar_detector_block_capacity();
  // The memory may grow (the detector allocates on its first window), which
  // detaches old views: make a new one whenever the buffer changed.
  let buffer: ArrayBuffer | null = null;
  let view = new Float32Array(0);

  return {
    capacity,
    push(block) {
      if (block.length > capacity)
        throw new Error(`a block holds at most ${String(capacity)} samples`);
      if (detector.memory.buffer !== buffer) {
        buffer = detector.memory.buffer;
        view = new Float32Array(buffer, input, capacity);
      }
      view.set(block);
      if (detector.openstar_detector_push(block.length) !== 1) return null;
      const pitch = detector.openstar_detector_pitch();
      return {
        pitch: Number.isNaN(pitch) ? null : pitch,
        clarity: detector.openstar_detector_clarity(),
        loudness: detector.openstar_detector_loudness(),
        endFrame: detector.openstar_detector_end_frame(),
        windowLen: detector.openstar_detector_window_len(),
      };
    },
  };
}
