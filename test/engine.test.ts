import { describe, expect, it } from 'vitest';
import { Card, cardFromId, makeDeck, trickWinner } from '../src/shared/cards';
import {
  BASE_OPTIONS,
  CON_BESTIA_OPTIONS,
  entrataAmount,
  parseMoney,
  playableOf,
  settle,
  type Entrata,
  type Outcome,
} from '../src/shared/economics';
import { Game, N, distance } from '../src/server/engine';
import { botDecide, trionfoAnswer } from '../src/server/bots';

const names = ['A', 'B', 'C', 'D', 'E', 'F'];
const c = (id: string) => cardFromId(id);

/** Esegue tutto ciò che è automatico finché serve una decisione. */
function runAuto(g: Game) {
  let guard = 0;
  while (g.pending?.kind === 'auto') {
    g.advance();
    if (++guard > 1000) throw new Error('loop');
  }
}

/** Fa decidere ai bot finché la giocata finisce. */
function playOut(g: Game, override?: (g: Game) => ReturnType<typeof botDecide> | null) {
  let guard = 0;
  while (g.phase !== 'finita') {
    runAuto(g);
    if ((g.phase as string) === 'finita') break;
    const p = g.pending!;
    if (p.kind === 'auto') continue;
    const a = override?.(g) ?? botDecide(g, p);
    const err = g.act(p.seat, a);
    if (err) throw new Error(`${p.kind}: ${err}`);
    if (++guard > 500) throw new Error('troppe azioni');
  }
}

/** Costruisce un mazzo in cui le prime carte pescate sono `top` (in ordine). */
function deckWithTop(top: string[]): Card[] {
  const rest = makeDeck().filter((x) => !top.includes(x.id));
  return [...rest, ...top.map(c).reverse()];
}

describe('carte', () => {
  it('vince la briscola, altrimenti la più alta del seme di uscita', () => {
    expect(
      trickWinner(
        [
          { seat: 0, card: c('denari-1') },
          { seat: 1, card: c('coppe-2') },
          { seat: 2, card: c('denari-3') },
        ],
        'coppe',
      ),
    ).toBe(1);
    expect(
      trickWinner(
        [
          { seat: 0, card: c('denari-10') },
          { seat: 1, card: c('spade-1') },
          { seat: 2, card: c('denari-3') },
        ],
        'coppe',
      ),
    ).toBe(2);
  });
});

