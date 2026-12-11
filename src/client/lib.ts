import { io } from 'socket.io-client';
import { DEFAULT_MONEY, parseMoney, type MoneySettings } from '../shared/economics';
import { parseRoomCode, type ClientAction } from '../shared/protocol';

// Riconnessione automatica senza limite di tentativi, con attese brevi.
export const socket = io({
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 3000,
});

/**
 * Porta le animazioni al punto in cui dovrebbero essere adesso. Con la pagina in background
 * (telefono bloccato, altra app) i browser — Safari soprattutto — possono lasciare ferme al
 * primo fotogramma, cioè invisibili, le animazioni d'ingresso di ciò che è arrivato nel frattempo
 * (mazzo, briscola, carte per terra…), o lasciare a metà un avviso sopra il tavolo.
 * Quelle d'ingresso si chiudono subito; i timer (con data-end) si rimettono all'ora giusta.
 */
export function settleAnimations() {
  if (typeof document === 'undefined' || !document.getAnimations) return;
  const now = Date.now();
  for (const a of document.getAnimations()) {
    try {
      const target = (a.effect as KeyframeEffect | null)?.target as HTMLElement | SVGElement | null;
      const end = Number(target?.dataset?.end);
      if (end) {
        const d = Number(a.effect?.getTiming().duration) || 0;
        a.currentTime = Math.min(d, Math.max(0, d - (end - now)));
        a.play();
      } else {
        a.finish(); // le animazioni infinite non si possono chiudere: restano come sono
      }
    } catch {
      /* ignora */
    }
  }
}

/** Dopo il prossimo disegno (lo stato appena ricevuto deve essere già sullo schermo). */
export function settleSoon() {
  requestAnimationFrame(() => requestAnimationFrame(settleAnimations));
}

/** Riconnette subito quando si torna sulla pagina o torna la rete (telefono sbloccato, wifi…). */
function wake() {
  settleSoon();
  if (!socket.connected) socket.connect();
}
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && wake());
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('pageshow', wake);
}
// Se è il server a chiudere la connessione, socket.io non riprova da solo: si riprova noi.
socket.on('disconnect', (reason) => {
  if (reason === 'io server disconnect') window.setTimeout(wake, 2000);
});

export const send = {
  action: (a: ClientAction) => socket.emit('action', a),
  start: () => socket.emit('start'),
  sit: () => socket.emit('sit'),
  leave: () => socket.emit('leave'),
  chat: (text: string) => socket.emit('chat', text),
  react: (emoji: string) => socket.emit('react', emoji),
};

export function euro(cents: number, sign = false): string {
  const s = (Math.abs(cents) / 100).toLocaleString('it-IT', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const prefix = cents < 0 ? '−' : sign && cents > 0 ? '+' : '';
  return `${prefix}${s} €`;
}

const TOKEN_KEY = 'bestia.token';
const NAME_KEY = 'bestia.name';
const OLD_CODE_KEY = 'bestia.code';
const REJOIN_KEY = 'bestia.rejoin';
const RELOADED_KEY = 'bestia.reloadedFor';
const OLD_PROFILE_KEY = 'bestia.profile';
const MONEY_KEY = 'bestia.money';

// Il token sta nella scheda (sessionStorage) e anche nel browser (localStorage):
// così si rientra da soli anche dopo aver chiuso la scheda o se il telefono l'ha scaricata.

function get(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}
function put(store: () => Storage, key: string, value: string | null) {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    /* navigazione privata: pazienza */
  }
}
const ss = () => sessionStorage;
const ls = () => localStorage;

// Dati delle versioni precedenti (un solo tavolo, token senza codice): non servono più.
for (const store of [ss, ls]) put(store, TOKEN_KEY, null);
put(ls, OLD_CODE_KEY, null);
put(ls, OLD_PROFILE_KEY, null);

/** Un token per ogni tavolo: si può essere in più tavoli, in schede diverse. */
const tokenKey = (room: string) => `${TOKEN_KEY}.${room}`;

function readMoney(key: string): MoneySettings | null {
  try {
    return parseMoney(JSON.parse(get(ls, key) ?? 'null'));
  } catch {
    return null;
  }
}

export const storage = {
  getToken(room: string): string | null {
    return get(ss, tokenKey(room)) ?? get(ls, tokenKey(room));
  },
  setToken(room: string, t: string) {
    put(ss, tokenKey(room), t);
    put(ls, tokenKey(room), t);
  },
  clearToken(room: string) {
    put(ss, tokenKey(room), null);
    put(ls, tokenKey(room), null);
  },
  /** Nome dell'ultimo ingresso: serve anche per rientrare da soli dopo un riavvio del server. */
  getName: () => get(ls, NAME_KEY) ?? '',
  remember(name: string) {
    put(ls, NAME_KEY, name);
  },
  /** Segno che il tavolo si è riavviato mentre eri dentro: alla riconnessione si rientra da soli. */
  wantsRejoin: () => get(ss, REJOIN_KEY) === '1',
  setRejoin(on: boolean) {
    put(ss, REJOIN_KEY, on ? '1' : null);
  },
  /** Entrate di un tavolo: se il server riparte, il tavolo si riapre con le stesse. */
  getMoney: (room: string) => readMoney(`${MONEY_KEY}.${room}`),
  setMoney(room: string, m: MoneySettings) {
    put(ls, `${MONEY_KEY}.${room}`, JSON.stringify(m));
  },
  /** Le ultime entrate scelte creando un tavolo. */
  getLastMoney: () => readMoney(MONEY_KEY) ?? DEFAULT_MONEY,
  setLastMoney(m: MoneySettings) {
    put(ls, MONEY_KEY, JSON.stringify(m));
  },
};

