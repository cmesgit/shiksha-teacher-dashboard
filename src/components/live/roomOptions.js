/**
 * Shared LiveKit RoomOptions for every room in this app.
 *
 * Why this file exists
 * --------------------
 * Every `<LiveKitRoom>` mount here was passing serverUrl/token/connect and
 * nothing else, so all of them ran on livekit-client's bare defaults — and
 * two of those defaults are the main reason video looks bad:
 *
 *   adaptiveStream: false   (livekit-client roomOptionDefaults)
 *   dynacast:       false
 *
 * `adaptiveStream: false` means a subscriber downloads and decodes the
 * FULL-resolution layer of every track it is subscribed to, regardless of
 * how large that video is actually drawn on screen. In a participant grid
 * where each tile is ~160px wide, every client was pulling 720p for every
 * tile — tens of megabits and a pile of decode work spent on pixels that
 * were then scaled away. The visible result is the thing people report as
 * "bad quality": stutter, dropped frames and blockiness, caused by having
 * asked for far MORE than the screen can show, not less. With it on, the
 * SDK watches each video element's real size and visibility and subscribes
 * to the simulcast layer that matches.
 *
 * `dynacast: false` means the publisher keeps encoding and uploading every
 * simulcast layer even when nobody is subscribed to the big one. On a
 * teacher's ordinary home uplink that wasted bandwidth is taken directly
 * out of the layer everyone is actually watching. With it on, unused layers
 * are paused at the source.
 *
 * Both are opt-in in livekit-client and are the two settings its own docs
 * lead with for exactly this problem. Simulcast itself is already on by
 * default (publishDefaults.simulcast), which is what makes adaptiveStream
 * able to pick a layer at all — without these two the layers were being
 * produced and then ignored.
 *
 * Students publish microphone only (enforced server-side in the token's
 * grants, see livestream/services/token.py), so the capture settings below
 * matter for teacher/presenter rooms; they are shared anyway so the two
 * apps cannot drift.
 */
import { VideoPresets } from "livekit-client";

export const roomOptions = {
  // See the module comment — these two are the whole point.
  adaptiveStream: true,
  dynacast: true,

  videoCaptureDefaults: {
    // 720p matches livekit-client's own default; stated explicitly so a
    // future SDK bump can't silently move it, and so the intended ceiling
    // is visible next to the encoding below.
    resolution: VideoPresets.h720.resolution,
  },

  publishDefaults: {
    // Simulcast is the mechanism adaptiveStream selects from. On by
    // default; named here so it is obvious it must stay on.
    simulcast: true,
    videoEncoding: VideoPresets.h720.encoding,
    // Teaching content is slides, a document camera or a whiteboard —
    // detail matters far more than motion, so spend the budget on
    // resolution and accept 15fps rather than letting the encoder trade
    // sharpness for frame rate on a constrained uplink.
    screenShareEncoding: {
      maxBitrate: 3_000_000,
      maxFramerate: 15,
    },
  },
};

export default roomOptions;
