import { randomBytes, randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { Entrata, MoneySettings, entrataAmount, playableOf, settle } from '../shared/economics';
import type {
  ChatMessage,
  ClientAction,
  JoinRequest,
  JoinResponse,
  PendingKind,
  PendingView,
  RankingRow,
  ResultLine,
  ResultView,
  SeatView,
  TableView,
} from '../shared/protocol';
import { CHAT_MAX, REACTIONS } from '../shared/protocol';
import { botDecide } from './bots';
import { DecisionPending, Game, N, nextSeat } from './engine';

export const BOT_NAMES = ['Turi', 'Melo', 'Tano', 'Saro', 'Pippo', 'Nino'];

/** Tempo a disposizione dei giocatori umani per ogni decisione (ms): 15 secondi per tutte. */
const DECISION_MS = 15 * 1000;
const TIMEOUT: Record<PendingKind, number> = {
  battere: DECISION_MS,
  bussa: DECISION_MS,
  ciVa: DECISION_MS,
  volontario: DECISION_MS,
  cambio: DECISION_MS,
  gioca: DECISION_MS,
  trionfo: DECISION_MS,
};

/** Quanto "pensano" i bot (ms, min-max). */
const BOT_DELAY: Record<PendingKind, [number, number]> = {
  battere: [1200, 2200],
  bussa: [900, 2400],
  ciVa: [900, 2000],
  volontario: [900, 1800],
  cambio: [1200, 2200],
  gioca: [700, 1500],
  trionfo: [1000, 1800],
};

const RESULT_MS = 7000;

/** Limiti contro abusi: giocatori registrati in tutto e nuovi nomi per indirizzo IP. */
const MAX_PLAYERS = 60;
const MAX_NEW_PER_IP = 30;
const NEW_PER_IP_WINDOW_MS = 60 * 60 * 1000;
/** Chi si disconnette tiene il posto per questo tempo (telefono bloccato, rete che cade…). */
const OFFLINE_GRACE_MS = 3 * 60 * 1000;
const MISCHIO_MS = 3500;
/** Chat e reazioni: messaggi conservati e pausa minima tra un invio e l'altro. */
const CHAT_KEEP = 100;
const CHAT_COOLDOWN_MS = 600;
/** Antispam: al massimo CHAT_BURST messaggi in CHAT_WINDOW_MS, poi CHAT_MUTE_MS di silenzio. */
const CHAT_BURST = 5;
const CHAT_WINDOW_MS = 10_000;
const CHAT_MUTE_MS = 15_000;
/** Lo stesso messaggio non si può ripetere prima di questo tempo. */
const CHAT_REPEAT_MS = 30_000;
const REACT_COOLDOWN_MS = 1200;

interface Player {
  id: string;
  token: string;
  name: string;
  balance: number;
  seat: number | null;
  queued: boolean;
  leaving: boolean;
  sockets: Set<string>;
  joinedAt: number;
  /** Da quando è disconnesso (0 = connesso). */
  offlineSince: number;
  lastChatAt: number;
  lastReactAt: number;
  /** Antispam della chat: momenti degli ultimi messaggi, silenzio forzato, ultimo testo. */
  chatTimes: number[];
  mutedUntil: number;
  lastChatText: string;
}

const euro = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

export class Table {
  private players = new Map<string, Player>();
  private socketPlayer = new Map<string, string>();
  private sockets = new Map<string, Socket>();
  /** Per ogni posto: id del giocatore umano, oppure null se c'è un bot. */
  private seats: (string | null)[] = Array(N).fill(null);
  private bots: Record<string, number> = {};
  private hostId: string | null = null;

  private game: Game | null = null;
  private gameNo = 0;
  private dealer = 0;
  private pot = 0;
  /** Entrata da mettere all'inizio della prossima giocata. */
  private entrata: Entrata = 'base';
  private bestiaInPot = false;
  private running = false;
  private settledGame = -1;
  private result: ResultView | null = null;
  private tableBanner: TableView['banner'] = null;

  private creations = new Map<string, number[]>();
  private log: { id: number; text: string }[] = [];
  private logId = 0;
  private chatLog: ChatMessage[] = [];
  private chatId = 0;

  private timer: NodeJS.Timeout | null = null;
  private deadline = 0;
  private total = 0;
  private lastPending: unknown = null;
  /** Quando il bot farà la sua mossa per la decisione in corso (0 = non ancora deciso). */
  private botAt = 0;

  /** Da quando nessuno è collegato al tavolo (0 = c'è qualcuno). */
  private emptySince = Date.now();
  private closed = false;

  constructor(
    private io: Server,
    private money: MoneySettings,
    /** Codice del tavolo: è anche la chiave per entrarci. */
    readonly room: string,
  ) {
    // Ogni tavolo nasce da zero: niente saldi, piatto o giocatori salvati.
    for (const n of BOT_NAMES) this.bots[n] = 0;
  }

  /** Da quanti ms il tavolo è senza nessuno collegato (0 se c'è qualcuno). */
  idleFor(now = Date.now()): number {
    return this.emptySince ? now - this.emptySince : 0;
  }

  /** Chiude il tavolo: ferma i timer. Da chiamare solo quando non c'è più nessuno collegato. */
  close() {
    this.closed = true;
    this.clearTimer();
    this.game = null;
  }

  private updateEmpty() {
    const anyone = [...this.players.values()].some((p) => this.online(p));
    if (anyone) this.emptySince = 0;
    else if (!this.emptySince) this.emptySince = Date.now();
  }

  private addLog(text: string) {
    this.log.push({ id: ++this.logId, text });
    if (this.log.length > 120) this.log.splice(0, this.log.length - 120);
  }

  // ---------------------------------------------------------------- posti

  private seatName(s: number): string {
    const id = this.seats[s];
    return id ? this.players.get(id)!.name : BOT_NAMES[s];
  }

  private online(p: Player) {
    return p.sockets.size > 0;
  }

  /** Il posto è giocato dal bot (posto libero, giocatore uscito o disconnesso). */
  private botControlled(s: number): boolean {
    const id = this.seats[s];
    if (!id) return true;
    const p = this.players.get(id)!;
    return p.leaving || !this.online(p);
  }

  private adjust(s: number, delta: number) {
    const id = this.seats[s];
    if (id) this.players.get(id)!.balance += delta;
    else this.bots[BOT_NAMES[s]] += delta;
  }

  private freeSeat(): number {
    return this.seats.findIndex((id) => id === null);
  }

  private seatPlayer(p: Player) {
    const s = this.freeSeat();
    if (s < 0) return false;
    this.seats[s] = p.id;
    p.seat = s;
    p.queued = false;
    this.addLog(`${p.name} si siede al posto di ${BOT_NAMES[s]}.`);
    return true;
  }

  private unseat(p: Player) {
    if (p.seat !== null) {
      this.seats[p.seat] = null;
      this.addLog(`${p.name} lascia il tavolo: al suo posto gioca ${BOT_NAMES[p.seat]}.`);
    }
    p.seat = null;
    p.leaving = false;
  }

  private ensureHost() {
    const host = this.hostId ? this.players.get(this.hostId) : undefined;
    if (host && this.online(host)) return;
    const candidates = [...this.players.values()]
      .filter((p) => this.online(p))
      .sort((a, b) => a.joinedAt - b.joinedAt);
    this.hostId = candidates[0]?.id ?? null;
  }

  // ------------------------------------------------------- eventi socket

  /** Libera posto nella sala togliendo un giocatore offline, non seduto e con saldo zero. */
  private pruneOne(): boolean {
    for (const p of this.players.values()) {
      if (!this.online(p) && p.seat === null && !p.queued && p.balance === 0 && p.id !== this.hostId) {
        this.players.delete(p.id);
        return true;
      }
    }
    return false;
  }

  join(socket: Socket, req: JoinRequest, ack: (r: JoinResponse) => void, ip = 'local') {
    let player: Player | undefined;
    if (typeof req.token === 'string') {
      player = [...this.players.values()].find((p) => p.token === req.token);
    }
    if (this.closed) {
      ack({ ok: false, notFound: true, error: 'Questo tavolo è stato chiuso' });
      return;
    }
    if (!player) {
      if (typeof req.token === 'string' && !req.name) {
        // Token di un giocatore che questo tavolo non conosce (server ripartito o tavolo riaperto).
        ack({ ok: false, error: 'Sessione scaduta' });
        return;
      }
      const now = Date.now();
      const recent = (this.creations.get(ip) ?? []).filter((t) => now - t < NEW_PER_IP_WINDOW_MS);
      if (recent.length >= MAX_NEW_PER_IP) {
        ack({ ok: false, error: 'Troppi nomi nuovi da questa connessione: riprova più tardi' });
        return;
      }
      if (this.players.size >= MAX_PLAYERS && !this.pruneOne()) {
        ack({ ok: false, error: 'La sala è piena' });
        return;
      }
      const name = String(req.name ?? '')
        .replace(/[\p{C}]/gu, '')
        .trim()
        .replace(/\s+/g, ' ');
      if (name.length < 2 || name.length > 16) {
        ack({ ok: false, error: 'Il nome deve avere da 2 a 16 caratteri' });
        return;
      }
      const lower = name.toLowerCase();
      if (
        BOT_NAMES.some((b) => b.toLowerCase() === lower) ||
        [...this.players.values()].some((p) => p.name.toLowerCase() === lower)
      ) {
        ack({ ok: false, error: 'Questo nome è già in uso' });
        return;
      }
      player = {
        id: randomUUID(),
        token: randomBytes(18).toString('hex'),
        name,
        balance: 0,
        seat: null,
        queued: false,
        leaving: false,
        sockets: new Set(),
        joinedAt: Date.now(),
        offlineSince: 0,
        lastChatAt: 0,
        lastReactAt: 0,
        chatTimes: [],
        mutedUntil: 0,
        lastChatText: '',
      };
      this.players.set(player.id, player);
      recent.push(now);
      this.creations.set(ip, recent);
      this.addLog(`${name} entra nella sala.`);
    }
    if (!player.joinedAt) player.joinedAt = Date.now();

    const prev = this.socketPlayer.get(socket.id);
    if (prev && prev !== player.id) this.players.get(prev)?.sockets.delete(socket.id);
    player.sockets.add(socket.id);
    player.offlineSince = 0;
    this.socketPlayer.set(socket.id, player.id);
    this.sockets.set(socket.id, socket);

    if (player.seat === null && !player.queued) {
      if (!this.game) this.seatPlayer(player);
      else player.queued = true;
    }
    this.ensureHost();
    this.updateEmpty();
    ack({ ok: true, token: player.token, name: player.name, room: this.room });
    socket.emit('chatHistory', this.chatLog);
    this.reschedule();
    this.broadcast();
  }

  disconnect(socket: Socket) {
    const id = this.socketPlayer.get(socket.id);
    this.socketPlayer.delete(socket.id);
    this.sockets.delete(socket.id);
    if (!id) return;
    const p = this.players.get(id);
    if (!p) return;
    p.sockets.delete(socket.id);
    if (!this.online(p)) {
      // Non si perde il posto subito: lo si perde solo se si resta offline troppo a lungo.
      p.offlineSince = Date.now();
      p.queued = false;
    }
    this.ensureHost();
    this.updateEmpty();
    this.reschedule();
    this.broadcast();
  }

  private playerOf(socket: Socket): Player | undefined {
    const id = this.socketPlayer.get(socket.id);
    return id ? this.players.get(id) : undefined;
  }

  start(socket: Socket) {
    const p = this.playerOf(socket);
    if (!p || p.id !== this.hostId || this.running) return;
    this.running = true;
    this.addLog(`${p.name} dà inizio alla partita.`);
    this.newGame();
  }

  sit(socket: Socket) {
    const p = this.playerOf(socket);
    if (!p || p.seat !== null) return;
    if (!this.game) this.seatPlayer(p);
    else p.queued = true;
    this.broadcast();
  }

  leave(socket: Socket) {
    const p = this.playerOf(socket);
    if (!p) return;
    if (p.seat === null) {
      p.queued = false;
    } else if (!this.game) {
      this.unseat(p);
    } else {
      p.leaving = true;
      this.addLog(`${p.name} lascerà il tavolo alla fine della giocata (intanto gioca il bot).`);
    }
    this.reschedule();
    this.broadcast();
  }

  action(socket: Socket, raw: unknown) {
    const p = this.playerOf(socket);
    const g = this.game;
    if (!p || !g || p.seat === null || p.leaving) return;
    const action = parseAction(raw);
    if (!action) return;
    const err = g.act(p.seat, action);
    if (err) {
      socket.emit('errore', err);
      return;
    }
    this.afterChange();
  }

  // ------------------------------------------------------- chat e reazioni

  /** Manda un evento solo a chi è entrato nella sala. */
  private emitAll(event: string, data: unknown) {
    for (const [sid, socket] of this.sockets) {
      if (this.socketPlayer.has(sid)) socket.emit(event, data);
    }
  }

  chat(socket: Socket, raw: unknown) {
    const p = this.playerOf(socket);
    if (!p || typeof raw !== 'string') return;
    const text = raw
      .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\u200d' ? c : ' ')) // tiene lo ZWJ delle emoji
      .replace(/\s+/g, ' ')
      .replace(/(.)\1{5,}/gu, '$1$1$1$1$1') // "aaaaaaaaaa" → "aaaaa"
      .trim();
    if (!text) return;
    const now = Date.now();
    if (now < p.mutedUntil) {
      const left = Math.ceil((p.mutedUntil - now) / 1000);
      socket.emit('errore', `Troppi messaggi: puoi riscrivere tra ${left}s`);
      return;
    }
    if (now - p.lastChatAt < CHAT_COOLDOWN_MS) {
      socket.emit('errore', 'Piano con la chat!');
      return;
    }
    const norm = text.toLowerCase();
    if (norm === p.lastChatText && now - p.lastChatAt < CHAT_REPEAT_MS) {
      socket.emit('errore', 'Hai già scritto questo messaggio');
      return;
    }
    p.chatTimes = p.chatTimes.filter((t) => now - t < CHAT_WINDOW_MS);
    if (p.chatTimes.length >= CHAT_BURST) {
      p.mutedUntil = now + CHAT_MUTE_MS;
      p.chatTimes = [];
      socket.emit('errore', `Troppi messaggi: puoi riscrivere tra ${CHAT_MUTE_MS / 1000}s`);
      return;
    }
    p.chatTimes.push(now);
    p.lastChatAt = now;
    p.lastChatText = norm;
    const msg: ChatMessage = {
      id: ++this.chatId,
      name: p.name,
      text: [...text].slice(0, CHAT_MAX).join(''), // taglia senza spezzare le emoji
      at: now,
    };
    this.chatLog.push(msg);
    if (this.chatLog.length > CHAT_KEEP) this.chatLog.splice(0, this.chatLog.length - CHAT_KEEP);
    this.emitAll('chat', msg);
  }

  react(socket: Socket, raw: unknown) {
    const p = this.playerOf(socket);
    if (!p || typeof raw !== 'string' || !REACTIONS.includes(raw)) return;
    const now = Date.now();
    if (now - p.lastReactAt < REACT_COOLDOWN_MS) return;
    p.lastReactAt = now;
    const seat = p.seat !== null && !p.leaving ? p.seat : null;
    this.emitAll('reaction', { id: ++this.chatId, seat, name: p.name, emoji: raw });
  }

  // ------------------------------------------------------- ciclo di gioco

  private newGame() {
    this.clearTimer();
    const now = Date.now();
    for (const p of this.players.values()) {
      const goneTooLong =
        p.seat !== null && !this.online(p) && now - p.offlineSince > OFFLINE_GRACE_MS;
      if (p.leaving || goneTooLong) this.unseat(p);
    }
    const queued = [...this.players.values()]
      .filter((p) => p.queued && this.online(p))
      .sort((a, b) => a.joinedAt - b.joinedAt);
    for (const p of queued) if (!this.seatPlayer(p)) break;

    const humans = this.seats.filter((id) => id && this.online(this.players.get(id)!));
    if (humans.length === 0) {
      this.running = false;
      this.game = null;
      this.result = null;
      this.addLog('Nessun giocatore al tavolo: partita in pausa.');
      this.broadcast();
      return;
    }

    if (this.entrata) {
      const amount = entrataAmount(this.entrata, this.money);
      for (let s = 0; s < N; s++) this.adjust(s, -amount);
      this.pot += N * amount;
      const why = this.entrata === 'base' ? 'Piatto base' : 'Nel piatto c\'è la bestia';
      this.addLog(`${why}: tutti mettono ${euro(amount)}, nel piatto ci sono ${euro(this.pot)}.`);
      this.entrata = null;
    }

    this.gameNo++;
    this.result = null;
    this.tableBanner = null;
    const names = Array.from({ length: N }, (_, s) => this.seatName(s));
    this.game = new Game(this.dealer, names, { onLog: (t) => this.addLog(t) });
    this.afterChange();
  }

  private afterChange() {
    // Prima si fissa la scadenza della nuova decisione, poi la si manda ai client:
    // altrimenti arriverebbe quella vecchia (già scaduta) e la barra del timer resterebbe vuota.
    this.schedule();
    this.broadcast();
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Da chiamare quando cambia chi controlla un posto (disconnessioni, uscite). */
  private reschedule() {
    if (this.game) this.schedule();
  }

  private schedule() {
    this.clearTimer();
    if (this.closed) return;
    const g = this.game;
    if (!g) return;
    const p = g.pending;

    if (!p) {
      if (g.phase !== 'finita') return;
      if (this.settledGame !== this.gameNo) this.settle(g);
      const wait = Math.max(0, (this.result?.nextAt ?? Date.now()) - Date.now());
      this.timer = setTimeout(() => this.newGame(), wait);
      return;
    }

    if (p.kind === 'auto') {
      this.timer = setTimeout(() => {
        if (this.game === g) {
          g.advance();
          this.afterChange();
        }
      }, p.ms);
      return;
    }

    const seat = p.seat;
    const now = Date.now();
    // La scadenza mostrata (anello e barra) è sempre il tempo vero della decisione e si fissa
    // una volta sola: non riparte se qualcuno entra o esce, e non dipende da quanto "pensa" il bot.
    if (this.lastPending !== p || this.deadline <= now) {
      this.deadline = now + TIMEOUT[p.kind];
      this.total = TIMEOUT[p.kind];
      this.botAt = 0;
    }
    this.lastPending = p;
    const left = Math.max(0, this.deadline - now);
    let delay: number;
    let decide: () => ClientAction;
    if (this.botControlled(seat)) {
      // Il bot risponde dopo una breve pausa, sempre entro la scadenza. Anche il suo momento
      // si fissa una volta sola: chi entra o esce dalla sala non deve fargli rimandare la mossa.
      if (!this.botAt) {
        const [a, b] = BOT_DELAY[p.kind];
        this.botAt = now + a + Math.random() * (b - a);
      }
      delay = Math.min(left, Math.max(0, this.botAt - now));
      // Un giocatore umano disconnesso, dopo che qualcuno ha bussato, di default non ci va:
      // il bot non deve rischiare i suoi soldi al posto suo.
      const human = this.seats[seat] !== null;
      decide =
        human && (p.kind === 'ciVa' || p.kind === 'volontario')
          ? () => timeoutAction(g, p)
          : () => botDecide(g, p);
    } else {
      delay = left;
      decide = () => timeoutAction(g, p);
    }
    this.timer = setTimeout(() => {
      if (this.game !== g || g.pending !== p) return;
      const err = g.act(seat, decide());
      if (err) console.warn(`Azione automatica rifiutata (${p.kind}, posto ${seat}): ${err}`);
      this.afterChange();
    }, delay);
  }

  private settle(g: Game) {
    this.settledGame = this.gameNo;
    const outcome = g.outcome!;
    const st = settle(outcome, this.pot, this.money);
    for (let s = 0; s < N; s++) this.adjust(s, st.deltas[s]);
    this.pot = st.newPot;
    this.entrata = st.next;
    // Dopo un mischio il piatto resta quello di prima (con o senza bestia).
    if (outcome.kind !== 'mischio') this.bestiaInPot = st.next === 'conBestia';

    const lines: ResultLine[] = [];
    let title = '';
    if (outcome.kind === 'mischio') {
      title = 'Nessuno bussa: si mischia';
    } else {
      const b = outcome.brigante;
      for (let s = 0; s < N; s++) {
        const role = s === b ? 'brigante' : g.status[s] === 'ciVa' ? 'ciVa' : 'fuori';
        if (role === 'fuori') continue;
        lines.push({
          seat: s,
          name: this.seatName(s),
          role,
          tricks: g.tricks[s],
          won: st.won[s],
          bestia: st.bestia[s],
          net: st.deltas[s],
        });
      }
      if (outcome.kind === 'nessunoCiVa') {
        title = `Nessuno ci va: ${this.seatName(b)} prende ${euro(st.playable)}`;
      } else {
        const bestie = lines.filter((l) => l.bestia > 0);
        title = bestie.length
          ? `In bestia: ${bestie.map((l) => l.name).join(', ')}`
          : 'Tutti salvi!';
        for (const l of lines) {
          if (l.bestia > 0) this.addLog(`${l.name} va in bestia e paga ${euro(l.bestia)}.`);
        }
      }
    }
    this.addLog(`Nel piatto ora ci sono ${euro(this.pot)}.`);
    this.result = {
      kind: outcome.kind,
      title,
      lines,
      nextAt: Date.now() + (outcome.kind === 'mischio' ? MISCHIO_MS : RESULT_MS),
    };
    this.dealer = nextSeat(this.dealer);
    this.broadcast();
  }

  // ---------------------------------------------------------------- viste

  private broadcast() {
    for (const [sid, socket] of this.sockets) {
      const pid = this.socketPlayer.get(sid);
      const p = pid ? this.players.get(pid) : undefined;
      if (p) socket.emit('state', this.view(p));
    }
  }

  private view(player: Player): TableView {
    const g = this.game;
    const mySeat = player.seat !== null && !player.leaving ? player.seat : null;

    const seats: SeatView[] = Array.from({ length: N }, (_, s) => {
      const id = this.seats[s];
      const p = id ? this.players.get(id)! : null;
      return {
        seat: s,
        name: this.seatName(s),
        isBot: !p,
        connected: p ? this.online(p) && !p.leaving : true,
        balance: p ? p.balance : this.bots[BOT_NAMES[s]],
        isMe: s === mySeat,
        cards: g ? g.hands[s].length : 0,
        status: g ? g.status[s] : null,
        tricks: g ? g.tricks[s] : 0,
        exchanged: g ? g.exchanged[s] : null,
        bubble: g ? g.bubbles[s] : null,
      };
    });

    let pending: PendingView | null = null;
    if (g?.pending && g.pending.kind !== 'auto') {
      const p = g.pending;
      pending = { kind: p.kind, seat: p.seat, deadline: this.deadline, total: this.total };
      if (p.seat === mySeat) {
        if (p.kind === 'bussa') pending.canPasso = p.canPasso;
        if (p.kind === 'cambio') {
          pending.mustDiscard = p.mustDiscard;
          pending.maxReceive = p.maxReceive;
        }
        if (p.kind === 'gioca') pending.legal = p.legal;
        if (p.kind === 'trionfo') {
          pending.legal = p.legal;
          pending.count = p.count;
          pending.mustTrump = p.mustTrump;
        }
      }
    }

    const playable = playableOf(this.pot);
    const banners = [g?.banner ?? null, this.tableBanner].filter(Boolean) as NonNullable<
      TableView['banner']
    >[];
    banners.sort((a, b) => b.at - a.at);

    const ranking: RankingRow[] = [
      ...[...this.players.values()].map((p) => ({
        name: p.name,
        balance: p.balance,
        isBot: false,
        online: this.online(p),
        seated: p.seat !== null,
      })),
      ...BOT_NAMES.map((n, s) => ({
        name: `${n} (bot)`,
        balance: this.bots[n],
        isBot: true,
        online: true,
        seated: this.seats[s] === null,
      })),
    ]
      // Solo chi è seduto al tavolo adesso: i giocatori nei loro posti e i bot nei posti liberi.
      .filter((r) => r.seated)
      .sort((a, b) => b.balance - a.balance);

    const host = this.hostId ? this.players.get(this.hostId) : undefined;

    return {
      now: Date.now(),
      room: this.room,
      you: {
        name: player.name,
        seat: mySeat,
        isHost: player.id === this.hostId,
        balance: player.balance,
        queued: player.queued,
      },
      hostName: host?.name ?? null,
      phase: g ? g.phase : 'attesa',
      gameNo: this.gameNo,
      dealer: g ? g.dealer : this.dealer,
      brigante: g ? g.brigante : null,
      briscola: g ? g.briscola : null,
      battuta: g ? g.battuta : false,
      perTerra: g ? g.perTerra : [],
      deckCount: g ? g.deck.length : 40,
      passi: g ? g.passi : 0,
      seats,
      hand: g && mySeat !== null ? g.hands[mySeat] : [],
      folded: g && mySeat !== null ? g.folded[mySeat] : [],
      pending,
      trick: g ? g.trick : [],
      trickWinner: g ? g.trickWinnerSeat : null,
      history: g ? g.history : [],
      trionfo: g ? g.trionfo : null,
      pot: {
        total: this.pot,
        playable,
        perMano: playable / 4,
        spiccioli: this.pot - playable,
        bestia: this.bestiaInPot,
      },
      money: this.money,
      result: this.result,
      banner: banners[0] ?? null,
      log: this.log.slice(-80),
      ranking,
      canSit:
        player.seat === null && !player.queued && this.seats.some((id) => id === null),
    };
  }
}

// ------------------------------------------------------------------ helpers

function timeoutAction(g: Game, p: DecisionPending): ClientAction {
  switch (p.kind) {
    case 'battere':
      return { kind: 'battere', yes: false };
    case 'bussa':
      return { kind: 'bussa', choice: null };
    case 'ciVa':
      return { kind: 'ciVa', yes: false };
    case 'volontario':
      return { kind: 'volontario', yes: false };
    case 'cambio':
      // Scaduto il tempo: si scartano solo le carte obbligatorie.
      return {
        kind: 'cambio',
        discard: (botDecide(g, p) as { discard: string[] }).discard.slice(0, p.mustDiscard),
      };
    case 'gioca':
    case 'trionfo':
      return botDecide(g, p);
  }
}

function parseAction(raw: unknown): ClientAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  switch (a.kind) {
    case 'battere':
    case 'ciVa':
    case 'volontario':
      return typeof a.yes === 'boolean' ? ({ kind: a.kind, yes: a.yes } as ClientAction) : null;
    case 'bussa':
      return a.choice === null || ['busso', 'passo', 'mischio'].includes(a.choice as string)
        ? { kind: 'bussa', choice: a.choice as 'busso' | 'passo' | 'mischio' | null }
        : null;
    case 'cambio':
      return Array.isArray(a.discard) &&
        a.discard.length <= 5 &&
        a.discard.every((x) => typeof x === 'string')
        ? { kind: 'cambio', discard: a.discard as string[] }
        : null;
    case 'gioca':
      return typeof a.card === 'string' ? { kind: 'gioca', card: a.card } : null;
    case 'trionfo':
      return Array.isArray(a.cards) &&
        a.cards.length <= 4 &&
        a.cards.every((x) => typeof x === 'string')
        ? { kind: 'trionfo', cards: a.cards as string[] }
        : null;
    default:
      return null;
  }
}

