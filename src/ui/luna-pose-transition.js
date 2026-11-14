import { StateSpriteTransition } from '../vendor/luna-rig/src/state-sprite-transition.js';

export const LUNA_POSE_MOTION = Object.freeze({ duration: 380, easing: 'cubic-bezier(.4, 0, .2, 1)' });

export class LunaPoseTransition extends StateSpriteTransition {
  constructor(canvas, { onStart, onFrame, ...graphics }) {
    super(canvas, { ...graphics, surface: {
      capturePrevious() {}, captureCurrent() {}, captureReference() {}, destroy() {},
      draw: progress => onFrame(progress),
    } });
    this.onStart = onStart;
  }

  begin(request) {
    this.onStart();
    super.begin(request);
    this.animation?.effect.updateTiming(LUNA_POSE_MOTION);
  }
}
