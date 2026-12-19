import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdbServerClient } from "@yume-chan/adb";
import { AdbScrcpyClient, AdbScrcpyOptionsLatest } from "@yume-chan/adb-scrcpy";
import { AdbServerNodeTcpConnector } from "@yume-chan/adb-server-node-tcp";
import {
  AndroidKeyCode,
  AndroidKeyEventAction,
  AndroidMotionEventAction,
  DefaultServerPath,
  type ScrcpyMediaStreamPacket,
} from "@yume-chan/scrcpy";
import { ReadableStream, WritableStream } from "@yume-chan/stream-extra";
import type { WebSocket } from "ws";
import { adbShell } from "../android/exec.js";
import { config } from "../config.js";
import { resolveAppPackage } from "../versions/app-target.js";
import { PACKET_HEADER_BYTES, type ClientMessage, type ServerMessage } from "./protocol.js";

const SCRCPY_VERSION = "3.3.3";
const SERVER_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "vendor", `scrcpy-server-v${SCRCPY_VERSION}`);

const MAX_GOP_BYTES = 16 * 1024 * 1024;

/** Puntero "dedo" de scrcpy: el toque llega a la app como touchscreen, no como mouse. */
const FINGER_POINTER_BASE = 0n;

const adbClient = new AdbServerClient(new AdbServerNodeTcpConnector({ host: "127.0.0.1", port: 5037 }));

const TOUCH_ACTIONS = {
  down: AndroidMotionEventAction.Down,
  move: AndroidMotionEventAction.Move,
  up: AndroidMotionEventAction.Up,
  cancel: AndroidMotionEventAction.Cancel,
} as const;

const NAV_KEYS = {
  back: AndroidKeyCode.AndroidBack,
  home: AndroidKeyCode.AndroidHome,
  recents: AndroidKeyCode.AndroidAppSwitch,
} as const;

function encodePacket(packet: ScrcpyMediaStreamPacket): Buffer {
  const out = Buffer.allocUnsafe(PACKET_HEADER_BYTES + packet.data.byteLength);
  out[0] = packet.type === "configuration" ? 0 : 1;
  out[1] = packet.type === "data" && packet.keyframe ? 1 : 0;
  out.writeBigInt64BE(packet.type === "data" && packet.pts !== undefined ? packet.pts : -1n, 2);
  out.set(packet.data, PACKET_HEADER_BYTES);
  return out;
}

/** Consumidor de paquetes de video que no es un browser (por ejemplo, el grabador). */
export interface PacketSink {
  /** replay = true para la configuración y el GOP que se mandan al sumarse (cuadros de antes). */
  onPacket(packet: ScrcpyMediaStreamPacket, replay: boolean): void;
  /** La sesión scrcpy terminó (emulador apagado, error…). */
  onClosed(reason: string): void;
}

/**
 * Una conexión scrcpy contra un emulador, compartida por todos los browsers que lo miran.
 * Se crea con el primer viewer y se cierra poco después de que se va el último
 * (mientras haya un sink, por ejemplo una grabación, sigue abierta).
 */
export class ScrcpySession {
  readonly serial: string;
  #client?: AdbScrcpyClient<AdbScrcpyOptionsLatest<true>>;
  #viewers = new Set<WebSocket>();
  #sinks = new Set<PacketSink>();
  #configPacket?: ScrcpyMediaStreamPacket;
  /** Último keyframe y los cuadros que lo siguen (lo que un viewer nuevo necesita para decodificar). */
  #gop: ScrcpyMediaStreamPacket[] = [];
  #gopBytes = 0;
  #width = 0;
  #height = 0;
  #deviceName: string | null = null;
  #closeTimer?: NodeJS.Timeout;
  #closed = false;
  readonly ready: Promise<void>;
  onClosed?: () => void;

  constructor(serial: string) {
    this.serial = serial;
    this.ready = this.#start();
  }

  get viewerCount() {
    return this.#viewers.size;
  }

  get width() {
    return this.#width;
  }

  get height() {
    return this.#height;
  }

