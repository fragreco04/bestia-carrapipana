import type { TableView } from '../shared/protocol';
import type { IconName } from './components/Icons';

/*
 * Le fasi di una giocata, come le vive chi sta al tavolo:
 *
 *   1. Briscola   – il mazziere scopre la briscola e decide se battersela (battere)
 *   2. Bussata    – si danno le carte, ognuno sceglie busso / passo / mischio (distribuzione, passo)
 *   3. Chi ci va  – dopo la bussata, a turno si dice se ci si va (chiCiVa, volontario)
 *   4. Cambio     – chi gioca si cambia le carte
 *   5. Gioco      – quattro mani
 *   6. Conto      – si paga e si incassa (finita)
 *
 * Con "si mischia" si salta da 2 a 6; con "nessuno ci va" da 3 a 6.
 */

export type StepId = 'briscola' | 'bussata' | 'ciVa' | 'cambio' | 'gioco' | 'conto';

export const STEPS: { id: StepId; label: string; icon: IconName }[] = [
  { id: 'briscola', label: 'Briscola', icon: 'cards' },
  { id: 'bussata', label: 'Bussata', icon: 'knock' },
  { id: 'ciVa', label: 'Chi ci va', icon: 'swords' },
  { id: 'cambio', label: 'Cambio', icon: 'swap' },
  { id: 'gioco', label: 'Gioco', icon: 'play' },
  { id: 'conto', label: 'Conto', icon: 'coins' },
];

export type StepState = 'done' | 'current' | 'todo' | 'skipped';

export function currentStep(view: TableView): StepId | null {
  switch (view.phase) {
    case 'attesa':
      return null;
    case 'battere':
      return 'briscola';
    case 'distribuzione':
    case 'passo':
      return 'bussata';
    case 'chiCiVa':
    case 'volontario':
      return 'ciVa';
    case 'cambio':
      return 'cambio';
    case 'gioco':
      return 'gioco';
    case 'finita':
      return 'conto';
  }
}

export function stepStates(view: TableView): Record<StepId, StepState> {
  const cur = currentStep(view);
  const idx = cur ? STEPS.findIndex((s) => s.id === cur) : -1;
  const skipped = new Set<StepId>();
  if (view.phase === 'finita') {
    const k = view.result?.kind;
    if (k === 'mischio') ['ciVa', 'cambio', 'gioco'].forEach((s) => skipped.add(s as StepId));
    if (k === 'nessunoCiVa') ['cambio', 'gioco'].forEach((s) => skipped.add(s as StepId));
  }
  const out = {} as Record<StepId, StepState>;
  STEPS.forEach((s, i) => {
    out[s.id] = skipped.has(s.id) ? 'skipped' : i < idx ? 'done' : i === idx ? 'current' : 'todo';
  });
  return out;
}

/** Dettaglio breve della fase in corso (es. "Mano 2/4", "Passo 1"). */
export function stepDetail(view: TableView): string | null {
  switch (view.phase) {
    case 'gioco':
      if (view.trionfo && view.history.length === 0) return 'Trionfo';
      return `Mano ${Math.min(4, view.history.length + 1)}/4`;
    case 'passo':
      return `Passo ${view.passi}`;
    case 'distribuzione':
      return view.passi > 0 ? `Passo ${view.passi}` : null;
    case 'volontario':
      return 'da solo?';
    default:
      return null;
  }
}

export interface PhaseIntro {
  key: string;
  icon: IconName;
  title: string;
  sub: string;
}

/** Il cartello che annuncia l'inizio di alcune fasi (le altre hanno già il loro avviso dal server). */
export function phaseIntro(view: TableView): PhaseIntro | null {
  const name = (s: number | null) => (s === null ? '' : view.seats[s]?.name ?? '');
  const key = `${view.gameNo}-${view.phase}`;
  switch (view.phase) {
    case 'battere':
      return {
        key,
        icon: 'cards',
        title: `Giocata n. ${view.gameNo}`,
        sub: `Mazziere: ${name(view.dealer)}`,
      };
    case 'cambio': {
      const playing = view.seats.filter((s) => s.status === 'ciVa').length;
      return {
        key,
        icon: 'swap',
        title: 'Cambio carte',
        sub: `${name(view.brigante)} contro ${playing} ${playing === 1 ? 'giocatore' : 'giocatori'}`,
      };
    }
    case 'gioco':
      return { key, icon: 'play', title: 'Si gioca!', sub: `Apre ${name(view.brigante)}` };
    default:
      return null;
  }
}

/** Icona e tono di un fumetto sopra un giocatore ("Busso!", "Passo", …). */
export function bubbleStyle(text: string): { icon: IconName | null; tone: 'yes' | 'no' | 'neutral' } {
  const t = text.toLowerCase();
  if (t.startsWith('busso')) return { icon: 'knock', tone: 'yes' };
  if (t.startsWith('me la batto')) return { icon: 'crown', tone: 'yes' };
  if (t.startsWith('trionfo')) return { icon: 'crown', tone: 'yes' };
  if (t.startsWith('ci vado')) return { icon: 'swords', tone: 'yes' };
  if (t.startsWith('non ci vado') || t === 'no') return { icon: 'close', tone: 'no' };
  if (t.startsWith('passo')) return { icon: 'pass', tone: 'neutral' };
  if (t.startsWith('mischio')) return { icon: 'shuffle', tone: 'neutral' };
  if (t.startsWith('servito')) return { icon: 'check', tone: 'neutral' };
  if (t.startsWith('cambio')) return { icon: 'swap', tone: 'neutral' };
  return { icon: null, tone: 'neutral' };
}

/** Icona di un avviso grande, scelta dal testo. */
export function bannerIcon(text: string, tone: 'info' | 'good' | 'bad'): IconName {
  const t = text.toLowerCase();
  if (t.includes('bestia')) return 'beast';
  if (t.includes('trionfo') || t.includes('batte la briscola')) return 'crown';
  if (t.includes('bussa')) return 'knock';
  if (t.includes('da solo')) return 'swords';
  if (t.includes('mischia')) return 'shuffle';
  if (t.includes('passo')) return 'pass';
  if (t.includes('salvi')) return 'check';
  if (t.includes('prende il piatto')) return 'coins';
  return tone === 'bad' ? 'alert' : tone === 'good' ? 'star' : 'info';
}
