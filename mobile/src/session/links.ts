// Deep links used by Android shortcuts, iOS Shortcuts/Back Tap/Action Button, Siri and invite links.
//   sluh://listen          start voice input ("Куда идти?")
//   sluh://route?to=TEXT   same dialogue as saying "Отведи меня в TEXT" (Siri asks TEXT); without to= — listen
//   sluh://where           say where I am
//   sluh://nearby          say what is around
//   sluh://repeat          repeat the last instruction
//   sluh://sos             open the protected SOS screen (never sends by itself)
//   sluh://invite/CODE     helper invite; also https://<cabinet>/caregiver?invite=CODE
//   https://<pwa>/?action=where   the same for the web app (PWA)
//   exp://host/--/listen   the same in development builds
export type SluhAction = 'listen' | 'where' | 'nearby' | 'sos' | 'repeat';
export type SluhLink = { action: SluhAction } | { action: 'route'; to: string | null } | { action: 'invite'; code: string } | null;

const SIMPLE: readonly string[] = ['listen', 'where', 'nearby', 'sos', 'repeat'];

/** Destination text from ?to= — decoded, single line, at most 120 characters. */
function routeTarget(url: string): string | null {
  const m = /[?&]to=([^&#]*)/i.exec(url);
  if (!m) return null;
  let text: string;
  try {
    text = decodeURIComponent(m[1].replace(/\+/g, ' '));
  } catch {
    return null;
  }
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return text || null;
}

function fromAction(action: string, url: string): SluhLink {
  if (action === 'route') return { action: 'route', to: routeTarget(url) };
  return SIMPLE.includes(action) ? { action: action as SluhAction } : null;
}

export function parseSluhUrl(url: string): SluhLink {
  const query = /[?&]invite=([A-Za-z0-9-]{6,24})/.exec(url);
  if (query) return { action: 'invite', code: query[1].toUpperCase() };
  const pwa = /[?&]action=([a-z]+)(?![a-z])/i.exec(url); // PWA manifest shortcuts, Shortcuts "Open URL"
  if (pwa) return fromAction(pwa[1].toLowerCase(), url);
  const m = /\/--\/([a-z]+)\/?([A-Za-z0-9-]*)/i.exec(url) ?? /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)\/?([^?#]*)/i.exec(url);
  if (!m) return null;
  const action = m[1].toLowerCase();
  if (action === 'invite') return m[2] && m[2].length >= 6 ? { action: 'invite', code: m[2].toUpperCase() } : null;
  return fromAction(action, url);
}
