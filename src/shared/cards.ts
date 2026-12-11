export const SUITS = ['coppe', 'denari', 'spade', 'bastoni'] as const;
export type Suit = (typeof SUITS)[number];

/** 1 = Asso, 8 = Fante, 9 = Cavallo, 10 = Re */
export type Rank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface Card {
  id: string;
  suit: Suit;
  rank: Rank;
}

export interface Play {
  seat: number;
  card: Card;
}

/** Forza delle carte: Asso > Tre > Re > Cavallo > Fante > 7 > 6 > 5 > 4 > 2 */
export const RANK_POWER: Record<Rank, number> = {
  1: 10, 3: 9, 10: 8, 9: 7, 8: 6, 7: 5, 6: 4, 5: 3, 4: 2, 2: 1,
};

/** Ranghi dal più forte al più debole. */
export const RANKS_BY_POWER: Rank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];

export const RANK_NAME: Record<Rank, string> = {
  1: 'Asso', 2: 'Due', 3: 'Tre', 4: 'Quattro', 5: 'Cinque', 6: 'Sei', 7: 'Sette',
  8: 'Fante', 9: 'Cavallo', 10: 'Re',
};

export const RANK_SHORT: Record<Rank, string> = {
  1: 'A', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: 'F', 9: 'C', 10: 'R',
};

export const SUIT_NAME: Record<Suit, string> = {
  coppe: 'Coppe', denari: 'Denari', spade: 'Spade', bastoni: 'Bastoni',
};

export function cardId(suit: Suit, rank: Rank): string {
  return `${suit}-${rank}`;
}

export function makeDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let r = 1; r <= 10; r++) {
      const rank = r as Rank;
      deck.push({ id: cardId(suit, rank), suit, rank });
    }
  }
  return deck;
}

export function cardFromId(id: string): Card {
  const [suit, r] = id.split('-');
  return { id, suit: suit as Suit, rank: Number(r) as Rank };
}

export function cardLabel(c: Card): string {
  return `${RANK_NAME[c.rank]} di ${c.suit}`;
}

/** Restituisce il posto di chi vince la mano. */
export function trickWinner(plays: Play[], trump: Suit): number {
  let best = plays[0];
  for (const p of plays.slice(1)) {
    if (p.card.suit === best.card.suit) {
      if (RANK_POWER[p.card.rank] > RANK_POWER[best.card.rank]) best = p;
    } else if (p.card.suit === trump) {
      best = p;
    }
  }
  return best.seat;
}

/** Ordina una mano: briscola per prima, poi per seme e forza decrescente. */
export function sortHand(cards: Card[], trump: Suit | null): Card[] {
  const suitOrder = (s: Suit) => (s === trump ? -1 : SUITS.indexOf(s));
  return [...cards].sort(
    (a, b) => suitOrder(a.suit) - suitOrder(b.suit) || RANK_POWER[b.rank] - RANK_POWER[a.rank],
  );
}
