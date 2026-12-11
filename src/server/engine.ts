import { randomInt } from 'node:crypto';
import {
  Card,
  Play,
  RANKS_BY_POWER,
  SUIT_NAME,
  cardLabel,
  makeDeck,
  trickWinner,
} from '../shared/cards';
import type { Outcome } from '../shared/economics';
import type { Choice, ClientAction, Phase, SeatStatus } from '../shared/protocol';

export const N = 6;
export const nextSeat = (s: number, k = 1) => (((s + k) % N) + N) % N;
/** Quanti passi in senso antiorario servono per andare da `from` a `to`. */
export const distance = (from: number, to: number) => (to - from + N) % N;

/** Pause automatiche (ms) usate dal tavolo per le animazioni. */
export const DEAL_MS = 550;
export const PASSO_REVEAL_MS = 1300;
export const TRICK_PAUSE_MS = 1700;
/** Pausa per far vedere a tutti le carte del trionfo prima delle risposte. */
export const TRIONFO_REVEAL_MS = 1600;

export type Pending =
  | { kind: 'battere'; seat: number }
  | { kind: 'bussa'; seat: number; canPasso: boolean }
  | { kind: 'ciVa'; seat: number }
  | { kind: 'volontario'; seat: number }
  | { kind: 'cambio'; seat: number; mustDiscard: number; maxReceive: number }
  | { kind: 'gioca'; seat: number; legal: string[] }
  | { kind: 'trionfo'; seat: number; count: number; mustTrump: number; legal: string[] }
  | { kind: 'auto'; ms: number };

export type DecisionPending = Exclude<Pending, { kind: 'auto' }>;

