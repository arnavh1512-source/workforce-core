// The console's way into the owner's town (ADR-0084). Before anything heavy is loaded: a person who has only just
// signed in on a phone, or asks for less movement, gets the simple page, and so does a browser that cannot draw.
const start = new URLSearchParams(location.search).has('start');
const simple = (why) => location.replace(`/simple?why=${why}`);
if (start && (matchMedia('(pointer: coarse)').matches || innerWidth <= 720)) simple('phone');
else if (start && matchMedia('(prefers-reduced-motion: reduce)').matches) simple('motion');
else if (!document.createElement('canvas').getContext('webgl2')) simple('webgl');
else { if (start) history.replaceState(null, '', '/town'); import('./main.js'); }
