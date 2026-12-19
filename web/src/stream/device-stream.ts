import { ScrcpyVideoCodecId, type ScrcpyMediaStreamPacket } from "@yume-chan/scrcpy";
import {
  BitmapVideoFrameRenderer,
  WebCodecsVideoDecoder,
  WebGLVideoFrameRenderer,
} from "@yume-chan/scrcpy-decoder-webcodecs";
import { PACKET_HEADER_BYTES, type ClientMessage, type ServerMessage } from "./protocol";

export interface DeviceStreamEvents {
  onMeta(meta: { width: number; height: number; deviceName: string | null }): void;
  onStatus(message: string): void;
  onError(message: string): void;
  onClosed(reason: string, leaseEnded: boolean): void;
  onFirstFrame(): void;
}

function decodePacket(buf: ArrayBuffer): ScrcpyMediaStreamPacket {
  const view = new DataView(buf);
  const data = new Uint8Array(buf, PACKET_HEADER_BYTES);
  if (view.getUint8(0) === 0) return { type: "configuration", data };
  const pts = view.getBigInt64(2);
  return { type: "data", keyframe: (view.getUint8(1) & 1) === 1, pts: pts < 0n ? undefined : pts, data };
}

/** Conexión de un browser con un emulador: decodifica el video en el canvas y manda los controles. */
export class DeviceStream {
  readonly canvas: HTMLCanvasElement;
  #ws: WebSocket;
  #decoder: WebCodecsVideoDecoder;
  #packets!: ReadableStreamDefaultController<ScrcpyMediaStreamPacket>;
  /** Ya se avisó el cierre (por mensaje del servidor o por corte): no se procesa nada más. */
  #ended = false;
  #disposed = false;
  #firstFrame = false;
  readonly stats = { packets: 0 };

  get framesRendered() {
    return this.#decoder.framesRendered;
  }

  get framesSkipped() {
    return this.#decoder.framesSkipped;
  }

  static get isSupported() {
    return WebCodecsVideoDecoder.isSupported;
  }

  constructor(avd: string, events: DeviceStreamEvents) {
    this.canvas = document.createElement("canvas");
    // Bitmap por defecto: con WebGL vimos que algunos browsers embebidos dejan de presentar el canvas
    // aunque los cuadros se decodifiquen. Se puede forzar WebGL con ?renderer=webgl.
    const wantWebGL = new URLSearchParams(location.search).get("renderer") === "webgl";
    const renderer =
      wantWebGL && WebGLVideoFrameRenderer.isSupported
        ? new WebGLVideoFrameRenderer(this.canvas)
        : new BitmapVideoFrameRenderer(this.canvas);
    this.#decoder = new WebCodecsVideoDecoder({ codec: ScrcpyVideoCodecId.H264, renderer });

    new ReadableStream<ScrcpyMediaStreamPacket>({
      start: (controller) => {
        this.#packets = controller;
      },
    })
      .pipeTo(this.#decoder.writable as unknown as WritableStream<ScrcpyMediaStreamPacket>)
      .catch(() => {});

    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.#ws = new WebSocket(`${proto}://${location.host}/ws/stream/${encodeURIComponent(avd)}`);
    this.#ws.binaryType = "arraybuffer";

    this.#ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.t === "meta") events.onMeta(msg);
        else if (msg.t === "status") events.onStatus(msg.message);
        else if (msg.t === "error") events.onError(msg.message);
        else if (msg.t === "closed" && !this.#ended) {
          this.#ended = true;
          events.onClosed(msg.reason, msg.leaseEnded === true);
        }
        return;
      }
      if (this.#ended) return;
      this.stats.packets++;
      const packet = decodePacket(ev.data as ArrayBuffer);
      this.#packets.enqueue(packet);
      if (!this.#firstFrame && packet.type === "data") {
        this.#firstFrame = true;
        events.onFirstFrame();
      }
    };

    this.#ws.onclose = (ev) => {
      if (!this.#ended) {
        this.#ended = true;
        events.onClosed(ev.reason || "Se cortó la conexión con el servidor", false);
      }
      this.dispose();
    };
  }

  send(msg: ClientMessage) {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(msg));
  }

  /** Captura del frame actual como PNG. */
  snapshot() {
    return this.#decoder.snapshot();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ended = true;
    try {
      this.#packets.close();
    } catch {
      // ya cerrado
    }
    this.#ws.close();
    this.#decoder.dispose();
  }
}
