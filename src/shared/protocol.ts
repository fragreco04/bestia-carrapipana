import type { Card, Play, Suit } from './cards';
import type { MoneySettings } from './economics';

export type Phase =
  | 'attesa'
  | 'battere'
  | 'distribuzione'
  | 'passo'
  | 'chiCiVa'
  | 'volontario'
  | 'cambio'
  | 'gioco'
  | 'finita';

export type Choice = 'busso' | 'passo' | 'mischio';

export type ClientAction =
  | { kind: 'battere'; yes: boolean }
  | { kind: 'bussa'; choice: Choice | null }
  | { kind: 'ciVa'; yes: boolean }
  | { kind: 'volontario'; yes: boolean }
  | { kind: 'cambio'; discard: string[] }
  | { kind: 'gioca'; card: string }
  /** Risposta al trionfo: tutte le carte insieme. */
  | { kind: 'trionfo'; cards: string[] };

export type PendingKind = ClientAction['kind'];

export interface PendingView {
  kind: PendingKind;
  seat: number;
  deadline: number;
  total: number;
  /** Solo per chi deve decidere. */
  canPasso?: boolean;
  mustDiscard?: number;
  maxReceive?: number;
  legal?: string[];
  /** Risposta al trionfo: quante carte buttare e quante di queste devono essere briscole. */
  count?: number;
  mustTrump?: number;
}

export type SeatStatus = 'brigante' | 'ciVa' | 'fuori' | null;

export interface SeatView {
  seat: number;
  name: string;
  isBot: boolean;
  connected: boolean;
  balance: number;
  isMe: boolean;
  cards: number;
  status: SeatStatus;
  tricks: number;
  exchanged: number | null;
  bubble: { text: string; at: number } | null;
}

export interface ResultLine {
  seat: number;
  name: string;
  role: 'brigante' | 'ciVa' | 'fuori';
  tricks: number;
  won: number;
  bestia: number;
  net: number;
}

export interface ResultView {
  kind: 'mischio' | 'nessunoCiVa' | 'giocata';
  title: string;
  lines: ResultLine[];
  nextAt: number;
}

export interface RankingRow {
  name: string;
  balance: number;
  isBot: boolean;
  online: boolean;
  seated: boolean;
}

export interface TableView {
  now: number;
  /** Codice del tavolo (6 caratteri). */
  room: string;
  you: {
    name: string;
    seat: number | null;
    isHost: boolean;
    balance: number;
    queued: boolean;
  };
  hostName: string | null;
  phase: Phase;
  gameNo: number;
  dealer: number;
  brigante: number | null;
  briscola: Card | null;
  battuta: boolean;
  perTerra: Card[];
  deckCount: number;
  passi: number;
  seats: SeatView[];
  hand: Card[];
  /** Le tue carte se non ci sei andato: solo da guardare. */
  folded: Card[];
  pending: PendingView | null;
  trick: Play[];
  trickWinner: number | null;
  /** Mani già giocate nella giocata in corso. */
  history: { plays: Play[]; winner: number }[];
  trionfo: Card[] | null;
  pot: {
    total: number;
    playable: number;
    perMano: number;
    spiccioli: number;
    bestia: boolean;
  };
  /** Entrate del tavolo: X con il piatto base, Y con la bestia nel piatto. */
  money: MoneySettings;
  result: ResultView | null;
  banner: { text: string; at: number; tone: 'info' | 'good' | 'bad' } | null;
  log: { id: number; text: string }[];
  ranking: RankingRow[];
  canSit: boolean;
}

export interface JoinRequest {
  /** Codice del tavolo in cui entrare (ignorato con `create`). */
  room?: string;
  token?: string;
  name?: string;
  /** Crea un tavolo nuovo e ci entra. */
  create?: boolean;
  /** Entrate del tavolo nuovo (con `create`, o con `restore` se il tavolo va riaperto). */
  money?: MoneySettings;
  /**
   * Rientro automatico (server riavviato o tavolo chiuso perché rimasto vuoto):
   * se il tavolo non esiste più, lo si riapre con lo stesso codice.
   */
  restore?: boolean;
}

export interface JoinResponse {
  ok: boolean;
  token?: string;
  name?: string;
  room?: string;
  error?: string;
  /** Il tavolo richiesto non esiste. */
  notFound?: boolean;
}

/** Codici dei tavoli: 6 caratteri, senza quelli che si confondono (0/O, 1/I/L). */
export const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
const ROOM_RE = new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

/** Normalizza un codice scritto a mano ("abc 234" → "ABC234"); null se non è valido. */
export function parseRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return ROOM_RE.test(code) ? code : null;
}

export interface ChatMessage {
  id: number;
  name: string;
  text: string;
  at: number;
}

/** Una reazione rapida: compare sopra il posto di chi la manda (seat null = spettatore). */
export interface Reaction {
  id: number;
  seat: number | null;
  name: string;
  emoji: string;
}

export const CHAT_MAX = 200;

export const REACTIONS = ['👍', '👏', '😂', '😮', '😡', '😭', '🔥', '🍀', '🤞', '💸'];

export const SUIT_ORDER: Suit[] = ['coppe', 'denari', 'spade', 'bastoni'];