  async #start() {
    const adb = await adbClient.createAdb({ serial: this.serial });
    const server = await readFile(SERVER_FILE);
    await AdbScrcpyClient.pushServer(
      adb,
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(server));
          controller.close();
        },
      }),
    );

    const options = new AdbScrcpyOptionsLatest(
      {
        audio: false,
        control: true,
        videoCodec: "h264",
        videoBitRate: config.scrcpy.bitRate,
        // Keyframe cada 2 s (scrcpy usa 10 s): un viewer que entra tarde o pierde
        // cuadros se recupera rápido, y las grabaciones quedan fáciles de recorrer.
        videoCodecOptions: "i-frame-interval=2",
        maxFps: config.scrcpy.maxFps,
        maxSize: config.scrcpy.maxSize,
        stayAwake: true,
        clipboardAutosync: false,
        // El emulador siempre tiene la pantalla "física": no la apagamos al cerrar.
        powerOffOnClose: false,
      },
      { version: SCRCPY_VERSION },
    );

    this.#client = await AdbScrcpyClient.start(adb, DefaultServerPath, options);
    void this.#client.output
      .pipeTo(new WritableStream({ write: (line) => console.log(`[scrcpy ${this.serial}] ${line}`) }))
      .catch(() => {});

    const video = await this.#client.videoStream;
    // video.width/height recién se llenan con el primer paquete de configuración;
    // la metadata del stream ya trae la resolución inicial.
    this.#width = video.metadata.width ?? video.width;
    this.#height = video.metadata.height ?? video.height;
    this.#deviceName = video.metadata.deviceName ?? null;

    video.sizeChanged(({ width, height }) => {
      this.#width = width;
      this.#height = height;
      this.#broadcastJson(this.#meta());
    });

    void video.stream
      .pipeTo(
        new WritableStream<ScrcpyMediaStreamPacket>({
          write: (packet) => this.#onPacket(packet),
        }),
      )
      .catch((err) => console.error(`[scrcpy ${this.serial}] video stream error`, err))
      .finally(() => void this.close("El stream de video terminó"));

    void this.#client.exited.then(() => void this.close("scrcpy se cerró en el dispositivo"));
  }

  #meta(): ServerMessage {
    return { t: "meta", width: this.#width, height: this.#height, deviceName: this.#deviceName };
  }

  #onPacket(incoming: ScrcpyMediaStreamPacket) {
    // Copia propia de los bytes: el paquete se guarda (GOP) y lo usan varios consumidores.
    const packet = { ...incoming, data: incoming.data.slice() } as ScrcpyMediaStreamPacket;
    const encoded = encodePacket(packet);
    if (packet.type === "configuration") {
      this.#configPacket = packet;
      this.#gop = [];
    } else if (packet.keyframe) {
      this.#gop = [packet];
      this.#gopBytes = packet.data.byteLength;
    } else if (this.#gop.length > 0 && this.#gopBytes < MAX_GOP_BYTES) {
      this.#gop.push(packet);
      this.#gopBytes += packet.data.byteLength;
    }
    for (const sink of this.#sinks) {
      try {
        sink.onPacket(packet, false);
      } catch (err) {
        console.error(`[scrcpy ${this.serial}] sink error`, err);
      }
    }
    for (const ws of this.#viewers) {
      // Si un browser se atrasa (red lenta), descartamos frames en vez de acumular memoria.
      if (ws.bufferedAmount > 4 * 1024 * 1024 && !(packet.type === "data" && packet.keyframe)) continue;
      ws.send(encoded);
    }
  }

  async addViewer(ws: WebSocket) {
    clearTimeout(this.#closeTimer);
    this.#viewers.add(ws);
    await this.ready;
    ws.send(JSON.stringify(this.#meta()));
    // El decoder necesita la configuración y un keyframe para arrancar: le mandamos el último
    // keyframe y los cuadros que vinieron después, así ve la pantalla actual al instante.
    if (this.#configPacket) ws.send(encodePacket(this.#configPacket));
    // No usamos controller.resetVideo(): si llega mientras el encoder arranca, el stream se traba.
    // Con un keyframe cada 2 s alcanza.
    for (const packet of this.#gop) ws.send(encodePacket(packet));
  }

  removeViewer(ws: WebSocket) {
    this.#viewers.delete(ws);
    this.#scheduleCloseIfUnused();
  }

  /**
   * Suma un sink. Recibe enseguida la configuración y el GOP actual (así puede arrancar desde un
   * keyframe) y después cada paquete nuevo.
   */
  async addSink(sink: PacketSink) {
    clearTimeout(this.#closeTimer);
    this.#sinks.add(sink);
    await this.ready;
    if (this.#closed) {
      sink.onClosed("La sesión del emulador ya estaba cerrada");
      return;
    }
    if (this.#configPacket) sink.onPacket(this.#configPacket, true);
    for (const packet of this.#gop) sink.onPacket(packet, true);
  }

  removeSink(sink: PacketSink) {
    this.#sinks.delete(sink);
    this.#scheduleCloseIfUnused();
  }

  #scheduleCloseIfUnused() {
    if (this.#viewers.size === 0 && this.#sinks.size === 0 && !this.#closed) {
      clearTimeout(this.#closeTimer);
      this.#closeTimer = setTimeout(() => void this.close("Sin viewers"), 15_000);
    }
  }

  async handleMessage(msg: ClientMessage, packageName = resolveAppPackage()) {
    const controller = this.#client?.controller;
    if (!controller || !this.#width) return;

    switch (msg.t) {
      case "touch": {
        const action = TOUCH_ACTIONS[msg.a];
        if (action === undefined) return;
        await controller.injectTouch({
          action,
          pointerId: FINGER_POINTER_BASE + BigInt(Math.max(0, Math.min(9, msg.id | 0))),
          pointerX: clamp01(msg.fx) * this.#width,
          pointerY: clamp01(msg.fy) * this.#height,
          videoWidth: this.#width,
          videoHeight: this.#height,
          pressure: msg.a === "up" || msg.a === "cancel" ? 0 : 1,
          actionButton: 0,
          buttons: 0,
        });
        return;
      }
      case "scroll":
        await controller.injectScroll({
          pointerX: clamp01(msg.fx) * this.#width,
          pointerY: clamp01(msg.fy) * this.#height,
          videoWidth: this.#width,
          videoHeight: this.#height,
          scrollX: clamp(-msg.dx / 100, -1, 1),
          scrollY: clamp(-msg.dy / 100, -1, 1),
          buttons: 0,
        });
        return;
      case "key": {
        const keyCode = NAV_KEYS[msg.key];
        if (keyCode === undefined) return;
        await this.#pressKey(keyCode, 0);
        return;
      }
      case "keycode":
        await this.#pressKey(msg.code as AndroidKeyCode, msg.meta ?? 0);
        return;
      case "text":
        if (typeof msg.text === "string" && msg.text.length > 0 && msg.text.length <= 1000) {
          await controller.injectText(msg.text);
        }
        return;
      case "launch-app":
        if (!packageName) return;
        await controller.startApp(packageName, { forceStop: true });
        return;
      case "stop-app":
        if (packageName) await adbShell(this.serial, ["am", "force-stop", packageName]).catch(() => {});
        await this.#pressKey(AndroidKeyCode.AndroidHome, 0);
        return;
    }
  }

  async #pressKey(keyCode: AndroidKeyCode, metaState: number) {
    const controller = this.#client?.controller;
    if (!controller) return;
    for (const action of [AndroidKeyEventAction.Down, AndroidKeyEventAction.Up]) {
      await controller.injectKeyCode({ action, keyCode, repeat: 0, metaState: metaState as never });
    }
  }

  #broadcastJson(msg: ServerMessage) {
    const text = JSON.stringify(msg);
    for (const ws of this.#viewers) ws.send(text);
  }

  async close(reason: string) {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#closeTimer);
    this.#broadcastJson({ t: "closed", reason });
    for (const ws of this.#viewers) ws.close(1000, "closed");
    this.#viewers.clear();
    for (const sink of this.#sinks) sink.onClosed(reason);
    this.#sinks.clear();
    await this.#client?.close().catch(() => {});
    this.onClosed?.();
  }
}

const clamp = (v: number, min: number, max: number) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : 0);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Una sesión por serial. */
export class ScrcpySessionRegistry {
  #sessions = new Map<string, ScrcpySession>();

  get(serial: string): ScrcpySession {
    let session = this.#sessions.get(serial);
    if (!session) {
      session = new ScrcpySession(serial);
      session.onClosed = () => {
        if (this.#sessions.get(serial) === session) this.#sessions.delete(serial);
      };
      session.ready.catch(() => void session!.close("No se pudo iniciar scrcpy"));
      this.#sessions.set(serial, session);
    }
    return session;
  }

  async closeAll() {
    await Promise.all([...this.#sessions.values()].map((s) => s.close("Servidor apagándose")));
  }
}