/** "50 cent", "1 €", "1,50 €": per le scelte delle entrate. */
export function cents(c: number): string {
  if (c < 100) return `${c} cent`;
  return c % 100 === 0 ? `${c / 100} €` : euro(c);
}

// --------------------------------------------------- versione della pagina

export interface Hello {
  version?: string | null;
}

/** L'ultimo "hello" del server, anche se arriva prima che l'interfaccia sia pronta. */
export const hello: { last: Hello | null; socketId: string | null } = { last: null, socketId: null };
socket.on('hello', (h: Hello) => {
  hello.last = h;
  hello.socketId = socket.id ?? null;
});

/** I file JS/CSS con cui è stata caricata questa pagina (stesso formato del server). */
function pageVersion(): string | null {
  const refs = [...document.querySelectorAll('[src^="/assets/"], [href^="/assets/"]')]
    .map((e) => e.getAttribute('src') ?? e.getAttribute('href') ?? '')
    .sort();
  return refs.length ? refs.join('|') : null;
}

/**
 * Se il server ha una versione nuova del gioco, ricarica la pagina e restituisce true.
 * Non ricarica due volte per la stessa versione (niente giri infiniti se qualcosa va storto).
 */
export function reloadIfOutdated(serverVersion: string | null | undefined): boolean {
  const mine = pageVersion();
  if (!serverVersion || !mine || serverVersion === mine) return false;
  if (get(ss, RELOADED_KEY) === serverVersion) return false;
  put(ss, RELOADED_KEY, serverVersion);
  window.location.reload();
  return true;
}

// ------------------------------------------------------- link del tavolo

/** Il codice del tavolo nell'indirizzo della pagina (/t/ABC234), se c'è. */
export function roomFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.pathname.match(/^\/t\/([^/]+)\/?$/);
  return m ? parseRoomCode(decodeURIComponent(m[1])) : null;
}

/** Mette (o toglie) il codice del tavolo nell'indirizzo, senza ricaricare la pagina. */
export function setRoomUrl(room: string | null) {
  const path = room ? `/t/${room}` : '/';
  if (window.location.pathname !== path) window.history.replaceState(null, '', path);
}

export function roomLink(room: string): string {
  return `${window.location.origin}/t/${room}`;
}

export function inviteText(room: string): string {
  return `Vieni a giocare a La Bestia! Tavolo ${room}: ${roomLink(room)}`;
}

/** C'è la condivisione del sistema (telefono: WhatsApp, Telegram, SMS…). */
export const canNativeShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/** Apre la condivisione del sistema. false se annullata o non disponibile. */
export async function nativeShare(room: string): Promise<boolean> {
  if (!canNativeShare()) return false;
  try {
    await navigator.share({
      title: 'La Bestia',
      text: `Vieni a giocare a La Bestia! Tavolo ${room}`,
      url: roomLink(room),
    });
    return true;
  } catch {
    return false;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Senza HTTPS (es. http://192.168…) clipboard non c'è: si usa il vecchio metodo.
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function whatsappLink(room: string): string {
  return `https://wa.me/?text=${encodeURIComponent(inviteText(room))}`;
}

/** Posizione sullo schermo (0 = io in basso, poi in senso antiorario: destra, alto, sinistra). */
export function relPos(seat: number, mySeat: number | null): number {
  return (seat - (mySeat ?? 0) + 6) % 6;
}

/** Direzione (in unità di larghezza carta) dal centro verso ciascuna posizione. */
export const DIRS: [number, number][] = [
  [0, 0.78],
  [1.02, 0.2],
  [0.66, -0.62],
  [0, -0.82],
  [-0.66, -0.62],
  [-1.02, 0.2],
];

// --------------------------------------------------------------- avvisi

const SOUND_KEY = 'bestia.sound';

export const sound = {
  enabled(): boolean {
    return get(ls, SOUND_KEY) !== 'off';
  },
  set(on: boolean) {
    put(ls, SOUND_KEY, on ? 'on' : 'off');
  },
};

let audio: AudioContext | null = null;

/** I browser fanno suonare l'audio solo dopo un gesto: lo si sblocca al primo tocco o tasto. */
function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
  } catch {
    /* audio non disponibile */
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio);
}

/** Un breve "din-don" per dire che tocca a te. */
export function playTurnChime() {
  if (!sound.enabled()) return;
  unlockAudio();
  if (!audio || audio.state !== 'running') return;
  const t0 = audio.currentTime;
  for (const [freq, at] of [
    [880, 0],
    [1318.5, 0.14],
  ]) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.22, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
    osc.connect(gain).connect(audio.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.5);
  }
}

export function vibrate() {
  try {
    navigator.vibrate?.([120, 60, 120]);
  } catch {
    /* non supportato */
  }
}

export const isTouch = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches;
