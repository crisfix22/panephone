/**
 * Protocolo del WebSocket de streaming (copia de server/src/stream/protocol.ts: mantenerlas iguales).
 *
 * Servidor → browser
 *   - Texto (JSON): ServerMessage.
 *   - Binario: un paquete de video H.264.
 *       byte 0     tipo: 0 = configuración (SPS/PPS), 1 = datos
 *       byte 1     flags: bit 0 = keyframe
 *       bytes 2-9  pts (int64 big-endian, -1 si no viene)
 *       resto      payload
 *
 * Browser → servidor
 *   - Texto (JSON): ClientMessage. Las coordenadas van normalizadas (0..1) sobre la pantalla,
 *     así el browser no necesita saber la resolución real del video.
 */

export type ServerMessage =
  | { t: "meta"; width: number; height: number; deviceName: string | null }
  | { t: "status"; message: string }
  | { t: "error"; message: string }
  /** leaseEnded: la sesión del usuario terminó (inactividad, tiempo máximo, admin…), no hay que reconectar. */
  | { t: "closed"; reason: string; leaseEnded?: boolean };

export type ClientMessage =
  | { t: "touch"; a: "down" | "move" | "up" | "cancel"; id: number; fx: number; fy: number }
  | { t: "scroll"; fx: number; fy: number; dx: number; dy: number }
  | { t: "key"; key: "back" | "home" | "recents" }
  | { t: "keycode"; code: number; meta?: number }
  | { t: "text"; text: string }
  | { t: "launch-app" }
  /** Cierra la app (force-stop) y vuelve al inicio, sin borrar datos. */
  | { t: "stop-app" };

export const PACKET_HEADER_BYTES = 10;
