/**
 * The controller's wire protocol for Shiksha Remote (RC-015).
 *
 * Pure logic: it builds packets and decides what to send, and never touches
 * LiveKit, the DOM or a timer. The caller supplies a `publish` function and
 * calls `tick()`. That split is deliberate — this is the part with golden
 * tests, and a module that owned a Room could not have them.
 *
 * The envelope is fixed by `realtime-event-contracts.md` and was verified
 * against the real companion end to end:
 *
 *   {v, grant_id, epoch, seq, challenge, capture_generation, kind, body}
 *
 * Two lanes, each with its OWN sequence counter:
 *   - `shiksha.rc.input.v1`  reliable, ordered — discrete actions, heartbeats
 *   - `shiksha.rc.motion.v1` lossy — pointer movement, coalesced
 *
 * Note: Packets are addressed to the companion's identity, never broadcast. Every
 * other participant in a class is in this room; a broadcast input packet would
 * put one student's keystrokes in front of all of them.
 */

export const TOPIC_INPUT = 'shiksha.rc.input.v1';
export const TOPIC_MOTION = 'shiksha.rc.motion.v1';
export const TOPIC_STATUS = 'shiksha.rc.status.v1';

export const PROTOCOL_VERSION = 1;

/**
 * Heartbeat cadence. The companion's gate closes if it stops hearing from us,
 * so this is a liveness signal, not a nicety — and it carries the pressed set,
 * which is how a key released while the tab was hidden gets released remotely
 * instead of being held down forever.
 */
export const HEARTBEAT_MS = 250;

/** The identity the server mints for a companion on a host binding. */
export function companionIdentity(hostBindingId) {
  return `rcdev_${hostBindingId}`;
}

/** DOM `MouseEvent.button` index -> the wire name the companion decodes. */
const BUTTON_NAMES = ['left', 'middle', 'right'];

/** The companion refuses a wheel delta outside this many steps (wire.rs). */
export const MAX_WHEEL_STEPS = 10;

/**
 * Convert a DOM wheel delta to the wire's unit: wheel notches ("normalized
 * logical wheel steps"), which the Windows adapter scales by WHEEL_DELTA.
 *
 * The DOM reports pixels (a notch is ~100 in Chromium), lines (3 per notch) or
 * pages depending on `deltaMode`. Sending the raw number made the companion
 * refuse every scroll as out of range (a single notch is 100, the limit is 10).
 * Positive stays "down"; the adapter owns the sign flip to Windows.
 */
export function wheelSteps(delta, deltaMode = 0) {
  if (!Number.isFinite(delta)) return 0;
  const steps = deltaMode === 1 ? delta / 3
    : deltaMode === 2 ? delta * MAX_WHEEL_STEPS
      : delta / 100;
  return Math.max(-MAX_WHEEL_STEPS, Math.min(MAX_WHEEL_STEPS, steps));
}

export class InputTransport {
  /**
   * @param {object} o
   * @param {string} o.grantId
   * @param {string} o.epoch              from the grant; a stale one is refused
   * @param {number} o.captureGeneration  the generation the grant was activated against
   * @param {string} o.hostBindingId      addresses the packets
   * @param {(p: {bytes: Uint8Array, topic: string, reliable: boolean, to: string[]}) => void} o.publish
   */
  constructor({ grantId, epoch, captureGeneration, hostBindingId, publish }) {
    this.grantId = grantId;
    this.epoch = epoch;
    this.captureGeneration = captureGeneration;
    this.to = [companionIdentity(hostBindingId)];
    this.publish = publish;

    this.seq = { reliable: 0, motion: 0 };
    this.challenge = '';
    this.pressed = new Set();
    this.buttons = new Set();
    this.lastAck = 0;
    this.stopped = null;

    this.pendingMove = null;
    this.lastSentMove = null;
    this.lastPoint = null;
    this.lastHeartbeatAt = -Infinity;
  }

  /**
   * Take a `challenge` from the companion's status packets.
   *
   * The companion refuses any packet that does not echo a live challenge, so
   * this is the freshness gate: it is what stops a packet captured off the
   * wire being replayed later.
   */
  onStatus(packet) {
    if (!packet || typeof packet !== 'object') return;
    if (packet.kind === 'challenge' && packet.body && typeof packet.body.nonce === 'string') {
      this.challenge = packet.body.nonce;
    } else if (packet.kind === 'stopped') {
      this.stopped = (packet.body && packet.body.reason) || 'stopped';
      this.reset();
    } else if (packet.kind === 'ack' && packet.body && Number.isFinite(packet.body.seq)) {
      this.lastAck = packet.body.seq;
    }
  }

  get active() {
    return this.stopped === null;
  }

  _envelope(kind, body, seq) {
    return {
      v: PROTOCOL_VERSION,
      grant_id: this.grantId,
      epoch: this.epoch,
      seq,
      challenge: this.challenge,
      capture_generation: this.captureGeneration,
      kind,
      body,
    };
  }