describe('piatto', () => {
  const money = { base: 50, conBestia: 20 };

  it('si gioca solo la parte divisibile per 4', () => {
    expect(playableOf(300)).toBe(280);
    expect(playableOf(340)).toBe(320);
  });

  it('esempio completo del regolamento', () => {
    const tricks = [2, 1, 0, 1, 0, 0];
    const st = settle({ kind: 'giocata', brigante: 0, partecipanti: [1, 2, 3], tricks }, 300, money);
    expect(st.won).toEqual([140, 70, 0, 70, 0, 0]);
    expect(st.bestia).toEqual([0, 0, 160, 0, 0, 0]);
    expect(st.newPot).toBe(20 + 160);
    expect(st.next).toBe('conBestia');
  });

  it('il brigante con una sola mano paga tutto il piatto più Y', () => {
    const st = settle(
      { kind: 'giocata', brigante: 0, partecipanti: [1], tricks: [1, 3, 0, 0, 0, 0] },
      300,
      money,
    );
    expect(st.bestia[0]).toBe(300);
    expect(st.deltas[0]).toBe(70 - 300);
  });

  it('se nessuno ci va il brigante prende il piatto giocabile', () => {
    const st = settle({ kind: 'nessunoCiVa', brigante: 3 }, 300, money);
    expect(st.deltas[3]).toBe(280);
    expect(st.newPot).toBe(20);
    expect(st.next).toBe('base');
  });

  it('senza bestie si torna al piatto base, dopo un mischio non si rimette', () => {
    const salvi = settle(
      { kind: 'giocata', brigante: 0, partecipanti: [1], tricks: [3, 1, 0, 0, 0, 0] },
      300,
      money,
    );
    expect(salvi.next).toBe('base');
    expect(settle({ kind: 'mischio' }, 300, money).next).toBeNull();
  });

  it('i soldi si conservano', () => {
    const st = settle(
      { kind: 'giocata', brigante: 2, partecipanti: [3, 4], tricks: [0, 0, 1, 0, 3, 0] },
      460,
      money,
    );
    const sum = st.deltas.reduce((a, b) => a + b, 0);
    expect(460 - st.newPot).toBe(sum);
  });

  it('valida le entrate scelte da chi crea il tavolo', () => {
    expect(parseMoney({ base: 50, conBestia: 20 })).toEqual({ base: 50, conBestia: 20 });
    expect(parseMoney({ base: 50, conBestia: 30 })).toBeNull();
    expect(parseMoney({ base: 55, conBestia: 20 })).toBeNull();
    expect(parseMoney({ base: '50', conBestia: 20 })).toBeNull();
    expect(parseMoney(null)).toBeNull();
  });

  it('con qualsiasi entrata valida fuori restano al massimo 20 centesimi', () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (const base of BASE_OPTIONS) {
      for (const conBestia of CON_BESTIA_OPTIONS) {
        const m = { base, conBestia };
        let pot = 0;
        let next: Entrata = 'base';
        for (let i = 0; i < 300; i++) {
          pot += 6 * entrataAmount(next, m);
          expect(pot - playableOf(pot)).toBeLessThanOrEqual(20);
          const brigante = rnd(6);
          const partecipanti = [0, 1, 2, 3, 4, 5].filter((s) => s !== brigante && rnd(2));
          const tricks = [0, 0, 0, 0, 0, 0];
          const players = [brigante, ...partecipanti];
          for (let t = 0; t < 4; t++) tricks[players[rnd(players.length)]]++;
          const r = rnd(10);
          const outcome: Outcome =
            r === 0
              ? { kind: 'mischio' }
              : partecipanti.length === 0
                ? { kind: 'nessunoCiVa', brigante }
                : { kind: 'giocata', brigante, partecipanti, tricks };
          const st = settle(outcome, pot, m);
          pot = st.newPot;
          next = st.next;
          expect(pot - playableOf(pot)).toBeLessThanOrEqual(20);
        }
      }
    }
  });
});

describe('trionfo', () => {
  function withHand(hand: string[], perTerra: string[], trump = 'spade') {
    const g = new Game(0, names);
    g.brigante = 0;
    g.hands[0] = hand.map(c);
    g.perTerra = perTerra.map(c);
    g.briscola = perTerra.length ? c(perTerra[perTerra.length - 1]) : c(`${trump}-2`);
    return g.computeTrionfo().map((x) => x.id);
  }

  it('asso e tre di briscola', () => {
    expect(withHand(['spade-1', 'spade-3', 'coppe-1', 'denari-2'], ['spade-7'])).toEqual([
      'spade-1',
      'spade-3',
    ]);
  });
  it('asso e re se il tre è per terra', () => {
    expect(withHand(['spade-1', 'spade-10', 'coppe-1', 'denari-2'], ['spade-3'])).toEqual([
      'spade-1',
      'spade-10',
    ]);
  });
  it('asso, tre e cavallo se il re è per terra', () => {
    expect(withHand(['spade-1', 'spade-3', 'spade-9', 'denari-2'], ['spade-10'])).toEqual([
      'spade-1',
      'spade-3',
      'spade-9',
    ]);
  });
  it('asso e re senza il tre per terra non è trionfo', () => {
    expect(withHand(['spade-1', 'spade-10', 'coppe-1', 'denari-2'], ['spade-7'])).toEqual([]);
  });
  it('asso e tre di un altro seme non è trionfo', () => {
    expect(withHand(['coppe-1', 'coppe-3', 'spade-7', 'denari-2'], ['spade-6'])).toEqual([]);
  });
});

