import type { Card as CardT, Suit } from '../../shared/cards';
import { cardLabel } from '../../shared/cards';

/*
 * Carte siciliane tradizionali: le immagini sono in public/carte/<seme>-<valore>.jpg
 * (ritagliate dalle scansioni di "Matsoftware" su Wikimedia Commons, CC BY-SA 3.0).
 * Il simbolo SVG del seme si usa solo per le etichette (es. la briscola).
 */

const GOLD = '#f2c14e';
const GOLD_DARK = '#8a5a00';
const RED = '#c0392b';
const RED_DARK = '#5a1408';
const BLUE_DARK = '#16305e';
const GREEN = '#2e7d32';

export const SUIT_COLOR: Record<Suit, string> = {
  coppe: '#b3261e',
  denari: '#b07a00',
  spade: '#1f4e9c',
  bastoni: '#2e6b2f',
};

export function SuitSymbol({ suit }: { suit: Suit }) {
  switch (suit) {
    case 'coppe':
      return (
        <g>
          <path
            d="M-12,-15 C-12,-3 -6,3 -2.5,4 L-2.5,9 C-6,10 -9,12 -10,15 L10,15 C9,12 6,10 2.5,9 L2.5,4 C6,3 12,-3 12,-15 Z"
            fill={RED}
            stroke={RED_DARK}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path d="M-10.6,-8 C-4,-5 4,-5 10.6,-8" fill="none" stroke={GOLD} strokeWidth="2" />
          <ellipse cx="0" cy="-15" rx="12" ry="3.2" fill={GOLD} stroke={RED_DARK} strokeWidth="1.1" />
          <rect x="-4" y="5.4" width="8" height="2.4" rx="1.1" fill={GOLD} stroke={RED_DARK} strokeWidth=".7" />
          <path d="M-10,15 L10,15" stroke={RED_DARK} strokeWidth="1.3" />
        </g>
      );
    case 'denari':
      return (
        <g>
          <circle r="14" fill={GOLD} stroke={GOLD_DARK} strokeWidth="1.3" />
          <circle r="10.6" fill="none" stroke={RED} strokeWidth="1.6" />
          {Array.from({ length: 8 }, (_, i) => (
            <ellipse key={i} cx="0" cy="-6.2" rx="1.9" ry="3.4" fill={GREEN} transform={`rotate(${i * 45})`} />
          ))}
          <circle r="3.2" fill={RED} stroke={GOLD_DARK} strokeWidth=".8" />
        </g>
      );
    case 'spade':
      return (
        <g>
          <path d="M0,-22 L3,-16 L2.4,12 L-2.4,12 L-3,-16 Z" fill="#9dbbe3" stroke={BLUE_DARK} strokeWidth="1" />
          <path d="M0,-17 L0,11" stroke={BLUE_DARK} strokeWidth=".7" />
          <path d="M-9,12 C-6,9.6 6,9.6 9,12 C6,14.6 -6,14.6 -9,12 Z" fill={GOLD} stroke={GOLD_DARK} strokeWidth=".9" />
          <rect x="-1.8" y="14" width="3.6" height="6" fill={RED} stroke={RED_DARK} strokeWidth=".6" />
          <circle cy="21.6" r="2.6" fill={GOLD} stroke={GOLD_DARK} strokeWidth=".8" />
        </g>
      );
    case 'bastoni':
      return (
        <g>
          <path
            d="M-2.2,22 C-3,10 -4.5,-6 -5.5,-14 C-6,-20 -2,-23 0,-23 C2,-23 6,-20 5.5,-14 C4.5,-6 3,10 2.2,22 Z"
            fill="#d9a441"
            stroke="#6b4310"
            strokeWidth="1.1"
          />
          <path d="M4,-2 C9,-6 12,-3 11,0 C8,0.4 6,0 4,-2 Z" fill={GREEN} />
          <path d="M-4.3,-8 C-9,-12 -12,-9 -11,-6 C-8,-5.6 -6,-6 -4.3,-8 Z" fill={GREEN} />
          <circle cx="-4.3" cy="-8" r="1.5" fill="#6b4310" />
          <circle cx="4" cy="-2" r="1.4" fill="#6b4310" />
          <circle cx="-3.3" cy="6" r="1.3" fill="#6b4310" />
          <rect x="-2.8" y="15" width="5.6" height="2.2" fill={RED} />
        </g>
      );
  }
}

export const cardImage = (id: string) => `/carte/${id}.jpg`;

/** Carica in anticipo tutte le immagini, così le carte non "lampeggiano" alla prima uscita. */
export function preloadCards() {
  for (const suit of ['coppe', 'denari', 'spade', 'bastoni']) {
    for (let r = 1; r <= 10; r++) {
      const img = new Image();
      img.src = cardImage(`${suit}-${r}`);
    }
  }
}

interface CardProps {
  card?: CardT | null;
  back?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onClick?: () => void;
  title?: string;
}

export function Card({ card, back, className = '', style, onClick, title }: CardProps) {
  if (back || !card) {
    return <div className={`card card-back ${className}`} style={style} onClick={onClick} />;
  }
  return (
    <div
      className={`card ${className}`}
      style={style}
      onClick={onClick}
      title={title}
      role={onClick ? 'button' : undefined}
    >
      <img className="card-img" src={cardImage(card.id)} alt={cardLabel(card)} draggable={false} />
    </div>
  );
}