export interface GameOptions {
  /** Mazzo già mischiato (per i test): si pesca dalla fine. */
  deck?: Card[];
  now?: () => number;
  onLog?: (text: string) => void;
}

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Game {
  phase: Exclude<Phase, 'attesa'> = 'battere';
  readonly dealer: number;
  readonly names: string[];
  deck: Card[];
  hands: Card[][] = Array.from({ length: N }, () => []);
  /** Carte di chi non ci è andato: fuori dal gioco, ma il giocatore continua a vederle. */
  folded: Card[][] = Array.from({ length: N }, () => []);
  /** Carte scoperte che non entrano in gioco (briscola iniziale e passi). */
  perTerra: Card[] = [];
  briscola: Card;
  battuta = false;
  passi = 0;
  brigante: number | null = null;
  partecipanti: number[] = [];
  status: SeatStatus[] = Array(N).fill(null);
  choices: (Choice | null)[] = Array(N).fill(null);
  exchanged: (number | null)[] = Array(N).fill(null);
  trick: Play[] = [];
  leader = 0;
  tricks: number[] = Array(N).fill(0);
  trickNo = 0;
  trickWinnerSeat: number | null = null;
  lastTrick: { plays: Play[]; winner: number } | null = null;
  /** Mani già giocate in questa giocata, in ordine. */
  history: { plays: Play[]; winner: number }[] = [];
  /** Carte già giocate in questa giocata (informazione pubblica). */
  played: Card[] = [];
  /** Trionfo rivelato a tutti. */
  trionfo: Card[] | null = null;
  outcome: Outcome | null = null;
  bubbles: ({ text: string; at: number } | null)[] = Array(N).fill(null);
  banner: { text: string; at: number; tone: 'info' | 'good' | 'bad' } | null = null;
  pending: Pending | null = null;

  private order: number[] = [];
  private idx = 0;
  private autoFn: (() => void) | null = null;
  private now: () => number;
  private onLog: (text: string) => void;

  constructor(dealer: number, names: string[], opts: GameOptions = {}) {
    this.dealer = dealer;
    this.names = names;
    this.now = opts.now ?? Date.now;
    this.onLog = opts.onLog ?? (() => {});
    this.deck = opts.deck ? [...opts.deck] : shuffle(makeDeck());
    this.briscola = this.draw();
    this.perTerra = [this.briscola];
    this.say(`${names[dealer]} è il mazziere e scopre la briscola: ${cardLabel(this.briscola)}.`);
    this.pending = { kind: 'battere', seat: dealer };
  }

  // ---------------------------------------------------------------- utilità

  get trump() {
    return this.briscola.suit;
  }

  private draw(): Card {
    const c = this.deck.pop();
    if (!c) throw new Error('Il mazzo è vuoto');
    return c;
  }

  private say(text: string) {
    this.onLog(text);
  }

  private bubble(seat: number, text: string) {
    this.bubbles[seat] = { text, at: this.now() };
  }

  private announce(text: string, tone: 'info' | 'good' | 'bad' = 'info') {
    this.banner = { text, at: this.now(), tone };
  }

  private auto(ms: number, fn: () => void) {
    this.autoFn = fn;
    this.pending = { kind: 'auto', ms };
  }

  /** Giro in senso antiorario a partire da `start`. */
  private roundFrom(start: number, count = N): number[] {
    return Array.from({ length: count }, (_, k) => nextSeat(start, k));
  }

  activeSeats(): number[] {
    if (this.brigante === null) return [];
    return [this.brigante, ...this.partecipanti];
  }

  /** Esegue il passo automatico in attesa (distribuzione, pause, raccolta mani). */
  advance(): boolean {
    if (this.pending?.kind !== 'auto' || !this.autoFn) return false;
    const fn = this.autoFn;
    this.autoFn = null;
    this.pending = null;
    fn();
    return true;
  }

  /** Applica la decisione di un giocatore. Restituisce un messaggio d'errore oppure null. */
  act(seat: number, action: ClientAction): string | null {
    const p = this.pending;
    if (!p || p.kind === 'auto' || p.seat !== seat || p.kind !== action.kind) {
      return 'Non è il tuo turno';
    }
    switch (action.kind) {
      case 'battere':
        return this.onBattere(action.yes);
      case 'bussa':
        return this.onBussa(seat, action.choice, (p as { canPasso: boolean }).canPasso);
      case 'ciVa':
        return this.onCiVa(seat, action.yes);
      case 'volontario':
        return this.onVolontario(seat, action.yes);
      case 'cambio':
        return this.onCambio(seat, action.discard, p as Extract<Pending, { kind: 'cambio' }>);
      case 'gioca':
        return this.onGioca(seat, action.card, p as Extract<Pending, { kind: 'gioca' }>);
      case 'trionfo':
        return this.onTrionfo(seat, action.cards, p as Extract<Pending, { kind: 'trionfo' }>);
    }
  }

  // ------------------------------------------------- battersi la briscola

  private onBattere(yes: boolean): string | null {
    const d = this.dealer;
    if (yes) {
      this.battuta = true;
      this.perTerra = [];
      this.brigante = d;
      this.status[d] = 'brigante';
      this.hands[d].push(this.briscola);
      this.bubble(d, 'Me la batto!');
      this.announce(`${this.names[d]} si batte la briscola!`, 'good');
      this.say(`${this.names[d]} si batte la briscola e diventa il brigante.`);
    }
    this.beginDeal();
    return null;
  }

  // ------------------------------------------------------- distribuzione

  private beginDeal() {
    this.phase = 'distribuzione';
    this.order = this.roundFrom(nextSeat(this.dealer));
    this.idx = 0;
    this.choices = Array(N).fill(null);
    this.dealCurrent();
  }

  private dealCurrent() {
    const seat = this.order[this.idx];
    for (let k = 0; k < 4; k++) this.hands[seat].push(this.draw());
    if (this.brigante === null) {
      this.pending = { kind: 'bussa', seat, canPasso: this.passi < 2 };
    } else {
      this.auto(DEAL_MS, () => this.nextDeal());
    }
  }

  private nextDeal() {
    this.idx++;
    if (this.idx < N) this.dealCurrent();
    else this.endDeal();
  }

  private endDeal() {
    if (this.brigante !== null) this.auto(700, () => this.beginCiVa());
    else this.resolveNoKnock();
  }

  private onBussa(seat: number, choice: Choice | null, canPasso: boolean): string | null {
    if (choice === 'busso') {
      this.brigante = seat;
      this.status[seat] = 'brigante';
      this.bubble(seat, 'Busso!');
      this.announce(`${this.names[seat]} bussa!`, 'good');
      this.say(`${this.names[seat]} bussa ed è il brigante (briscola: ${SUIT_NAME[this.trump]}).`);
      if (this.phase === 'distribuzione') this.auto(DEAL_MS, () => this.nextDeal());
      else this.auto(900, () => this.beginCiVa());
      return null;
    }
    const c: Choice | null = choice === 'passo' && !canPasso ? 'mischio' : choice;
    this.choices[seat] = c;
    if (c === 'passo') this.bubble(seat, 'Passo');
    else if (c === 'mischio') this.bubble(seat, 'Mischio');
    if (this.phase === 'distribuzione') {
      this.nextDeal();
    } else {
      this.idx++;
      if (this.idx < N) this.askPasso();
      else this.resolveNoKnock();
    }
    return null;
  }

  private resolveNoKnock() {
    if (this.passi < 2 && this.choices.includes('passo')) {
      this.auto(800, () => this.doPasso());
    } else {
      this.outcome = { kind: 'mischio' };
      this.phase = 'finita';
      this.pending = null;
      this.announce('Nessuno bussa: si mischia', 'info');
      this.say('Nessuno ha bussato: si mischia e cambia il mazziere.');
    }
  }

  private doPasso() {
    this.passi++;
    const card = this.draw();
    this.perTerra.push(card);
    this.briscola = card;
    this.phase = 'passo';
    this.order = this.roundFrom(nextSeat(this.dealer));
    this.idx = 0;
    this.choices = Array(N).fill(null);
    this.announce(`Passo! Nuova briscola: ${SUIT_NAME[card.suit]}`, 'info');
    this.say(`Passo n.${this.passi}: esce ${cardLabel(card)}, la briscola ora è ${SUIT_NAME[card.suit]}.`);
    this.auto(PASSO_REVEAL_MS, () => this.askPasso());
  }

  private askPasso() {
    this.pending = { kind: 'bussa', seat: this.order[this.idx], canPasso: this.passi < 2 };
  }

  // --------------------------------------------------------- chi ci va

  private beginCiVa() {
    const b = this.brigante!;
    this.phase = 'chiCiVa';
    this.order = this.roundFrom(nextSeat(b), N - 1);
    this.idx = 0;
    this.pending = { kind: 'ciVa', seat: this.order[0] };
  }

  private onCiVa(seat: number, yes: boolean): string | null {
    if (yes) {
      this.partecipanti.push(seat);
      this.status[seat] = 'ciVa';
      this.bubble(seat, 'Ci vado!');
      this.say(`${this.names[seat]} ci va.`);
    } else {
      this.status[seat] = 'fuori';
      this.bubble(seat, 'Non ci vado');
    }
    this.idx++;
    if (this.idx < this.order.length) {
      this.pending = { kind: 'ciVa', seat: this.order[this.idx] };
    } else if (this.partecipanti.length > 0) {
      this.beginCambio();
    } else {
      this.phase = 'volontario';
      this.idx = 0;
      this.say('Nessuno ci è andato: si chiede chi vuole andarci da solo.');
      this.pending = { kind: 'volontario', seat: this.order[0] };
    }
    return null;
  }

  private onVolontario(seat: number, yes: boolean): string | null {
    if (yes) {
      this.partecipanti = [seat];
      this.status[seat] = 'ciVa';
      this.bubble(seat, 'Ci vado io!');
      this.announce(`${this.names[seat]} ci va da solo!`, 'good');
      this.say(`${this.names[seat]} va da solo contro il brigante.`);
      this.beginCambio();
      return null;
    }
    this.bubble(seat, 'No');
    this.idx++;
    if (this.idx < this.order.length) {
      this.pending = { kind: 'volontario', seat: this.order[this.idx] };
    } else {
      const b = this.brigante!;
      this.outcome = { kind: 'nessunoCiVa', brigante: b };
      this.phase = 'finita';
      this.pending = null;
      this.announce(`Nessuno ci va: ${this.names[b]} prende il piatto`, 'good');
      this.say(`Nessuno è andato contro ${this.names[b]}, che prende il piatto.`);
    }
    return null;
  }

  // ------------------------------------------------------------- cambio

  private beginCambio() {
    const b = this.brigante!;
    this.partecipanti.sort((x, y) => distance(b, x) - distance(b, y));
    for (let s = 0; s < N; s++) {
      if (s !== b && !this.partecipanti.includes(s)) {
        this.folded[s] = this.hands[s];
        this.hands[s] = [];
        this.status[s] = 'fuori';
      }
    }
    this.phase = 'cambio';
    this.order = [b, ...this.partecipanti];
    this.idx = 0;
    this.askCambio();
  }

  private askCambio() {
    const seat = this.order[this.idx];
    this.pending = {
      kind: 'cambio',
      seat,
      mustDiscard: this.hands[seat].length - 4,
      maxReceive: Math.min(4, this.deck.length),
    };
  }

  private onCambio(
    seat: number,
    discard: string[],
    p: Extract<Pending, { kind: 'cambio' }>,
  ): string | null {
    const ids = [...new Set(discard)];
    const hand = this.hands[seat];
    if (!ids.every((id) => hand.some((c) => c.id === id))) return 'Carta non in mano';
    if (ids.length < p.mustDiscard) return 'Devi scartare almeno una carta';
    const receive = ids.length - p.mustDiscard;
    if (receive > this.deck.length) return `Nel mazzo restano solo ${this.deck.length} carte`;
    this.hands[seat] = hand.filter((c) => !ids.includes(c.id));
    for (let k = 0; k < receive; k++) this.hands[seat].push(this.draw());
    this.exchanged[seat] = receive;
    this.bubble(seat, receive === 0 ? 'Servito' : `Cambio ${receive}`);
    this.say(
      receive === 0
        ? `${this.names[seat]} è servito.`
        : `${this.names[seat]} cambia ${receive} ${receive === 1 ? 'carta' : 'carte'}.`,
    );
    this.idx++;
    if (this.idx < this.order.length) this.askCambio();
    else this.auto(600, () => this.beginGioco());
    return null;
  }

  // -------------------------------------------------------------- gioco

  /** Le briscole più forti ancora in gioco che il brigante ha in mano (consecutive). */
  computeTrionfo(): Card[] {
    const b = this.brigante!;
    const trump = this.trump;
    const res: Card[] = [];
    for (const rank of RANKS_BY_POWER) {
      if (this.perTerra.some((c) => c.suit === trump && c.rank === rank)) continue;
      const c = this.hands[b].find((x) => x.suit === trump && x.rank === rank);
      if (!c) break;
      res.push(c);
    }
    return res.length >= 2 ? res : [];
  }

  private beginGioco() {
    this.phase = 'gioco';
    const b = this.brigante!;
    this.leader = b;
    this.trickNo = 0;
    const t = this.computeTrionfo();
    if (t.length === 0) {
      this.askPlay();
      return;
    }
    // Il trionfo si butta da solo: tutte le carte insieme, alla prima mano.
    this.trionfo = t;
    const ids = new Set(t.map((c) => c.id));
    this.hands[b] = this.hands[b].filter((c) => !ids.has(c.id));
    for (const card of t) {
      this.trick.push({ seat: b, card });
      this.played.push(card);
    }
    this.bubble(b, 'Trionfo!');
    this.announce(`Trionfo di ${this.names[b]}!`, 'good');
    this.say(`${this.names[b]} fa il trionfo: ${t.map(cardLabel).join(', ')}.`);
    this.order = this.playOrder().slice(1);
    this.idx = 0;
    this.auto(TRIONFO_REVEAL_MS, () => this.askTrionfo());
  }

  /** Quante carte e quante briscole deve buttare `seat` per rispondere al trionfo. */
  trionfoAnswer(seat: number): { count: number; mustTrump: number } {
    const hand = this.hands[seat];
    const count = Math.min(this.trionfo?.length ?? 0, hand.length);
    const trumps = hand.filter((c) => c.suit === this.trump).length;
    return { count, mustTrump: Math.min(count, trumps) };
  }

  private askTrionfo() {
    const seat = this.order[this.idx];
    this.pending = {
      kind: 'trionfo',
      seat,
      ...this.trionfoAnswer(seat),
      legal: this.hands[seat].map((c) => c.id),
    };
  }

  private onTrionfo(
    seat: number,
    cardIds: string[],
    p: Extract<Pending, { kind: 'trionfo' }>,
  ): string | null {
    const hand = this.hands[seat];
    if (new Set(cardIds).size !== cardIds.length) return 'Carte ripetute';
    if (cardIds.length !== p.count) return `Devi buttare ${p.count} carte`;
    const cards = cardIds.map((id) => hand.find((c) => c.id === id));
    if (cards.some((c) => !c)) return 'Carta non in mano';
    const chosen = cards as Card[];
    const trumps = chosen.filter((c) => c.suit === this.trump);
    if (trumps.length !== p.mustTrump) {
      return `Devi corrispondere: butta ${p.mustTrump} ${p.mustTrump === 1 ? 'briscola' : 'briscole'}`;
    }
    // Prima le briscole (corrispondono alle carte del trionfo), poi le altre.
    const ordered = [...trumps, ...chosen.filter((c) => c.suit !== this.trump)];
    const ids = new Set(cardIds);
    this.hands[seat] = hand.filter((c) => !ids.has(c.id));
    for (const card of ordered) {
      this.trick.push({ seat, card });
      this.played.push(card);
    }
    this.idx++;
    if (this.idx < this.order.length) {
      this.askTrionfo();
    } else {
      this.pending = null;
      this.trickWinnerSeat = this.brigante;
      this.auto(TRICK_PAUSE_MS, () => this.collectTrionfo());
    }
    return null;
  }

  /** Il trionfo vale tante mani quante sono le sue carte, tutte del brigante. */
  private collectTrionfo() {
    const b = this.brigante!;
    const seats = [b, ...this.order];
    const bySeat = new Map(seats.map((s) => [s, this.trick.filter((p) => p.seat === s)]));
    const k = this.trionfo!.length;
    for (let i = 0; i < k; i++) {
      const plays = seats.map((s) => bySeat.get(s)![i]);
      const w = trickWinner(plays, this.trump);
      this.tricks[w]++;
      this.history.push({ plays, winner: w });
      this.lastTrick = { plays, winner: w };
    }
    this.say(`${this.names[b]} prende ${k} mani con il trionfo.`);
    this.trickNo += k;
    this.endTrick(b);
  }

  playOrder(): number[] {
    return this.activeSeats().sort(
      (x, y) => distance(this.leader, x) - distance(this.leader, y),
    );
  }

  legalCards(seat: number): Card[] {
    const hand = this.hands[seat];
    if (this.trick.length === 0) return hand;
    const lead = this.trick[0].card.suit;
    const follow = hand.filter((c) => c.suit === lead);
    return follow.length > 0 ? follow : hand;
  }

  private askPlay() {
    const seat = this.playOrder()[this.trick.length];
    this.pending = {
      kind: 'gioca',
      seat,
      legal: this.legalCards(seat).map((c) => c.id),
    };
  }

  private onGioca(
    seat: number,
    cardId: string,
    p: Extract<Pending, { kind: 'gioca' }>,
  ): string | null {
    if (!p.legal.includes(cardId)) return 'Non puoi giocare questa carta';
    const hand = this.hands[seat];
    const i = hand.findIndex((c) => c.id === cardId);
    const [card] = hand.splice(i, 1);
    this.trick.push({ seat, card });
    this.played.push(card);
    if (this.trick.length === this.activeSeats().length) {
      this.trickWinnerSeat = trickWinner(this.trick, this.trump);
      this.auto(TRICK_PAUSE_MS, () => this.collect());
    } else {
      this.askPlay();
    }
    return null;
  }

  private collect() {
    const w = this.trickWinnerSeat!;
    this.tricks[w]++;
    this.lastTrick = { plays: this.trick, winner: w };
    this.history.push(this.lastTrick);
    this.say(`${this.names[w]} prende la mano (${this.trick.map((p) => cardLabel(p.card)).join(', ')}).`);
    this.trickNo++;
    this.endTrick(w);
  }

  /** Dopo una o più mani raccolte: apre chi ha preso, oppure la giocata finisce. */
  private endTrick(w: number) {
    this.trick = [];
    this.trickWinnerSeat = null;
    this.leader = w;
    if (this.trickNo < 4) {
      this.askPlay();
      return;
    }
    const b = this.brigante!;
    this.outcome = {
      kind: 'giocata',
      brigante: b,
      partecipanti: [...this.partecipanti],
      tricks: [...this.tricks],
    };
    this.phase = 'finita';
    this.pending = null;
    const inBestia = this.activeSeats().filter((s) =>
      s === b ? this.tricks[s] < 2 : this.tricks[s] === 0,
    );
    if (inBestia.length === 0) {
      this.announce('Tutti salvi!', 'info');
    } else {
      this.announce(`In bestia: ${inBestia.map((s) => this.names[s]).join(', ')}!`, 'bad');
    }
  }
}
