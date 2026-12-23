// Two questions for Windows, nothing else: is this a bad time, and is battery saver on. It reads no window,
// no screen and no keyboard. On other systems both answers are "no".
import { fromNotificationState, fromPowerStatus } from './logic.js';

export async function createWindowsProbe(platform = process.platform) {
  const none = { fullscreen: false, game: false, presentation: false, batterySaver: false };
  if (platform !== 'win32') return () => none;
  try {
    const { default: koffi } = await import('koffi');
    const ask = koffi.load('shell32.dll').func('long __stdcall SHQueryUserNotificationState(_Out_ int *state)');
    koffi.struct('POWER', { ac: 'uint8', battery: 'uint8', percent: 'uint8', saver: 'uint8', life: 'uint32', full: 'uint32' });
    const power = koffi.load('kernel32.dll').func('int __stdcall GetSystemPowerStatus(_Out_ POWER *status)');
    return () => {
      const state = [0], p = {};
      const busy = ask(state) === 0 ? fromNotificationState(state[0]) : none;
      return { ...none, ...busy, batterySaver: power(p) !== 0 && fromPowerStatus(p.saver) };
    };
  } catch (err) {
    console.error(`full screen and battery saver cannot be detected: ${err.message}`);
    return () => none;
  }
}
