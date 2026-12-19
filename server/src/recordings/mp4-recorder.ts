import type { ScrcpyMediaStreamPacket } from "@yume-chan/scrcpy";
import { EncodedPacket, EncodedVideoPacketSource, FilePathTarget, Mp4OutputFormat, Output } from "mediabunny";

/** Duración que se le da al último cuadro si no hay otro después (pantalla quieta). */
const MAX_LAST_FRAME_SECONDS = 10;
/** Duración de cada cuadro "de antes" (GOP): se decodifican pero prácticamente no se ven. */
const REPLAY_FRAME_SECONDS = 0.001;

/** Recorre las NAL units de un buffer Annex B (separadas por 00 00 01 o 00 00 00 01). */
function* nalUnits(data: Uint8Array): Generator<Uint8Array> {
  let start = -1;
  let i = 0;
  while (i + 2 < data.length) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      if (start >= 0) {
        let end = i;
        if (end > start && data[end - 1] === 0) end--;
        yield data.subarray(start, end);
      }
      i += 3;
      start = i;
    } else {
      i++;
    }
  }
  if (start >= 0 && start < data.length) yield data.subarray(start);
}

/** "avc1.PPCCLL" a partir del SPS (perfil, restricciones y nivel), como lo pide WebCodecs/MP4. */
export function avcCodecString(config: Uint8Array): string {
  for (const nal of nalUnits(config)) {
    if ((nal[0]! & 0x1f) === 7 && nal.length >= 4) {
      return `avc1.${[nal[1]!, nal[2]!, nal[3]!].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  throw new Error("La configuración de video no trae SPS");
}

function concat(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

interface Pending {
  data: Uint8Array;
  key: boolean;
  /** Segundos desde el primer cuadro. */
  ts: number;
  arrivedAt: number;
}

/**
 * Escribe en un MP4 los paquetes H.264 tal como salen de scrcpy, sin recodificar.
 *
 * - MP4 fragmentado: lo ya escrito queda reproducible aunque el servidor se corte a mitad.
 * - Cada cuadro dura lo que estuvo en pantalla para quien miraba: si la pantalla está quieta, dura eso.
 * - Arranca en el primer keyframe que recibe.
 */
export class Mp4Recorder {
  readonly #output: Output;
  readonly #source = new EncodedVideoPacketSource("avc");
  #chain: Promise<void> = Promise.resolve();
  #config?: Uint8Array;
  #started = false;
  /**
   * Cuándo se apretó Grabar. Cada cuadro va en el momento en que llegó (lo que vio la persona en el
   * browser). No usamos el pts del dispositivo: con la máquina cargada, el emulador genera cuadros
   * de relleno con pts cada 100 ms pero los entrega cada 300–500 ms, y el video quedaba más corto
   * que la realidad.
   */
  #startWall = Date.now();
  /** Timestamp del próximo cuadro "de antes". */
  #replayTs = 0;
  #pending?: Pending;
  #packets = 0;
  #lastTs = 0;
  #stopped = false;
  /** Error de escritura, o motivo por el que hay que cortar (por ejemplo, cambió la resolución). */
  error?: Error;
  /** Se llama una vez si la grabación no puede seguir. */
  onFatal?: (error: Error) => void;

  constructor(
    filePath: string,
    private readonly width: () => number,
    private readonly height: () => number,
  ) {
    this.#output = new Output({
      format: new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 1 }),
      target: new FilePathTarget(filePath),
    });
    this.#output.addVideoTrack(this.#source);
  }

  async start() {
    await this.#output.start();
  }

  /** Segundos grabados hasta ahora. */
  get durationSeconds() {
    return this.#lastTs;
  }

  get started() {
    return this.#started;
  }

  push(packet: ScrcpyMediaStreamPacket, replay = false) {
    if (this.#stopped || this.error) return;

    if (packet.type === "configuration") {
      if (this.started && this.#config && !sameBytes(this.#config, packet.data)) {
        // Un MP4 no puede cambiar de resolución a mitad del track (por ejemplo, al rotar).
        this.#fail(new Error("La resolución del emulador cambió; la grabación se cortó ahí"));
        return;
      }
      this.#config = packet.data;
      return;
    }

    if (!this.#started) {
      if (!packet.keyframe || !this.#config) return;
      this.#started = true;
    }

    const now = Date.now();
    let ts: number;
    // Ningún cuadro se descarta (los siguientes dependen de él para decodificar): si dos llegan
    // en el mismo milisegundo, el segundo se corre 1 ms.
    if (replay) {
      ts = this.#replayTs;
      this.#replayTs += REPLAY_FRAME_SECONDS;
    } else {
      // Sin cuadros previos, el video arranca en este primer cuadro (antes no había imagen).
      if (this.#packets === 0 && !this.#pending) this.#startWall = now;
      ts = Math.max(this.#replayTs, (now - this.#startWall) / 1000);
    }
    // El primer keyframe lleva SPS/PPS adelante: de ahí mediabunny arma la cabecera (avcC).
    const data = this.#packets === 0 ? concat(this.#config!, packet.data) : packet.data;

    if (this.#pending) {
      if (ts <= this.#pending.ts) ts = this.#pending.ts + 0.001;
      this.#write(this.#pending, ts - this.#pending.ts);
    }
    this.#pending = { data, key: packet.keyframe === true, ts, arrivedAt: now };
  }

  #write(p: Pending, duration: number) {
    const first = this.#packets === 0;
    this.#packets++;
    this.#lastTs = p.ts + duration;
    const meta = first
      ? {
          decoderConfig: {
            codec: avcCodecString(this.#config!),
            codedWidth: this.width(),
            codedHeight: this.height(),
          },
        }
      : undefined;
    const packet = new EncodedPacket(p.data, p.key ? "key" : "delta", p.ts, duration);
    this.#chain = this.#chain.then(() => this.#source.add(packet, meta)).catch((err) => this.#fail(err as Error));
  }

  #fail(error: Error) {
    if (this.error) return;
    this.error = error;
    this.onFatal?.(error);
  }

  /** Cierra el archivo. Devuelve los segundos grabados (0 si no llegó ningún keyframe). */
  async stop(): Promise<number> {
    if (this.#stopped) return this.#lastTs;
    this.#stopped = true;
    if (this.#pending) {
      const held = (Date.now() - this.#pending.arrivedAt) / 1000;
      this.#write(this.#pending, Math.min(MAX_LAST_FRAME_SECONDS, Math.max(1 / 60, held)));
      this.#pending = undefined;
    }
    await this.#chain;
    if (this.#packets > 0) await this.#output.finalize();
    else await this.#output.cancel();
    return this.#lastTs;
  }
}