  _send(kind, body, reliable) {
    if (!this.active) return null;
    const lane = reliable ? 'reliable' : 'motion';
    // Note: Take the number and publish together. A reliable packet that leaves
    // out of order reads to the companion as a sequence gap and is refused.
    this.seq[lane] += 1;
    const envelope = this._envelope(kind, body, this.seq[lane]);
    this.publish({
      bytes: new TextEncoder().encode(JSON.stringify(envelope)),
      topic: reliable ? TOPIC_INPUT : TOPIC_MOTION,
      reliable,
      to: this.to,
    });
    return envelope;
  }

  /**
   * Queue a pointer move. Coalesced: only the newest position matters, and it
   * is flushed on the next tick.
   *
   * Sending every `pointermove` would be a packet per mouse sample — hundreds
   * a second — and the companion would be acting on positions the controller
   * had already moved past. Stale input is worse than less input.
   */
  moveTo(point) {
    if (!this.active || !point) return;
    this.pendingMove = point;
  }

  /**
   * Flush a pending coalesced move, then say where the pointer is for a
   * location-dependent action. The wire contract requires `u`, `v` and
   * `motion_seq` on button and wheel: the position applies atomically before
   * the event, and `motion_seq` is the highest move sequence the action
   * references, so a later-arriving lossy move cannot drag the cursor back.
   * Returns null when no position is known — nothing is sent rather than a
   * packet that would move the cursor somewhere arbitrary.
   */
  _pointer(point) {
    if (point) this.pendingMove = point;
    this._flushMove();
    const at = point || this.lastPoint;
    if (!at) return null;
    this.lastPoint = at;
    return { u: at.u, v: at.v, motion_seq: this.seq.motion };
  }

  /**
   * A discrete action. Reliable: losing a button-up leaves a button held.
   *
   * `button` is the DOM `MouseEvent.button` (0, 1, 2); the wire carries
   * "left" | "middle" | "right". Back/forward (3, 4) are never sent.
   */
  button(button, down, point) {
    if (!this.active) return null;
    const name = BUTTON_NAMES[button];
    if (!name) return null;
    const at = this._pointer(point);
    if (!at) return null;
    if (down) this.buttons.add(name);
    else this.buttons.delete(name);
    return this._send('button', { button: name, down, ...at }, true);
  }

  scroll(dx, dy, point) {
    if (!this.active) return null;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    // Always decodable: the companion rejects anything beyond +/-10 steps.
    dx = Math.max(-MAX_WHEEL_STEPS, Math.min(MAX_WHEEL_STEPS, dx));
    dy = Math.max(-MAX_WHEEL_STEPS, Math.min(MAX_WHEEL_STEPS, dy));
    const at = this._pointer(point);
    if (!at) return null;
    return this._send('wheel', { dx, dy, ...at }, true);
  }

  key(code, down) {
    if (!this.active || !code) return null;
    if (down) this.pressed.add(code);
    else this.pressed.delete(code);
    return this._send('key', { code, down }, true);
  }

  /** Composition / IME text, sent whole rather than as synthetic keystrokes. */
  text(value) {
    if (!this.active || !value) return null;
    return this._send('text', { text: value }, true);
  }

  /**
   * Release everything we believe is held, locally and remotely.
   *
   * Called on blur, visibilitychange and pointercancel. Note: This is a safety
   * action, not tidiness: if the controller alt-tabs mid-drag, the remote
   * machine is left with a button or a modifier held down and no further
   * events coming. The heartbeat's pressed set would eventually correct it,
   * but "eventually" is the wrong word for a stuck Ctrl.
   */
  releaseAll() {
    if (!this.active) return [];
    const sent = [];
    for (const code of [...this.pressed]) sent.push(this.key(code, false));
    // `this.buttons` holds wire names; release at the last known position.
    for (const name of [...this.buttons]) {
      sent.push(this.button(BUTTON_NAMES.indexOf(name), false, null));
    }
    this.pendingMove = null;
    return sent.filter(Boolean);
  }

  /** Local state only — used when the grant has already ended. */
  reset() {
    this.pressed.clear();
    this.buttons.clear();
    this.pendingMove = null;
    this.lastSentMove = null;
    this.lastPoint = null;
  }

  _flushMove() {
    if (!this.pendingMove) return;
    const next = this.pendingMove;
    this.pendingMove = null;
    // Skip a move that would not change anything at wire precision.
    if (!this.lastSentMove || !samePointish(this.lastSentMove, next)) {
      this.lastSentMove = next;
      this._send('move', { u: next.u, v: next.v }, false);
    }
  }

  /**
   * Flush a coalesced move and send a heartbeat if one is due.
   *
   * @param {number} now monotonic milliseconds (`performance.now()`)
   */
  tick(now) {
    if (!this.active) return;

    this._flushMove();

    if (now - this.lastHeartbeatAt >= HEARTBEAT_MS) {
      this.lastHeartbeatAt = now;
      this._send('heartbeat', {
        keys: [...this.pressed],
        buttons: [...this.buttons],
        last_ack: this.lastAck,
      }, true);
    }
  }
}

function samePointish(a, b) {
  return Math.round(a.u * 10000) === Math.round(b.u * 10000)
    && Math.round(a.v * 10000) === Math.round(b.v * 10000);
}