describe('flusso della giocata', () => {
  it('se tutti mischiano si ricomincia', () => {
    const g = new Game(0, names);
    g.act(0, { kind: 'battere', yes: false });
    for (let i = 0; i < N; i++) {
      const p = g.pending!;
      expect(p.kind).toBe('bussa');
      g.act((p as { seat: number }).seat, { kind: 'bussa', choice: 'mischio' });
    }
    expect(g.phase).toBe('finita');
    expect(g.outcome).toEqual({ kind: 'mischio' });
  });

  it('basta un passo per girare una nuova briscola, al massimo due volte', () => {
    const g = new Game(0, names);
    g.act(0, { kind: 'battere', yes: false });
    const order: number[] = [];
    for (let i = 0; i < N; i++) {
      const p = g.pending as { seat: number };
      order.push(p.seat);
      g.act(p.seat, { kind: 'bussa', choice: i === 2 ? 'passo' : null });
    }
    expect(order).toEqual([1, 2, 3, 4, 5, 0]);
    runAuto(g);
    expect(g.passi).toBe(1);
    expect(g.perTerra).toHaveLength(2);
    for (let i = 0; i < N; i++) {
      const p = g.pending as { seat: number; canPasso: boolean };
      expect(p.canPasso).toBe(true);
      g.act(p.seat, { kind: 'bussa', choice: 'passo' });
    }
    runAuto(g);
    expect(g.passi).toBe(2);
    for (let i = 0; i < N; i++) {
      const p = g.pending as { seat: number; canPasso: boolean };
      expect(p.canPasso).toBe(false);
      g.act(p.seat, { kind: 'bussa', choice: 'passo' });
    }
    expect(g.outcome).toEqual({ kind: 'mischio' });
  });

  it('chi bussa diventa brigante e gli altri non possono più bussare', () => {
    const g = new Game(0, names);
    g.act(0, { kind: 'battere', yes: false });
    g.act(1, { kind: 'bussa', choice: null });
    g.act(2, { kind: 'bussa', choice: 'busso' });
    expect(g.brigante).toBe(2);
    runAuto(g);
    expect(g.phase).toBe('chiCiVa');
    expect(g.hands.every((h) => h.length === 4)).toBe(true);
    // si chiede a partire da quello dopo il brigante
    expect((g.pending as { seat: number }).seat).toBe(3);
  });

  it('se nessuno ci va si chiede in ordine chi vuole andarci da solo', () => {
    const g = new Game(0, names);
    g.act(0, { kind: 'battere', yes: false });
    g.act(1, { kind: 'bussa', choice: 'busso' });
    runAuto(g);
    for (const s of [2, 3, 4, 5, 0]) g.act(s, { kind: 'ciVa', yes: false });
    expect(g.phase).toBe('volontario');
    expect((g.pending as { seat: number }).seat).toBe(2);
    g.act(2, { kind: 'volontario', yes: false });
    g.act(3, { kind: 'volontario', yes: true });
    expect(g.partecipanti).toEqual([3]);
    expect(g.phase).toBe('cambio');
    expect((g.pending as { seat: number }).seat).toBe(1);
  });

  it('se nessuno ci va nemmeno da solo il brigante prende il piatto', () => {
    const g = new Game(0, names);
    g.act(0, { kind: 'battere', yes: false });
    g.act(1, { kind: 'bussa', choice: 'busso' });
    runAuto(g);
    for (const s of [2, 3, 4, 5, 0]) g.act(s, { kind: 'ciVa', yes: false });
    for (const s of [2, 3, 4, 5, 0]) g.act(s, { kind: 'volontario', yes: false });
    expect(g.outcome).toEqual({ kind: 'nessunoCiVa', brigante: 1 });
  });

  it('il mazziere che si batte la briscola ha 5 carte e ne deve scartare una', () => {
    const g = new Game(3, names);
    const briscola = g.briscola;
    g.act(3, { kind: 'battere', yes: true });
    runAuto(g);
    expect(g.brigante).toBe(3);
    expect(g.hands[3]).toHaveLength(5);
    expect(g.hands[3].map((x) => x.id)).toContain(briscola.id);
    expect(g.perTerra).toHaveLength(0);
    expect(g.phase).toBe('chiCiVa');
    expect((g.pending as { seat: number }).seat).toBe(4);
    g.act(4, { kind: 'ciVa', yes: true });
    for (const s of [5, 0, 1, 2]) g.act(s, { kind: 'ciVa', yes: false });
    const p = g.pending as { kind: string; seat: number; mustDiscard: number };
    expect(p).toMatchObject({ kind: 'cambio', seat: 3, mustDiscard: 1 });
    expect(g.act(3, { kind: 'cambio', discard: [] })).toBeTruthy();
    const two = g.hands[3].slice(0, 2).map((x) => x.id);
    expect(g.act(3, { kind: 'cambio', discard: two })).toBeNull();
    expect(g.hands[3]).toHaveLength(4);
    expect(g.exchanged[3]).toBe(1);
  });

  it('bisogna corrispondere', () => {
    // briscola: bastoni-7. A (mazziere 0) dà a B..F e poi a sé.
    const top = [
      'bastoni-7',
      // B (1)
      'coppe-1', 'coppe-3', 'denari-2', 'spade-2',
      // C (2)
      'coppe-2', 'denari-4', 'denari-5', 'spade-4',
      'denari-6', 'denari-7', 'spade-5', 'spade-6',
      'spade-7', 'bastoni-2', 'bastoni-4', 'bastoni-5',
      'bastoni-6', 'denari-1', 'denari-3', 'spade-1',
      'spade-3', 'coppe-4', 'coppe-5', 'coppe-6',
    ];
    const g = new Game(0, names, { deck: deckWithTop(top) });
    g.act(0, { kind: 'battere', yes: false });
    g.act(1, { kind: 'bussa', choice: 'busso' });
    runAuto(g);
    g.act(2, { kind: 'ciVa', yes: true });
    for (const s of [3, 4, 5, 0]) g.act(s, { kind: 'ciVa', yes: false });
    g.act(1, { kind: 'cambio', discard: [] });
    g.act(2, { kind: 'cambio', discard: [] });
    runAuto(g);
    expect(g.phase).toBe('gioco');
    g.act(1, { kind: 'gioca', card: 'coppe-1' });
    const p = g.pending as { seat: number; legal: string[] };
    expect(p.seat).toBe(2);
    expect(p.legal).toEqual(['coppe-2']);
    expect(g.act(2, { kind: 'gioca', card: 'denari-4' })).toBeTruthy();
  });

  it('il trionfo viene giocato per forza alla prima mano', () => {
    const top = [
      'bastoni-7',
      'bastoni-1', 'bastoni-3', 'denari-2', 'spade-2',
      'coppe-2', 'denari-4', 'denari-5', 'bastoni-4',
      'denari-6', 'denari-7', 'spade-5', 'spade-6',
      'spade-7', 'bastoni-2', 'coppe-7', 'bastoni-5',
      'bastoni-6', 'denari-1', 'denari-3', 'spade-1',
      'spade-3', 'coppe-4', 'coppe-5', 'coppe-6',
    ];
    const g = new Game(0, names, { deck: deckWithTop(top) });
    g.act(0, { kind: 'battere', yes: false });
    g.act(1, { kind: 'bussa', choice: 'busso' });
    runAuto(g);
    g.act(2, { kind: 'ciVa', yes: true });
    for (const s of [3, 4, 5, 0]) g.act(s, { kind: 'ciVa', yes: false });
    g.act(1, { kind: 'cambio', discard: [] });
    g.act(2, { kind: 'cambio', discard: [] });
    runAuto(g);
    // Il trionfo esce da solo: il brigante non deve scegliere niente.
    expect(g.trionfo!.map((x) => x.id)).toEqual(['bastoni-1', 'bastoni-3']);
    expect(g.hands[1].map((x) => x.id)).not.toContain('bastoni-1');
    expect(g.trick.map((x) => x.card.id)).toEqual(['bastoni-1', 'bastoni-3']);
    runAuto(g);
    // C ha una sola briscola: deve buttarla, più una carta a scelta.
    expect(g.pending).toMatchObject({ kind: 'trionfo', seat: 2, count: 2, mustTrump: 1 });
    expect(g.act(2, { kind: 'trionfo', cards: ['denari-4', 'denari-5'] })).toBeTruthy();
    expect(g.act(2, { kind: 'trionfo', cards: ['bastoni-4'] })).toBeTruthy();
    expect(g.act(2, { kind: 'trionfo', cards: ['bastoni-4', 'bastoni-4'] })).toBeTruthy();
    expect(g.act(2, { kind: 'trionfo', cards: ['bastoni-4', 'denari-5'] })).toBeNull();
    runAuto(g);
    // Due mani in un colpo, tutte del brigante, che poi apre la terza.
    expect(g.history).toHaveLength(2);
    expect(g.history.map((t) => t.winner)).toEqual([1, 1]);
    expect(g.history[0].plays.map((x) => x.card.id)).toEqual(['bastoni-1', 'bastoni-4']);
    expect(g.tricks[1]).toBe(2);
    expect(g.pending).toMatchObject({ kind: 'gioca', seat: 1 });
    expect(g.hands[2].map((x) => x.id).sort()).toEqual(['coppe-2', 'denari-4']);
  });

  it('il bot risponde al trionfo con le briscole più deboli e le carte che costano meno', () => {
    const hand = ['bastoni-2', 'bastoni-10', 'denari-1', 'coppe-4'].map(c);
    expect(trionfoAnswer(hand, 'bastoni', 2, 2).map((x) => x.id).sort()).toEqual(['bastoni-10', 'bastoni-2'].sort());
    expect(trionfoAnswer(hand, 'bastoni', 3, 2).map((x) => x.id)).toEqual(['bastoni-2', 'bastoni-10', 'coppe-4']);
  });
});

