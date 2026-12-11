/**
 * Calcoli sul piatto. Tutti gli importi sono in centesimi (crediti virtuali).
 *
 * Regola "X con Y" (es. "50 con 20"):
 * - Con il piatto base (pulito: all'inizio, dopo una giocata senza bestie o dopo
 *   che il brigante ha preso il piatto) tutti mettono l'entrata X.
 * - Con il piatto non base (dentro ci sono i soldi di una bestia) tutti mettono Y.
 * - Dopo un mischio non si rimette niente.
 * - Bestia del brigante: tutto il piatto giocato + Y.
 *   Bestia di chi ci è andato: metà del piatto giocato + Y.
 * - Si gioca solo la parte del piatto divisibile in 4 mani da 10 centesimi; il resto
 *   resta fuori. Con X a multipli di 10 e Y a multipli di 20 il piatto è sempre un
 *   multiplo di 20, quindi fuori restano al massimo 20 centesimi.
 */

export interface MoneySettings {
  /** X: entrata di ognuno con il piatto base, in centesimi. */
  base: number;
  /** Y: entrata di ognuno con il piatto non base (e quanto aggiunge chi va in bestia). */
  conBestia: number;
}

export const N_PLAYERS = 6;
/** Moneta più piccola: ogni mano vale un multiplo di questa cifra. */
export const UNIT = 10;

export const DEFAULT_MONEY: MoneySettings = { base: 50, conBestia: 20 };

/** Scelte offerte a chi crea il tavolo. */
export const BASE_OPTIONS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 150, 200];
export const CON_BESTIA_OPTIONS = [20, 40, 60, 80, 100, 120, 140, 160, 200];

/**
 * Impostazioni valide oppure null. X a multipli di 10 (6 entrate fanno sempre un
 * multiplo di 20), Y a multipli di 20 (la paga anche chi va in bestia, da solo).
 */
export function parseMoney(raw: unknown): MoneySettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const { base, conBestia } = raw as Record<string, unknown>;
  const ok = (v: unknown, step: number): v is number =>
    Number.isInteger(v) && (v as number) >= step && (v as number) <= 500 && (v as number) % step === 0;
  if (!ok(base, 10) || !ok(conBestia, 20)) return null;
  return { base, conBestia };
}

export function playableOf(pot: number): number {
  return Math.floor(pot / (4 * UNIT)) * 4 * UNIT;
}

/** Quale entrata si mette alla prossima giocata (null = nessuna, dopo un mischio). */
export type Entrata = 'base' | 'conBestia' | null;

export function entrataAmount(e: Entrata, money: MoneySettings): number {
  return e === 'base' ? money.base : e === 'conBestia' ? money.conBestia : 0;
}

export type Outcome =
  | { kind: 'mischio' }
  | { kind: 'nessunoCiVa'; brigante: number }
  | { kind: 'giocata'; brigante: number; partecipanti: number[]; tricks: number[] };

export interface Settlement {
  /** Variazione del saldo di ogni posto (vincite meno bestie). */
  deltas: number[];
  /** Quanto ha vinto ognuno con le mani. */
  won: number[];
  /** Quanto ha pagato ognuno per la bestia (0 se salvo). */
  bestia: number[];
  newPot: number;
  /** Entrata da mettere alla giocata successiva. */
  next: Entrata;
  playable: number;
}

export function settle(outcome: Outcome, pot: number, money: MoneySettings): Settlement {
  const zero = () => Array<number>(N_PLAYERS).fill(0);
  const deltas = zero();
  const won = zero();
  const bestia = zero();
  const playable = playableOf(pot);

  if (outcome.kind === 'mischio') {
    return { deltas, won, bestia, newPot: pot, next: null, playable };
  }

  if (outcome.kind === 'nessunoCiVa') {
    won[outcome.brigante] = playable;
    deltas[outcome.brigante] = playable;
    return { deltas, won, bestia, newPot: pot - playable, next: 'base', playable };
  }

  const perMano = playable / 4;
  let newPot = pot - playable;
  for (let s = 0; s < N_PLAYERS; s++) {
    won[s] = outcome.tricks[s] * perMano;
  }
  if (outcome.tricks[outcome.brigante] < 2) {
    bestia[outcome.brigante] = playable + money.conBestia;
  }
  for (const s of outcome.partecipanti) {
    if (outcome.tricks[s] === 0) bestia[s] = playable / 2 + money.conBestia;
  }
  let anyBestia = false;
  for (let s = 0; s < N_PLAYERS; s++) {
    deltas[s] = won[s] - bestia[s];
    if (bestia[s] > 0) anyBestia = true;
    newPot += bestia[s];
  }
  return { deltas, won, bestia, newPot, next: anyBestia ? 'conBestia' : 'base', playable };
}
