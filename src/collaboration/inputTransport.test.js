/**
 * Golden protocol tests for the controller's input engine (RC-015).
 *
 * Run with `node --test src/collaboration/` — no test framework is added to
 * this app for three files.
 *
 * These assert the WIRE, not the implementation: the envelope shape, the
 * per-lane sequence numbers, the challenge echo, the addressing, and the
 * refusals. The fixtures are the envelope the real companion accepted in
 * `shiksha-remote-companion/e2e/run_linux.py`, not invented samples.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  InputTransport, wheelSteps, TOPIC_INPUT, TOPIC_MOTION, companionIdentity,
} from './inputTransport.js';
import { contentBox, toNormalised, quantise } from './coordinates.js';

const GRANT = 'g-1';
const EPOCH = 'e-1';
const HB = 'hb-1';

function harness() {
  const sent = [];
  const t = new InputTransport({
    grantId: GRANT, epoch: EPOCH, captureGeneration: 3, hostBindingId: HB,
    publish: (p) => sent.push({ ...p, json: JSON.parse(new TextDecoder().decode(p.bytes)) }),
  });
  t.onStatus({ kind: 'challenge', body: { nonce: 'n-1' } });
  return { t, sent };
}

describe('the envelope', () => {
  it('carries exactly the fields the companion parses', () => {
    const { t, sent } = harness();
    t.key('KeyA', true);
    assert.deepEqual(Object.keys(sent[0].json).sort(), [
      'body', 'capture_generation', 'challenge', 'epoch', 'grant_id', 'kind', 'seq', 'v',
    ]);
    assert.equal(sent[0].json.v, 1);
    assert.equal(sent[0].json.grant_id, GRANT);
    assert.equal(sent[0].json.epoch, EPOCH);
    assert.equal(sent[0].json.capture_generation, 3);
  });

  it('echoes the latest challenge, which is the freshness gate', () => {
    const { t, sent } = harness();
    t.onStatus({ kind: 'challenge', body: { nonce: 'n-2' } });
    t.key('KeyA', true);
    assert.equal(sent.at(-1).json.challenge, 'n-2');
  });

  it('is addressed to the companion, never broadcast', () => {
    const { t, sent } = harness();
    t.key('KeyA', true);
    // Every other participant in a class is in this room.
    assert.deepEqual(sent[0].to, [companionIdentity(HB)]);
    assert.equal(companionIdentity(HB), 'rcdev_hb-1');
  });
});

describe('the two lanes', () => {
  it('number each lane independently, and from 1', () => {
    const { t, sent } = harness();
    t.key('KeyA', true);           // reliable 1
    t.moveTo({ u: 0.1, v: 0.1 });
    t.tick(0);                     // motion 1 (+ heartbeat reliable 2)
    t.key('KeyA', false);          // reliable 3

    const reliable = sent.filter((s) => s.topic === TOPIC_INPUT).map((s) => s.json.seq);
    const motion = sent.filter((s) => s.topic === TOPIC_MOTION).map((s) => s.json.seq);
    assert.deepEqual(reliable, [1, 2, 3]);
    assert.deepEqual(motion, [1]);
  });

  it('puts discrete actions on the reliable lane and movement on the lossy one', () => {
    const { t, sent } = harness();
    t.moveTo({ u: 0.2, v: 0.2 });
    t.tick(0);
    const byKind = Object.fromEntries(sent.map((s) => [s.json.kind, s]));
    assert.equal(byKind.move.topic, TOPIC_MOTION);
    assert.equal(byKind.move.reliable, false);
    assert.equal(byKind.heartbeat.topic, TOPIC_INPUT);
    assert.equal(byKind.heartbeat.reliable, true);
  });
});

describe('movement is coalesced', () => {
  it('sends only the newest position per tick', () => {
    const { t, sent } = harness();
    for (let i = 1; i <= 50; i += 1) t.moveTo({ u: i / 100, v: 0.5 });
    t.tick(0);
    const moves = sent.filter((s) => s.json.kind === 'move');
    assert.equal(moves.length, 1, 'one move per tick, not one per sample');
    assert.equal(moves[0].json.body.u, 0.5);
  });

  it('drops a move that would not change anything at wire precision', () => {
    const { t, sent } = harness();
    t.moveTo({ u: 0.25, v: 0.25 });
    t.tick(0);
    t.moveTo({ u: 0.250001, v: 0.25 });
    t.tick(1000);
    assert.equal(sent.filter((s) => s.json.kind === 'move').length, 1);
  });
});

describe('the heartbeat', () => {
  it('carries the pressed set, so a key released off-screen is released remotely', () => {
    const { t, sent } = harness();
    t.key('ControlLeft', true);
    t.button(0, true, { u: 0.5, v: 0.5 });
    t.tick(0);
    const hb = sent.find((s) => s.json.kind === 'heartbeat');
    assert.deepEqual(hb.json.body.keys, ['ControlLeft']);
    assert.deepEqual(hb.json.body.buttons, ['left']);
  });

  it('is rate limited rather than sent every tick', () => {
    const { t, sent } = harness();
    t.tick(0);
    t.tick(10);
    t.tick(20);
    assert.equal(sent.filter((s) => s.json.kind === 'heartbeat').length, 1);
    t.tick(260);
    assert.equal(sent.filter((s) => s.json.kind === 'heartbeat').length, 2);
  });
});

describe('releasing on focus loss', () => {
  it('releases every held key and button', () => {
    const { t, sent } = harness();
    t.key('ControlLeft', true);
    t.key('KeyC', true);
    t.button(0, true, { u: 0.25, v: 0.75 });
    sent.length = 0;

    t.releaseAll();
    const ups = sent.map((s) => [s.json.kind, s.json.body.code ?? s.json.body.button, s.json.body.down]);
    assert.deepEqual(ups, [
      ['key', 'ControlLeft', false],
      ['key', 'KeyC', false],
      ['button', 'left', false],
    ]);
    // The release happens where the pointer last was, never somewhere arbitrary.
    const up = sent.find((s) => s.json.kind === 'button').json.body;
    assert.equal(up.u, 0.25);
    assert.equal(up.v, 0.75);
    // And the next heartbeat must agree that nothing is held.
    t.tick(1000);
    const hb = sent.find((s) => s.json.kind === 'heartbeat');
    assert.deepEqual(hb.json.body.keys, []);
    assert.deepEqual(hb.json.body.buttons, []);
  });

  it('drops a queued move rather than sending it after the release', () => {
    const { t, sent } = harness();
    t.moveTo({ u: 0.9, v: 0.9 });
    t.releaseAll();
    sent.length = 0;
    t.tick(0);
    assert.equal(sent.filter((s) => s.json.kind === 'move').length, 0,
      'stale input must never be flushed');
  });
});

describe('once the grant has stopped', () => {
  it('sends nothing further, whatever it is asked to do', () => {
    const { t, sent } = harness();
    t.onStatus({ kind: 'stopped', body: { reason: 'local_stop' } });
    sent.length = 0;

    t.key('KeyA', true);
    t.button(0, true, null);
    t.scroll(0, 10, null);
    t.text('hello');
    t.moveTo({ u: 0.5, v: 0.5 });
    t.tick(10_000);

    assert.equal(sent.length, 0);
    assert.equal(t.active, false);
    assert.equal(t.stopped, 'local_stop');
  });
});

describe('guards', () => {
  it('refuses a non-finite scroll rather than serialising NaN', () => {
    const { t, sent } = harness();
    assert.equal(t.scroll(NaN, 1, null), null);
    assert.equal(t.scroll(0, Infinity, null), null);
    assert.equal(sent.length, 0);
  });

  it('ignores a malformed status packet instead of throwing', () => {
    const { t } = harness();
    t.onStatus(null);
    t.onStatus('nope');
    t.onStatus({ kind: 'challenge' });
    t.onStatus({ kind: 'challenge', body: { nonce: 42 } });
    assert.equal(t.challenge, 'n-1', 'the last good challenge still stands');
  });
});

describe('coordinates', () => {
  it('letterboxes a wide desktop inside a square element', () => {
    const box = contentBox(1000, 1000, 1920, 1080);
    assert.equal(box.width, 1000);
    assert.equal(Math.round(box.height), 563);
    assert.equal(box.x, 0);
    assert.ok(box.y > 0, 'bars top and bottom');
  });

  it('maps the picture centre to the desktop centre', () => {
    const box = contentBox(1000, 1000, 1920, 1080);
    const p = toNormalised(500, box.y + box.height / 2, box);
    assert.equal(quantise(p.u), 0.5);
    assert.equal(quantise(p.v), 0.5);
  });

  it('🔴 rejects a click in the dead letterbox area rather than clamping it', () => {
    const box = contentBox(1000, 1000, 1920, 1080);
    // Clamping would silently move this to the top edge of the desktop —
    // a plausible-looking wrong answer with no error anywhere.
    assert.equal(toNormalised(500, 5, box), null);
  });

  it('refuses a degenerate layout instead of producing NaN', () => {
    assert.equal(contentBox(0, 0, 1920, 1080), null);
    assert.equal(toNormalised(10, 10, null), null);
    assert.equal(toNormalised(NaN, 10, contentBox(100, 100, 100, 100)), null);
  });
});

describe('button and wheel wire shape (companion decodes strictly)', () => {
  it('names the button and carries u, v and motion_seq', () => {
    const { t, sent } = harness();
    t.moveTo({ u: 0.4, v: 0.6 });
    t.button(2, true, { u: 0.4, v: 0.6 });
    const b = sent.find((s) => s.json.kind === 'button').json.body;
    assert.deepEqual(Object.keys(b).sort(), ['button', 'down', 'motion_seq', 'u', 'v']);
    assert.equal(b.button, 'right');
    assert.equal(b.down, true);
    assert.equal(typeof b.motion_seq, 'number');
  });

  it('references the move it just flushed, so a late lossy move cannot drag the cursor back', () => {
    const { t, sent } = harness();
    t.button(0, true, { u: 0.1, v: 0.2 });
    const move = sent.find((s) => s.json.kind === 'move');
    const btn = sent.find((s) => s.json.kind === 'button');
    assert.ok(move, 'the position is sent as a move first');
    assert.equal(btn.json.body.motion_seq, move.json.seq);
  });

  it('sends wheel, not scroll, with the same required fields', () => {
    const { t, sent } = harness();
    t.scroll(0, 3, { u: 0.5, v: 0.5 });
    assert.equal(sent.some((s) => s.json.kind === 'scroll'), false);
    const w = sent.find((s) => s.json.kind === 'wheel').json.body;
    assert.deepEqual(Object.keys(w).sort(), ['dx', 'dy', 'motion_seq', 'u', 'v']);
  });

  it('sends nothing when no pointer position is known', () => {
    const { t, sent } = harness();
    assert.equal(t.button(0, true, null), null);
    assert.equal(t.scroll(0, 3, null), null);
    assert.equal(sent.length, 0);
  });

  it('never sends back/forward buttons', () => {
    const { t, sent } = harness();
    assert.equal(t.button(3, true, { u: 0.5, v: 0.5 }), null);
    assert.equal(t.button(4, true, { u: 0.5, v: 0.5 }), null);
    assert.equal(sent.some((s) => s.json.kind === 'button'), false);
  });
});

describe('wheel units', () => {
  it('turns DOM deltas into notches, whatever the deltaMode', () => {
    assert.equal(wheelSteps(100, 0), 1);
    assert.equal(wheelSteps(-300, 0), -3);
    assert.equal(wheelSteps(3, 1), 1);
    assert.equal(wheelSteps(1, 2), 10);
    assert.equal(wheelSteps(Infinity, 0), 0);
  });

  it('never exceeds what the companion decodes (+/-10)', () => {
    assert.equal(wheelSteps(100000, 0), 10);
    assert.equal(wheelSteps(-100000, 0), -10);
    const { t, sent } = harness();
    t.scroll(0, 5000, { u: 0.5, v: 0.5 });
    assert.equal(sent.find((s) => s.json.kind === 'wheel').json.body.dy, 10);
  });
});
