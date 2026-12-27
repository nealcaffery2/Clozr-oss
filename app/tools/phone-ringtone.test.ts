import assert from 'node:assert/strict';
import { installAudioUnlock, setAudioPrefs, startRing, stopRing } from '../lib/phone-audio';

async function run() {
  let tones = 0;
  let active = false;
  class FakeAudio {
    src = '';
    play() { return Promise.reject(new DOMException('Blocked autoplay', 'NotAllowedError')); }
    pause() {}
  }
  const connectable = { connect: () => connectable, disconnect() {} };
  class FakeContext {
    state = 'running';
    currentTime = 0;
    destination = connectable;
    createOscillator() {
      return { ...connectable, frequency: { setValueAtTime() {} }, start() { tones += 1; }, stop() {} };
    }
    createGain() {
      return {
        ...connectable,
        gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
      };
    }
  }
  const browser = Object.assign(new EventTarget(), { AudioContext: FakeContext });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  Object.defineProperty(globalThis, 'Audio', { configurable: true, value: FakeAudio });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userActivation: { get hasBeenActive() { return active; } } },
  });

  setAudioPrefs({ customRingtoneUrl: 'https://example.com/ringtone.mp3' });
  const dispose = installAudioUnlock();
  try {
    startRing();
    await Promise.resolve();
    assert.equal(tones, 0, 'browser has not unlocked audio yet');
    active = true;
    browser.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    assert.ok(tones > 0, 'blocked custom audio falls back to the built-in ringtone during an active call');
  } finally {
    stopRing();
    dispose();
  }
}

void run().then(() => console.log('phone ringtone fallback ok')).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
