import { randomInt } from 'node:crypto';
import type { Server } from 'socket.io';
import type { MoneySettings } from '../shared/economics';
import { ROOM_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol';
import { Table } from './table';

/** Limiti contro abusi: tavoli aperti in tutto e tavoli nuovi per indirizzo IP. */
const MAX_ROOMS = 40;
const MAX_NEW_ROOMS_PER_IP = 6;
const NEW_ROOMS_WINDOW_MS = 60 * 60 * 1000;
/** Un tavolo senza nessuno collegato si chiude dopo questo tempo. */
const IDLE_CLOSE_MS = 15 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

export function randomRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)];
  return code;
}

export type CreateResult = { ok: true; table: Table } | { ok: false; error: string };

/** Tutti i tavoli aperti, ciascuno con il suo codice. */
export class Rooms {
  private tables = new Map<string, Table>();
  private creations = new Map<string, number[]>();
  private sweeper: NodeJS.Timeout;

  constructor(private io: Server) {
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    this.sweeper.unref();
  }

  get(code: string): Table | undefined {
    return this.tables.get(code);
  }

  get size() {
    return this.tables.size;
  }

  /**
   * Apre un tavolo nuovo. Con `code` lo si riapre con un codice già dato
   * (rientro dopo un riavvio del server); altrimenti se ne estrae uno libero.
   * `money`: le entrate scelte da chi crea il tavolo.
   */
  create(ip: string, money: MoneySettings, code?: string): CreateResult {
    if (code && this.tables.has(code)) return { ok: true, table: this.tables.get(code)! };
    if (this.tables.size >= MAX_ROOMS) {
      this.sweep();
      if (this.tables.size >= MAX_ROOMS) return { ok: false, error: 'Troppi tavoli aperti: riprova più tardi' };
    }
    const now = Date.now();
    const recent = (this.creations.get(ip) ?? []).filter((t) => now - t < NEW_ROOMS_WINDOW_MS);
    if (recent.length >= MAX_NEW_ROOMS_PER_IP) {
      return { ok: false, error: 'Hai aperto troppi tavoli: riprova più tardi' };
    }
    recent.push(now);
    this.creations.set(ip, recent);

    if (!code) {
      do code = randomRoomCode();
      while (this.tables.has(code));
    }
    const table = new Table(this.io, money, code);
    this.tables.set(code, table);
    console.log(`  Tavolo ${code} aperto, ${money.base} con ${money.conBestia} (tavoli aperti: ${this.tables.size})`);
    return { ok: true, table };
  }

  /** Chiude i tavoli rimasti senza nessuno collegato troppo a lungo. */
  private sweep() {
    const now = Date.now();
    for (const [code, table] of this.tables) {
      if (table.idleFor(now) > IDLE_CLOSE_MS) {
        table.close();
        this.tables.delete(code);
        console.log(`  Tavolo ${code} chiuso: vuoto da più di ${IDLE_CLOSE_MS / 60000} minuti`);
      }
    }
    for (const [ip, times] of this.creations) {
      if (times.every((t) => now - t >= NEW_ROOMS_WINDOW_MS)) this.creations.delete(ip);
    }
  }
}
