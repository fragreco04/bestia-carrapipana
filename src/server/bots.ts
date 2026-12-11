import { Card, RANK_POWER, SUITS, Suit, trickWinner } from '../shared/cards';
import type { ClientAction } from '../shared/protocol';
import type { DecisionPending, Game } from './engine';

/**
 * Bot semplice ma sensato. Usa solo informazioni che un giocatore vero avrebbe:
 * la propria mano, le carte per terra, le carte giocate e la mano in corso.
 */

const TRUMP_VALUE: Record<number, number> = { 1: 3, 3: 2.6, 10: 2, 9: 1.7, 8: 1.5 };

export function handScore(hand: Card[], trump: Suit): number {
  let s = 0;
  for (const c of hand) {
    if (c.suit === trump) s += TRUMP_VALUE[c.rank] ?? 1.1;
    else if (c.rank === 1) s += 1;
    else if (c.rank === 3) s += 0.5;
  }
  return s;
}

const isTrump = (c: Card, trump: Suit) => c.suit === trump;

/** Costo di "sprecare" una carta: le briscole valgono di più. */
function cost(c: Card, trump: Suit): number {
  return RANK_POWER[c.rank] + (isTrump(c, trump) ? 20 : 0);
}

function cheapest(cards: Card[], trump: Suit): Card {
  return [...cards].sort((a, b) => cost(a, trump) - cost(b, trump))[0];
}

/** La briscola più alta che non è ancora uscita (né per terra né giocata). */
function topRemainingTrump(game: Game, trump: Suit): Card | null {
  const gone = new Set([...game.perTerra, ...game.played].map((c) => c.id));
  const ranks = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];
  for (const r of ranks) {
    const id = `${trump}-${r}`;
    if (!gone.has(id)) return { id, suit: trump, rank: r as Card['rank'] };
  }
  return null;
}

export function botDecide(game: Game, p: DecisionPending): ClientAction {
  const seat = p.seat;
  const hand = game.hands[seat];
  const trump = game.trump;

  switch (p.kind) {
    case 'battere':
      return { kind: 'battere', yes: game.briscola.rank === 1 };

    case 'bussa': {
      if (handScore(hand, trump) >= 5) return { kind: 'bussa', choice: 'busso' };
      if (p.canPasso) {
        const best = Math.max(
          ...SUITS.filter((s) => s !== trump).map((s) => handScore(hand, s)),
        );
        if (best >= 5) return { kind: 'bussa', choice: 'passo' };
      }
      return { kind: 'bussa', choice: 'mischio' };
    }

    case 'ciVa': {
      const score = handScore(hand, trump);
      // Con una briscola battuta forte serve un po' più di coraggio.
      const need = game.battuta && game.briscola.rank === 1 ? 2.6 : 2.2;
      return { kind: 'ciVa', yes: score >= need };
    }

    case 'volontario':
      return { kind: 'volontario', yes: handScore(hand, trump) >= 2.6 };

    case 'cambio': {
      const keep = (c: Card) => isTrump(c, trump) || c.rank === 1;
      const sorted = [...hand].sort((a, b) => cost(a, trump) - cost(b, trump));
      const maxDiscard = p.mustDiscard + p.maxReceive;
      const discard: Card[] = [];
      for (const c of sorted) {
        if (discard.length >= maxDiscard) break;
        if (discard.length < p.mustDiscard || !keep(c)) discard.push(c);
      }
      return { kind: 'cambio', discard: discard.map((c) => c.id) };
    }

    case 'gioca': {
      const legal = hand.filter((c) => p.legal.includes(c.id));
      return { kind: 'gioca', card: chooseCard(game, seat, legal, trump).id };
    }

    case 'trionfo':
      return { kind: 'trionfo', cards: trionfoAnswer(hand, trump, p.count, p.mustTrump).map((c) => c.id) };
  }
}

/**
 * Risposta al trionfo: le briscole obbligatorie (se se ne hanno più del necessario,
 * le meno forti), poi le carte che costano meno.
 */
export function trionfoAnswer(hand: Card[], trump: Suit, count: number, mustTrump: number): Card[] {
  const byCost = [...hand].sort((a, b) => cost(a, trump) - cost(b, trump));
  const trumps = byCost.filter((c) => isTrump(c, trump)).slice(0, mustTrump);
  const others = byCost.filter((c) => !isTrump(c, trump)).slice(0, count - trumps.length);
  return [...trumps, ...others];
}

function chooseCard(game: Game, seat: number, legal: Card[], trump: Suit): Card {
  if (legal.length === 1) return legal[0];
  const brigante = game.brigante!;
  const isBrigante = seat === brigante;

  // Apertura della mano
  if (game.trick.length === 0) {
    const top = topRemainingTrump(game, trump);
    const myTop = top && legal.find((c) => c.id === top.id);
    if (isBrigante && myTop) return myTop;
    const aces = legal.filter((c) => c.rank === 1 && !isTrump(c, trump));
    if (aces.length) return aces[0];
    const nonTrump = legal.filter((c) => !isTrump(c, trump));
    return cheapest(nonTrump.length ? nonTrump : legal, trump);
  }

  // Seguire: proviamo a prendere quando serve
  const winnerNow = trickWinner(game.trick, trump);
  const needTrick = isBrigante ? game.tricks[seat] < 2 : game.tricks[seat] === 0;
  const wantWin = isBrigante || winnerNow === brigante || needTrick;
  const winning = legal.filter(
    (c) => trickWinner([...game.trick, { seat, card: c }], trump) === seat,
  );
  if (wantWin && winning.length) return cheapest(winning, trump);
  // Se non posso o non devo prendere, butto la carta che costa meno.
  return cheapest(legal, trump);
}
