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
 * 🔴 Packets are addressed to the companion's identity, never broadcast. Every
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
    // 🔴 Take the number and publish together. A reliable packet that leaves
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

  /** A discrete action. Reliable: losing a button-up leaves a button held. */
  button(button, down, point) {
    if (!this.active) return null;
    if (down) this.buttons.add(button);
    else this.buttons.delete(button);
    return this._send('button', { button, down, ...(point || {}) }, true);
  }

  scroll(dx, dy, point) {
    if (!this.active) return null;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    return this._send('scroll', { dx, dy, ...(point || {}) }, true);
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
   * Called on blur, visibilitychange and pointercancel. 🔴 This is a safety
   * action, not tidiness: if the controller alt-tabs mid-drag, the remote
   * machine is left with a button or a modifier held down and no further
   * events coming. The heartbeat's pressed set would eventually correct it,
   * but "eventually" is the wrong word for a stuck Ctrl.
   */
  releaseAll() {
    if (!this.active) return [];
    const sent = [];
    for (const code of [...this.pressed]) sent.push(this.key(code, false));
    for (const b of [...this.buttons]) sent.push(this.button(b, false, null));
    this.pendingMove = null;
    return sent.filter(Boolean);
  }

  /** Local state only — used when the grant has already ended. */
  reset() {
    this.pressed.clear();
    this.buttons.clear();
    this.pendingMove = null;
    this.lastSentMove = null;
  }

  /**
   * Flush a coalesced move and send a heartbeat if one is due.
   *
   * @param {number} now monotonic milliseconds (`performance.now()`)
   */
  tick(now) {
    if (!this.active) return;

    if (this.pendingMove) {
      const next = this.pendingMove;
      this.pendingMove = null;
      // Skip a move that would not change anything at wire precision.
      if (!this.lastSentMove || !samePointish(this.lastSentMove, next)) {
        this.lastSentMove = next;
        this._send('move', { u: next.u, v: next.v }, false);
      }
    }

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