describe('simulazione con i bot', () => {
  it('migliaia di giocate senza errori e senza perdere carte', () => {
    const outcomes = { mischio: 0, nessunoCiVa: 0, giocata: 0 };
    for (let i = 0; i < 3000; i++) {
      const g = new Game(i % N, names);
      playOut(g);
      outcomes[g.outcome!.kind]++;
      if (g.outcome!.kind === 'giocata') {
        expect(g.tricks.reduce((a, b) => a + b, 0)).toBe(4);
        expect(g.history).toHaveLength(4);
        expect(g.history.map((t) => t.winner).sort()).toEqual(
          g.tricks.flatMap((n, s) => Array(n).fill(s)).sort(),
        );
        expect(g.played).toHaveLength(4 * g.activeSeats().length);
        expect(g.hands.every((h) => h.length === 0)).toBe(true);
      }
      // nessuna carta duplicata
      const seen = [...g.deck, ...g.perTerra, ...g.played, ...g.hands.flat()].map((x) => x.id);
      expect(new Set(seen).size).toBe(seen.length);
    }
    expect(outcomes.giocata).toBeGreaterThan(0);
    expect(outcomes.mischio).toBeGreaterThan(0);
  });

  it('i partecipanti sono in ordine dal brigante', () => {
    for (let i = 0; i < 300; i++) {
      const g = new Game(i % N, names);
      playOut(g);
      if (g.brigante === null) continue;
      const d = g.partecipanti.map((s) => distance(g.brigante!, s));
      expect([...d].sort((a, b) => a - b)).toEqual(d);
    }
  });
});
