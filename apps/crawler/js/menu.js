// The right-click menu as plain data, so the web page and the desktop app show the same one.
import { CHARACTERS } from './safety.js';

export const SIZE_CHOICES = [[42, 'Smallest'], [55, 'Normal'], [80, 'Bigger'], [110, 'Big'], [160, 'Biggest']];

export function menuItems(settings, { web = false, now = Date.now() } = {}) {
  const quiet = settings.quietUntil > now;
  return [
    { label: 'Ask something', action: 'ask' },
    { label: 'What needs me?', action: 'needs' },
    { label: quiet ? 'End quiet time' : 'Quiet for an hour', action: 'quiet' },
    { label: 'Smaller or bigger', items: SIZE_CHOICES.map(([v, label]) => ({ label, action: 'size', arg: v, checked: settings.size === v })) },
    { label: 'Change character', items: CHARACTERS.map(([id, label]) => ({ label, action: 'character', arg: id, checked: settings.character === id })) },
    { label: 'Settings', action: 'settings' },
    { label: 'Hide', action: 'hide' },
    { label: web ? 'Turn off' : 'Quit', action: 'quit' },
  ];
}
