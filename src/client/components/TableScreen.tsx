import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SUIT_NAME, cardLabel, sortHand } from '../../shared/cards';
import { CHAT_MAX, REACTIONS } from '../../shared/protocol';
import type { ChatMessage, PendingView, Reaction, SeatView, TableView } from '../../shared/protocol';
import {
  DIRS,
  canNativeShare,
  copyText,
  euro,
  isTouch,
  nativeShare,
  playTurnChime,
  relPos,
  roomLink,
  send,
  sound,
  vibrate,
  whatsappLink,
} from '../lib';
import {
  STEPS,
  bannerIcon,
  bubbleStyle,
  currentStep,
  phaseIntro,
  stepDetail,
  stepStates,
  type PhaseIntro,
} from '../phases';
import { Card, SUIT_COLOR, SuitSymbol } from './Card';
import { Icon, type IconName } from './Icons';

interface Props {
  view: TableView;
  offset: number;
  connected: boolean;
  chat: ChatMessage[];
  previews: ChatMessage[];
  reactions: Reaction[];
}

type PanelName = 'chat' | 'mani' | 'log' | 'rank';

export function TableScreen({ view, offset, connected, chat, previews, reactions }: Props) {
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const lastChatId = chat.length ? chat[chat.length - 1].id : 0;
  const [seenChatId, setSeenChatId] = useState(lastChatId);
  useEffect(() => {
    if (panel === 'chat') setSeenChatId(lastChatId);
  }, [panel, lastChatId]);
  const chatUnread =
    panel === 'chat' ? 0 : chat.filter((m) => m.id > seenChatId && m.name !== view.you.name).length;
  const toggle = (name: PanelName) => setPanel((x) => (x === name ? null : name));
  const lastLogId = view.log.length ? view.log[view.log.length - 1].id : 0;
  const [seenLogId, setSeenLogId] = useState(lastLogId);
  useEffect(() => {
    if (panel === 'log') setSeenLogId(lastLogId);
  }, [panel, lastLogId]);
  const unread = panel === 'log' ? 0 : view.log.filter((l) => l.id > seenLogId).length;
  const [selected, setSelected] = useState<string[]>([]);
  const my = view.you.seat;
  const p = view.pending;
  const mine = p && my !== null && p.seat === my ? p : null;
  const pendingKey = p ? `${p.kind}-${p.seat}-${p.deadline}` : 'none';

  // A ogni nuova decisione si riparte da zero; per il trionfo le briscole obbligatorie sono già scelte.
  useEffect(() => {
    setSelected(mine?.kind === 'trionfo' ? trionfoForced(view, mine) : []);
  }, [pendingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- avviso quando tocca a te: suono, vibrazione, scritta sul tavolo e titolo della scheda
  const [soundOn, setSoundOn] = useState(sound.enabled);
  const myTurnKey = mine ? `${mine.kind}-${mine.deadline}` : null;
  const [turnAlert, setTurnAlert] = useState<string | null>(null);
  useEffect(() => {
    if (!myTurnKey) return;
    setTurnAlert(myTurnKey);
    playTurnChime();
    vibrate();
    const t = window.setTimeout(() => setTurnAlert((k) => (k === myTurnKey ? null : k)), 1600);
    return () => window.clearTimeout(t);
  }, [myTurnKey]);
  useEffect(() => {
    if (!mine) return;
    const base = document.title;
    let on = true;
    document.title = '🔔 Tocca a te! · La Bestia';
    // Se la scheda è in secondo piano, il titolo lampeggia per farsi notare.
    const t = window.setInterval(() => {
      on = !on || !document.hidden;
      document.title = on ? '🔔 Tocca a te! · La Bestia' : base;
    }, 1000);
    return () => {
      window.clearInterval(t);
      document.title = base;
    };
  }, [!!mine]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- cartello all'inizio di alcune fasi (nuova giocata, cambio, gioco)
  const intro = phaseIntro(view);
  const [shownIntro, setShownIntro] = useState<PhaseIntro | null>(null);
  const introTimer = useRef<number>();
  useEffect(() => {
    if (!intro) return;
    // Se c'è già un avviso del server o tocca a te, il cartello non serve.
    const bannerFresh = view.banner && view.now - view.banner.at < 1800;
    if (bannerFresh || mine) return;
    setShownIntro(intro);
    window.clearTimeout(introTimer.current);
    introTimer.current = window.setTimeout(() => setShownIntro(null), 1900);
  }, [intro?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(introTimer.current), []);
  // Appena tocca a te, il cartello lascia il posto all'avviso.
  useEffect(() => {
    if (mine) setShownIntro(null);
  }, [!!mine]); // eslint-disable-line react-hooks/exhaustive-deps

  function onCard(id: string) {
    if (!mine) return;
    if (mine.kind === 'gioca') {
      if (!mine.legal?.includes(id)) return;
      if (!isTouch() || selected[0] === id) {
        send.action({ kind: 'gioca', card: id });
        setSelected([]);
      } else {
        setSelected([id]);
      }
    } else if (mine.kind === 'trionfo') {
      if (trionfoForced(view, mine).includes(id)) return;
      setSelected((sel) =>
        sel.includes(id) ? sel.filter((x) => x !== id) : canPick(view, mine, sel, id) ? [...sel, id] : sel,
      );
    } else if (mine.kind === 'cambio') {
      const max = (mine.mustDiscard ?? 0) + (mine.maxReceive ?? 0);
      setSelected((sel) =>
        sel.includes(id) ? sel.filter((x) => x !== id) : sel.length < max ? [...sel, id] : sel,
      );
    }
  }

  function leave() {
    const msg = view.pot.bestia
      ? 'Nel piatto ci sono ancora soldi delle bestie: per regola non si dovrebbe lasciare il tavolo.\nVuoi uscire comunque? Al tuo posto giocherà un bot.'
      : 'Vuoi lasciare il tavolo? Al tuo posto giocherà un bot.';
    if (window.confirm(msg)) send.leave();
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <Icon name="beast" />
          </span>
          La Bestia
        </div>
        <div className={`pot ${view.pot.bestia ? 'has-bestia' : ''}`} title="Piatto">
          <span className="pot-coin" />
          <div className="pot-text">
            <strong key={view.pot.total} className="pot-amount">
              {euro(view.pot.total)}
            </strong>
            <span className="pot-sub">
              {euro(view.pot.perMano)} a mano
              {view.pot.spiccioli > 0 && ` · ${euro(view.pot.spiccioli)} fuori`}
            </span>
          </div>
          {view.pot.bestia && (
            <span className="pot-bestia" title="Nel piatto ci sono soldi di una bestia">
              <Icon name="beast" />
              <span>bestia</span>
            </span>
          )}
        </div>
        <PhaseTrack view={view} />
        <div className="top-actions">
          {!connected && (
            <span className="offline">
              <Icon name="wifiOff" /> <span className="hide-xs">Riconnessione…</span>
            </span>
          )}
          <button
            className={`btn btn-ghost btn-invite ${inviteOpen ? 'on' : ''}`}
            onClick={() => setInviteOpen(true)}
            title={`Tavolo ${view.room}: invita amici`}
            aria-label={`Invita amici al tavolo ${view.room}`}
          >
            <Icon name="share" />
            <span className="btn-label room-code-sm">{view.room}</span>
          </button>
          <button
            className="btn btn-ghost btn-icon"
            title={soundOn ? 'Disattiva il suono' : 'Attiva il suono'}
            aria-label={soundOn ? 'Disattiva il suono' : 'Attiva il suono'}
            onClick={() => {
              sound.set(!soundOn);
              setSoundOn(!soundOn);
            }}
          >
            <Icon name={soundOn ? 'bell' : 'bellOff'} />
          </button>
          <div className={`me-bal ${view.you.balance < 0 ? 'neg' : ''}`} title="Il tuo saldo">
            <span>{view.you.name}</span>
            <strong>{euro(view.you.balance)}</strong>
          </div>
          <button
            className={`btn btn-ghost show-narrow ${panel ? 'on' : ''}`}
            onClick={() => setPanel((x) => (x ? null : chatUnread > 0 ? 'chat' : 'mani'))}
            aria-label="Menu"
          >
            <Icon name="menu" />
            <span className="btn-label">Menu</span>
            {chatUnread > 0 ? (
              <span className="side-badge badge-chat">{badge(chatUnread)}</span>
            ) : (
              unread > 0 && <span className="side-badge">{badge(unread)}</span>
            )}
          </button>
          <button
            className={`btn btn-ghost hide-narrow ${panel === 'chat' ? 'on' : ''}`}
            onClick={() => toggle('chat')}
          >
            <Icon name="chat" />
            Chat
            {chatUnread > 0 && <span className="side-badge badge-chat">{badge(chatUnread)}</span>}
          </button>
          <button
            className={`btn btn-ghost hide-narrow ${panel === 'rank' ? 'on' : ''}`}
            onClick={() => toggle('rank')}
          >
            <Icon name="trophy" />
            Classifica
          </button>
          <button
            className={`btn btn-ghost hide-narrow ${panel === 'log' ? 'on' : ''}`}
            onClick={() => toggle('log')}
          >
            <Icon name="list" />
            Registro
            {unread > 0 && <span className="side-badge">{badge(unread)}</span>}
          </button>
          {my !== null && (
            <button className="btn btn-ghost btn-exit" onClick={leave} title="Lascia il tavolo" aria-label="Esci">
              <Icon name="exit" />
              <span className="btn-label">Esci</span>
            </button>
          )}
        </div>
      </header>

      <div className="main">
        <div className="felt-wrap">
          <div className={`felt ${mine ? 'my-turn' : ''} phase-${view.phase}`}>
            <div className="felt-ring" />
            <div className="felt-logo" aria-hidden>
              La Bestia
            </div>
            {view.seats.map((s) => (
              <SeatBox
                key={s.seat}
                s={s}
                rel={relPos(s.seat, my)}
                view={view}
                offset={offset}
                reaction={reactions.filter((r) => r.seat === s.seat).at(-1) ?? null}
              />
            ))}
            <SpectatorReactions reactions={reactions.filter((r) => r.seat === null)} />
            <CenterInfo view={view} />
            <TrickArea view={view} />
            {view.phase === 'attesa' && <Lobby view={view} onInvite={() => setInviteOpen(true)} />}
            {view.result && <Results view={view} offset={offset} />}
            {/* A fine giocata il pannello dei risultati dice già tutto: niente avviso sopra. */}
            {!view.result && <Banner view={view} />}
            {shownIntro && !view.result && (
              <div key={shownIntro.key} className="phase-intro" role="status">
                <span className="pi-icon">
                  <Icon name={shownIntro.icon} />
                </span>
                <strong>{shownIntro.title}</strong>
                <span className="pi-sub">{shownIntro.sub}</span>
              </div>
            )}
            {turnAlert && (
              <div key={turnAlert} className="turn-alert" role="status">
                <span>
                  <Icon name="bell" />
                  Tocca a te!
                </span>
              </div>
            )}
          </div>
        </div>
        {panel !== 'chat' && (
          <ChatPreviews
            items={previews.filter((m) => m.name !== view.you.name)}
            onOpen={() => setPanel('chat')}
          />
        )}
        <ReactionPicker />
        <aside className="history-float" aria-label="Mani della giocata">
          <h3>
            <Icon name="cards" />
            Mani della giocata
          </h3>
          <TrickHistory view={view} />
        </aside>
        <aside className={`side ${panel ? 'open' : ''}`}>
          <div className="side-head">
            <SideTab on={panel === 'chat'} icon="chat" label="Chat" onClick={() => setPanel('chat')}>
              {chatUnread > 0 && <span className="side-badge badge-chat">{badge(chatUnread)}</span>}
            </SideTab>
            <SideTab on={panel === 'mani'} icon="cards" label="Mani" onClick={() => setPanel('mani')} />
            <SideTab on={panel === 'log'} icon="list" label="Registro" onClick={() => setPanel('log')} />
            <SideTab on={panel === 'rank'} icon="trophy" label="Classifica" onClick={() => setPanel('rank')} />
            <button className="side-close" onClick={() => setPanel(null)} aria-label="Chiudi">
              <Icon name="close" />
            </button>
          </div>
          {panel === 'chat' ? (
            <Chat chat={chat} me={view.you.name} open={panel === 'chat'} />
          ) : panel === 'rank' ? (
            <Ranking view={view} />
          ) : panel === 'mani' ? (
            <div className="side-scroll">
              <TrickHistory view={view} />
            </div>
          ) : (
            <Log view={view} />
          )}
        </aside>
        {panel && <div className="side-scrim" onClick={() => setPanel(null)} />}
      </div>
      {inviteOpen && <InviteDialog room={view.room} onClose={() => setInviteOpen(false)} />}

      <div className={`bottom ${mine ? 'is-mine' : ''}`}>
        <ActionBar view={view} mine={mine} offset={offset} selected={selected} />
        <Hand view={view} mine={mine} selected={selected} onCard={onCard} />
      </div>
    </div>
  );
}

const badge = (n: number) => (n > 9 ? '9+' : String(n));

// ----------------------------------------------------- risposta al trionfo

const isTrumpId = (view: TableView, id: string) => !!view.briscola && id.startsWith(`${view.briscola.suit}-`);

/** Le briscole che si devono buttare per forza: tutte, se non sono più delle carte richieste. */
function trionfoForced(view: TableView, p: PendingView): string[] {
  const trumps = view.hand.filter((c) => isTrumpId(view, c.id)).map((c) => c.id);
  return trumps.length <= (p.count ?? 0) ? trumps : [];
}

/** Si può aggiungere `id` alla risposta senza rendere impossibile corrispondere? */
function canPick(view: TableView, p: PendingView, sel: string[], id: string): boolean {
  const count = p.count ?? 0;
  const must = p.mustTrump ?? 0;
  if (sel.length >= count) return false;
  const trumpsSel = sel.filter((x) => isTrumpId(view, x)).length;
  if (isTrumpId(view, id)) return trumpsSel < must;
  return count - sel.length > must - trumpsSel;
}

function trionfoValid(view: TableView, p: PendingView, sel: string[]): boolean {
  return sel.length === p.count && sel.filter((x) => isTrumpId(view, x)).length === p.mustTrump;
}

function SideTab(props: {
  on: boolean;
  icon: IconName;
  label: string;
  onClick: () => void;
  children?: React.ReactNode;
}) {
  return (
    <button className={`tab ${props.on ? 'on' : ''}`} onClick={props.onClick} title={props.label}>
      <Icon name={props.icon} />
      <span className="tab-label">{props.label}</span>
      {props.children}
    </button>
  );
}

// -------------------------------------------------------------- fasi

/** Le sei fasi della giocata: completa sugli schermi larghi, compatta altrove. */
function PhaseTrack({ view }: { view: TableView }) {
  const cur = currentStep(view);
  if (!cur) {
    return (
      <div className="phase-track is-idle">
        <span className="pt-idle">
          <Icon name="clock" />
          {view.you.seat === null ? 'Stai guardando' : 'In attesa'}
        </span>
      </div>
    );
  }
  const states = stepStates(view);
  const detail = stepDetail(view);
  const curStep = STEPS.find((s) => s.id === cur)!;
  return (
    <div className="phase-track" aria-label={`Fase: ${curStep.label}`}>
      <ol className="pt-full">
        {STEPS.map((s) => (
          <li key={s.id} className={`pt-step is-${states[s.id]}`} title={s.label}>
            <span className="pt-dot">
              <Icon name={states[s.id] === 'done' ? 'check' : s.icon} />
            </span>
            <span className="pt-label">
              {s.label}
              {s.id === cur && detail && <small key={detail}>{detail}</small>}
            </span>
          </li>
        ))}
      </ol>
      <div className="pt-mini">
        <span className="pt-mini-dots">
          {STEPS.map((s) => (
            <i key={s.id} className={`is-${states[s.id]}`} />
          ))}
        </span>
        <span key={cur} className="pt-mini-label">
          <b>{curStep.label}</b>
          {detail && <small>{detail.replace('Mano ', '')}</small>}
        </span>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- seats

function useBalanceDelta(name: string, balance: number) {
  const prev = useRef({ name, balance });
  const [delta, setDelta] = useState<{ v: number; k: number } | null>(null);
  useEffect(() => {
    const was = prev.current;
    prev.current = { name, balance };
    // Un nuovo giocatore al posto di un bot non è una vincita.
    if (was.name !== name || was.balance === balance) return;
    setDelta({ v: balance - was.balance, k: Date.now() });
    const t = window.setTimeout(() => setDelta(null), 2800);
    return () => window.clearTimeout(t);
  }, [name, balance]);
  return delta;
}

function SeatBox({
  s,
  rel,
  view,
  offset,
  reaction,
}: {
  s: SeatView;
  rel: number;
  view: TableView;
  offset: number;
  reaction: Reaction | null;
}) {
  const active = view.pending?.seat === s.seat;
  const isDealer = view.phase !== 'attesa' && view.dealer === s.seat;
  const showBubble = s.bubble && view.now - s.bubble.at < 2600;
  const delta = useBalanceDelta(s.name, s.balance);
  const role =
    s.status === 'brigante'
      ? { label: 'Brigante', icon: 'crown' as const }
      : s.status === 'ciVa'
        ? { label: 'Ci va', icon: 'swords' as const }
        : s.status === 'fuori'
          ? { label: 'Fuori', icon: 'minus' as const }
          : null;
  const bubble = showBubble ? bubbleStyle(s.bubble!.text) : null;
  return (
    <div
      className={[
        'seat',
        `pos-${rel}`,
        active ? 'is-active' : '',
        s.status === 'fuori' ? 'is-out' : '',
        s.status ? `st-${s.status}` : '',
        s.isMe ? 'is-me' : '',
      ].join(' ')}
    >
      <div className="seat-plate">
        <div className="avatar-wrap">
          <div className={`avatar ${s.status === 'brigante' ? 'av-brigante' : ''} ${s.isBot ? 'av-bot' : ''}`}>
            {s.isBot ? <Icon name="bot" /> : s.name.slice(0, 1).toUpperCase()}
          </div>
          {active && view.pending && <TimerRing key={view.pending.deadline} p={view.pending} offset={offset} />}
          {isDealer && (
            <span className="chip chip-dealer" title="Mazziere">
              <Icon name="cards" />
            </span>
          )}
          {!s.connected && (
            <span className="chip chip-off" title="Disconnesso: gioca il bot">
              <Icon name="wifiOff" />
            </span>
          )}
          {reaction && (
            <span key={reaction.id} className="reaction" aria-label={`${reaction.name}: ${reaction.emoji}`}>
              {reaction.emoji}
            </span>
          )}
        </div>
        <div className="seat-info">
          <div className="seat-name">
            {s.name}
            {s.isBot && <span className="bot-tag">bot</span>}
          </div>
          <div className={`seat-bal ${s.balance < 0 ? 'neg' : ''}`}>{euro(s.balance)}</div>
        </div>
        {delta && (
          <span key={delta.k} className={`bal-delta ${delta.v < 0 ? 'down' : 'up'}`}>
            {euro(delta.v, true)}
          </span>
        )}
      </div>
      <div className="seat-extra">
        {role && (
          <div className={`role role-${s.status}`}>
            <Icon name={role.icon} />
            {role.label}
          </div>
        )}
        {!s.isMe && s.cards > 0 && (
          <div className="mini-hand">
            {Array.from({ length: s.cards }, (_, i) => (
              <span key={i} className="mini-card" style={{ '--i': i } as React.CSSProperties} />
            ))}
          </div>
        )}
        {s.tricks > 0 && (
          <div className="tricks" title={`${s.tricks} ${s.tricks === 1 ? 'mano' : 'mani'}`}>
            {Array.from({ length: s.tricks }, (_, i) => (
              <span key={i} className="trick-dot" />
            ))}
          </div>
        )}
      </div>
      {bubble && (
        <div key={s.bubble!.at} className={`bubble tone-${bubble.tone}`}>
          {bubble.icon && <Icon name={bubble.icon} />}
          {s.bubble!.text}
        </div>
      )}
    </div>
  );
}

function TimerRing({ p, offset }: { p: PendingView; offset: number }) {
  const [init] = useState(() => {
    const remaining = Math.max(0, p.deadline - (Date.now() + offset));
    return { remaining, frac: p.total ? Math.min(1, remaining / p.total) : 0 };
  });
  const C = 113.1;
  return (
    <svg className="ring" viewBox="0 0 40 40">
      <circle className="ring-track" cx="20" cy="20" r="18" />
      <circle
        className="ring-arc"
        data-end={p.deadline - offset}
        cx="20"
        cy="20"
        r="18"
        style={{
          strokeDasharray: C,
          strokeDashoffset: C * (1 - init.frac),
          animationDuration: `${init.remaining}ms`,
        }}
      />
    </svg>
  );
}

function TimerBar({ p, offset }: { p: PendingView; offset: number }) {
  const [init] = useState(() => {
    const remaining = Math.max(0, p.deadline - (Date.now() + offset));
    return { remaining, frac: p.total ? Math.min(1, remaining / p.total) : 0 };
  });
  // Accanto alla barra si mostrano anche i secondi che restano.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((p.deadline - (Date.now() + offset)) / 1000));
  return (
    <div className={`timer-row ${left <= 5 ? 'urgent' : ''}`}>
      <div className="timer-bar">
        <div
          className="timer-fill"
          data-end={p.deadline - offset}
          style={{ width: `${init.frac * 100}%`, animationDuration: `${init.remaining}ms` }}
        />
      </div>
      <span className="timer-left">
        <Icon name="clock" />
        {left}s
      </span>
    </div>
  );
}

// ------------------------------------------------------------------- center

function CenterInfo({ view }: { view: TableView }) {
  if (view.phase === 'attesa') return null;
  const b = view.briscola;
  const brig = view.brigante !== null ? view.seats[view.brigante].name : null;
  return (
    <div className="center-info">
      <div className="center-row">
        <div className="deck-stack" title={`${view.deckCount} carte nel mazzo`}>
          {view.deckCount > 2 && <Card back className="deck-card d3" />}
          {view.deckCount > 1 && <Card back className="deck-card d2" />}
          {view.deckCount > 0 && <Card back className="deck-card" />}
          <span key={view.deckCount} className="deck-count">
            {view.deckCount}
          </span>
        </div>
        <div className="per-terra">
          {view.perTerra.map((c, i) => (
            <Card
              key={c.id}
              card={c}
              className={`pt-card ${i === view.perTerra.length - 1 ? 'is-current' : 'is-old'}`}
              title={cardLabel(c)}
            />
          ))}
          {view.battuta && b && (
            <div className="battuta">
              <Card card={b} className="pt-card is-current" title={cardLabel(b)} />
              <span>battuta</span>
            </div>
          )}
        </div>
      </div>
      {b && (
        <div key={b.suit} className="briscola-label" style={{ '--suit': SUIT_COLOR[b.suit] } as React.CSSProperties}>
          <svg viewBox="-16 -24 32 48" className="briscola-icon">
            <SuitSymbol suit={b.suit} />
          </svg>
          <span>
            <small>Briscola</small>
            <b>{SUIT_NAME[b.suit]}</b>
          </span>
          {brig && (
            <span className="brig-chip" title="Brigante">
              <Icon name="crown" />
              {brig}
            </span>
          )}
        </div>
      )}
      {view.trionfo && view.phase === 'gioco' && (
        <div className="trionfo-strip">
          <span>
            <Icon name="crown" />
            Trionfo
          </span>
          {view.trionfo.map((c) => (
            <Card key={c.id} card={c} className="tr-card" />
          ))}
        </div>
      )}
    </div>
  );
}

function TrickArea({ view }: { view: TableView }) {
  const my = view.you.seat;
  const winnerRel = view.trickWinner !== null ? relPos(view.trickWinner, my) : null;
  return (
    <div className="trick">
      {view.trick.map((p, i) => {
        const r = relPos(p.seat, my);
        // Nel trionfo uno stesso giocatore butta più carte: si aprono a ventaglio.
        const same = view.trick.filter((q) => q.seat === p.seat);
        const j = same.indexOf(p);
        const x = DIRS[r][0] + (j - (same.length - 1) / 2) * 0.34;
        const y = DIRS[r][1];
        const style: Record<string, string | number> = { '--x': x, '--y': y, zIndex: i + 1 };
        if (winnerRel !== null) {
          style['--wx'] = DIRS[winnerRel][0] * 3.4;
          style['--wy'] = DIRS[winnerRel][1] * 3.4;
        }
        return (
          <Card
            key={p.card.id}
            card={p.card}
            className={`trick-card ${winnerRel !== null ? 'collect' : ''} ${
              view.trickWinner === p.seat ? 'winner' : ''
            } ${i === 0 ? 'lead' : ''}`}
            style={style as React.CSSProperties}
          />
        );
      })}
      {view.trickWinner !== null && (
        <div key={view.history.length} className="trick-win-label">
          <Icon name="star" />
          {view.seats[view.trickWinner].name}
        </div>
      )}
    </div>
  );
}

function Banner({ view }: { view: TableView }) {
  const b = view.banner;
  if (!b || view.now - b.at > 2200) return null;
  return (
    <div key={b.at} className={`banner tone-${b.tone}`}>
      <span className="banner-box">
        <span className="banner-icon">
          <Icon name={bannerIcon(b.text, b.tone)} />
        </span>
        <span className="banner-text">{b.text}</span>
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ panels

function InviteDialog({ room, onClose }: { room: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'link' | 'code' | null>(null);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number>();
  const link = roomLink(room);
  const native = canNativeShare();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer.current);
    };
  }, [onClose]);

  async function copy(what: 'link' | 'code') {
    const ok = await copyText(what === 'link' ? link : room);
    setFailed(!ok);
    setCopied(ok ? what : null);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2000);
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="panel invite"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="panel-close" onClick={onClose} aria-label="Chiudi">
          <Icon name="close" />
        </button>
        <div className="panel-badge">
          <Icon name="share" />
        </div>
        <h2 id="invite-title">Invita al tavolo</h2>
        <p className="muted">Manda il link: chi lo apre entra direttamente. Oppure detta il codice.</p>
        <button className="room-code room-code-lg" onClick={() => copy('code')} title="Copia il codice">
          {room}
          <span className="room-code-hint">{copied === 'code' ? 'copiato!' : 'tocca per copiare'}</span>
        </button>
        <div className="invite-link" title={link}>
          {link}
        </div>
        <div className="invite-actions">
          {native && (
            <button className="btn btn-primary" onClick={() => void nativeShare(room)}>
              <Icon name="share" />
              Condividi
            </button>
          )}
          <button className={`btn ${native ? 'btn-plain' : 'btn-primary'}`} onClick={() => copy('link')}>
            <Icon name={copied === 'link' ? 'check' : 'copy'} />
            {copied === 'link' ? 'Copiato!' : 'Copia link'}
          </button>
          <a className="btn btn-plain" href={whatsappLink(room)} target="_blank" rel="noopener noreferrer">
            <Icon name="chat" />
            WhatsApp
          </a>
        </div>
        {failed && <p className="muted">Non riesco a copiare: tieni premuto sul link e copialo a mano.</p>}
      </div>
    </div>
  );
}

function Lobby({ view, onInvite }: { view: TableView; onInvite: () => void }) {
  const humans = view.seats.filter((s) => !s.isBot).length;
  return (
    <div className="panel lobby">
      <div className="panel-badge">
        <Icon name="cards" />
      </div>
      <h2>Tavolo in attesa</h2>
      <p className="muted">
        {humans} {humans === 1 ? 'giocatore seduto' : 'giocatori seduti'} · i posti liberi li prendono i bot
      </p>
      <div className="lobby-invite">
        <div className="lobby-invite-code">
          <span>Codice del tavolo</span>
          <strong className="room-code">{view.room}</strong>
        </div>
        <button className="btn btn-plain" onClick={onInvite}>
          <Icon name="share" />
          Invita amici
        </button>
      </div>
      <ul className="lobby-seats">
        {view.seats.map((s, i) => (
          <li
            key={s.seat}
            className={s.isBot ? 'bot' : s.isMe ? 'me' : 'human'}
            style={{ '--i': i } as React.CSSProperties}
          >
            <span className="lb-av">{s.isBot ? <Icon name="bot" /> : s.name.slice(0, 1).toUpperCase()}</span>
            <span className="lb-name">{s.name}</span>
            {s.isMe ? (
              <em>tu</em>
            ) : (
              !s.isBot && s.name === view.hostName && <Icon name="host" className="lb-host" title="Apre il tavolo" />
            )}
          </li>
        ))}
      </ul>
      {view.you.seat === null ? (
        view.canSit ? (
          <button className="btn btn-primary btn-lg" onClick={send.sit}>
            <Icon name="user" />
            Siediti
          </button>
        ) : (
          <p className="muted">
            <Icon name="eye" /> Il tavolo è pieno: stai guardando.
          </p>
        )
      ) : view.you.isHost ? (
        <button className="btn btn-primary btn-lg" onClick={send.start}>
          <Icon name="play" />
          Inizia la partita
        </button>
      ) : (
        <p className="muted waiting-dots">Aspettando che {view.hostName ?? 'qualcuno'} inizi la partita</p>
      )}
      <p className="lobby-hint">
        <span>
          <Icon name="coins" />
          Entrate {euro(view.money.base)} con {euro(view.money.conBestia)}
        </span>
        <span>
          <Icon name="clock" />
          15 secondi per decisione
        </span>
      </p>
    </div>
  );
}

function Countdown({ to, offset }: { to: number; offset: number }) {
  const [init] = useState(() => Math.max(0, to - (Date.now() + offset)));
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((x) => x + 1), 250);
    return () => window.clearInterval(t);
  }, []);
  const s = Math.max(0, Math.ceil((to - (Date.now() + offset)) / 1000));
  return (
    <div className="countdown">
      <span>Prossima giocata tra {s}s</span>
      <div className="countdown-bar">
        <div className="countdown-fill" style={{ animationDuration: `${init}ms` }} />
      </div>
    </div>
  );
}

function Results({ view, offset }: { view: TableView; offset: number }) {
  const r = view.result!;
  const bad = r.lines.some((l) => l.bestia > 0);
  const tone = r.kind === 'mischio' ? 'neutral' : bad ? 'bad' : 'good';
  const icon: IconName = r.kind === 'mischio' ? 'shuffle' : bad ? 'beast' : r.kind === 'nessunoCiVa' ? 'coins' : 'check';
  return (
    <div className={`panel results tone-${tone}`}>
      <div className="panel-badge">
        <Icon name={icon} />
      </div>
      <h2>{r.title}</h2>
      {r.lines.length > 0 && (
        <ul className="res-list">
          {r.lines.map((l, i) => (
            <li
              key={l.seat}
              className={`res-row ${l.bestia > 0 ? 'in-bestia' : ''} ${l.seat === view.you.seat ? 'is-me' : ''}`}
              style={{ '--i': i } as React.CSSProperties}
            >
              <span className={`res-role role-${l.role}`} title={l.role === 'brigante' ? 'Brigante' : 'Ci va'}>
                <Icon name={l.role === 'brigante' ? 'crown' : 'swords'} />
              </span>
              <span className="res-who">
                <b>{l.name}</b>
                <small>
                  {l.role === 'brigante' ? 'brigante' : 'ci va'}
                  {l.won > 0 && ` · vince ${euro(l.won)}`}
                  {l.bestia > 0 && ` · bestia ${euro(l.bestia)}`}
                </small>
              </span>
              <span className="res-tricks" title={`${l.tricks} mani`}>
                {Array.from({ length: 4 }, (_, k) => (
                  <i key={k} className={k < l.tricks ? 'on' : ''} />
                ))}
              </span>
              <span className={`res-net ${l.net < 0 ? 'neg' : l.net > 0 ? 'pos' : ''}`}>
                {l.bestia > 0 && <Icon name="beast" />}
                {euro(l.net, true)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="res-pot">
        <span className="pot-coin sm" />
        Nel piatto ora <b>{euro(view.pot.total)}</b>
      </p>
      <Countdown to={r.nextAt} offset={offset} />
    </div>
  );
}

function Log({ view }: { view: TableView }) {
  const ref = useRef<HTMLOListElement>(null);
  const [ready, setReady] = useState(false);
  const lastId = view.log.length ? view.log[view.log.length - 1].id : 0;

  // Gli eventi nuovi entrano dal basso e la lista scorre da sola,
  // a meno che l'utente non stia rileggendo quelli vecchi più in alto.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (!ready || nearBottom) el.scrollTo({ top: el.scrollHeight, behavior: ready ? 'smooth' : 'auto' });
    if (!ready) setReady(true);
  }, [lastId, ready]);

  return (
    <ol ref={ref} className={`log ${ready ? 'ready' : ''}`}>
      {view.log.map((l) => (
        <li key={l.id}>{l.text}</li>
      ))}
    </ol>
  );
}

function TrickHistory({ view }: { view: TableView }) {
  const name = (s: number) => view.seats[s].name;
  if (view.history.length === 0) {
    const playing = view.phase === 'gioco' || view.phase === 'finita';
    return (
      <p className="history-empty">
        {playing ? 'Ancora nessuna mano giocata.' : 'Qui compariranno le mani della giocata in corso.'}
      </p>
    );
  }
  return (
    <ol className="history">
      {view.history.map((t, i) => (
        <li key={i} className="h-trick">
          <div className="h-head">
            <span>Mano {i + 1}</span>
            <b>
              <Icon name="star" />
              {name(t.winner)}
            </b>
          </div>
          <div className="h-cards">
            {t.plays.map((p) => (
              <div key={p.card.id} className={`h-play ${p.seat === t.winner ? 'win' : ''}`}>
                <Card card={p.card} className="h-card" title={cardLabel(p.card)} />
                <span>{name(p.seat)}</span>
              </div>
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

// -------------------------------------------------------- chat e reazioni

function SpectatorReactions({ reactions }: { reactions: Reaction[] }) {
  if (reactions.length === 0) return null;
  return (
    <div className="spect-reactions">
      {reactions.slice(-3).map((r) => (
        <div key={r.id} className="spect-reaction">
          <span>{r.emoji}</span> {r.name}
        </div>
      ))}
    </div>
  );
}

/** Anteprima dei messaggi appena arrivati, sopra il tavolo; un tocco apre la chat. */
function ChatPreviews({ items, onOpen }: { items: ChatMessage[]; onOpen: () => void }) {
  if (items.length === 0) return null;
  return (
    <div className="chat-previews" aria-live="polite">
      {items.map((m) => (
        <button key={m.id} className="chat-preview" onClick={onOpen} title="Apri la chat">
          <span className="cp-av">{m.name.slice(0, 1).toUpperCase()}</span>
          <span className="cp-body">
            <b>{m.name}</b>
            <span className="cp-text">{m.text}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function ReactionPicker() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className={`react-picker ${open ? 'open' : ''}`}>
      {open && (
        <div className="react-list" role="menu">
          {REACTIONS.map((e) => (
            <button
              key={e}
              className="react-btn"
              role="menuitem"
              onClick={() => {
                send.react(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
      )}
      <button
        className="react-toggle"
        aria-label="Reazioni rapide"
        aria-expanded={open}
        title="Reazioni rapide"
        onClick={() => setOpen((x) => !x)}
      >
        <Icon name={open ? 'close' : 'smile'} />
      </button>
    </div>
  );
}

function Chat({ chat, me, open }: { chat: ChatMessage[]; me: string; open: boolean }) {
  const [text, setText] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastId = chat.length ? chat[chat.length - 1].id : 0;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const last = chat[chat.length - 1];
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (nearBottom || last?.name === me) el.scrollTop = el.scrollHeight;
  }, [lastId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    // Su telefono non si apre la tastiera da sola.
    if (open && !isTouch()) inputRef.current?.focus();
  }, [open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    send.chat(t);
    setText('');
  }

  return (
    <div className="chat">
      <ol ref={listRef} className="chat-list">
        {chat.length === 0 && (
          <li className="chat-empty">
            <Icon name="chat" />
            Nessun messaggio. Saluta il tavolo!
          </li>
        )}
        {chat.map((m, i) => {
          const mine = m.name === me;
          const cont = i > 0 && chat[i - 1].name === m.name && m.at - chat[i - 1].at < 60_000;
          return (
            <li key={m.id} className={`chat-msg ${mine ? 'mine' : ''} ${cont ? 'cont' : ''}`}>
              {!cont && (
                <div className="chat-meta">
                  <b>{mine ? 'Tu' : m.name}</b>
                  <time>
                    {new Date(m.at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </div>
              )}
              <div className="chat-text">{m.text}</div>
            </li>
          );
        })}
      </ol>
      <div className="chat-quick" aria-label="Reazioni rapide">
        {REACTIONS.map((e) => (
          <button key={e} className="react-btn sm" onClick={() => send.react(e)} title="Manda al tavolo">
            {e}
          </button>
        ))}
      </div>
      <form className="chat-form" onSubmit={submit}>
        <input
          ref={inputRef}
          className="input chat-input"
          placeholder="Scrivi un messaggio…"
          value={text}
          maxLength={CHAT_MAX}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="send"
        />
        <button className="btn btn-primary btn-send" disabled={!text.trim()} aria-label="Invia">
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}

function Ranking({ view }: { view: TableView }) {
  return (
    <ol className="ranking">
      {view.ranking.map((r, i) => (
        <li key={r.name} className={`rk-row ${r.isBot ? 'bot' : ''} ${r.name === view.you.name ? 'me' : ''}`}>
          <span className={`rk-pos ${i < 3 ? `top top-${i + 1}` : ''}`}>{i < 3 ? <Icon name="trophy" /> : i + 1}</span>
          <span className="rk-name">
            <span className={`dot ${r.online ? 'on' : ''}`} />
            {r.name}
          </span>
          <span className={`rk-bal ${r.balance < 0 ? 'neg' : r.balance > 0 ? 'pos' : ''}`}>
            {euro(r.balance, true)}
          </span>
        </li>
      ))}
    </ol>
  );
}

// --------------------------------------------------------------- my area

function statusText(view: TableView): string {
  const p = view.pending;
  const n = (s: number) => view.seats[s].name;
  if (view.phase === 'attesa') return view.you.seat === null ? 'Stai guardando il tavolo' : 'In attesa di iniziare';
  if (view.phase === 'finita') return view.result?.title ?? '';
  if (!p) {
    if (view.trickWinner !== null) return `${n(view.trickWinner)} prende la mano`;
    if (view.phase === 'distribuzione') return 'Si danno le carte…';
    if (view.phase === 'passo') return 'Passo! Si scopre una nuova briscola…';
    if (view.phase === 'cambio' || view.phase === 'gioco') return 'Si comincia…';
    return '';
  }
  switch (p.kind) {
    case 'battere':
      return `${n(p.seat)} decide se battersi la briscola…`;
    case 'bussa':
      return `${n(p.seat)} guarda le carte…`;
    case 'ciVa':
      return `${n(p.seat)} decide se andarci…`;
    case 'volontario':
      return `${n(p.seat)}: ci va da solo?`;
    case 'cambio':
      return `${n(p.seat)} si cambia le carte…`;
    case 'gioca':
      return `Tocca a ${n(p.seat)}`;
    case 'trionfo':
      return `${n(p.seat)} risponde al trionfo…`;
  }
}

/** Icona accanto al testo di stato quando non tocca a te. */
function statusIcon(view: TableView): IconName {
  const p = view.pending;
  if (view.phase === 'attesa') return view.you.seat === null ? 'eye' : 'clock';
  if (view.phase === 'finita') return 'coins';
  if (!p) return view.trickWinner !== null ? 'star' : view.phase === 'passo' ? 'pass' : 'cards';
  switch (p.kind) {
    case 'battere':
      return 'crown';
    case 'bussa':
      return 'knock';
    case 'ciVa':
    case 'volontario':
      return 'swords';
    case 'cambio':
      return 'swap';
    case 'gioca':
      return 'play';
    case 'trionfo':
      return 'crown';
  }
}

interface Btn {
  label: string;
  icon?: IconName;
  onClick: () => void;
  kind?: 'primary' | 'danger' | 'plain';
  disabled?: boolean;
}

function ActionBar({
  view,
  mine,
  offset,
  selected,
}: {
  view: TableView;
  mine: PendingView | null;
  offset: number;
  selected: string[];
}) {
  const brig = view.brigante !== null ? view.seats[view.brigante].name : '';
  let text = '';
  let buttons: Btn[] = [];

  if (mine) {
    const act = send.action;
    switch (mine.kind) {
      case 'battere':
        text = `Hai scoperto ${view.briscola ? cardLabel(view.briscola) : ''}. Te la batti al buio?`;
        buttons = [
          { label: 'Me la batto', icon: 'crown', kind: 'primary', onClick: () => act({ kind: 'battere', yes: true }) },
          { label: 'Do le carte', icon: 'cards', onClick: () => act({ kind: 'battere', yes: false }) },
        ];
        break;
      case 'bussa':
        text =
          view.phase === 'passo'
            ? `Nuova briscola: ${view.briscola ? SUIT_NAME[view.briscola.suit] : ''}. Bussi?`
            : 'Hai le carte: bussi?';
        buttons = [
          { label: 'Busso', icon: 'knock', kind: 'primary', onClick: () => act({ kind: 'bussa', choice: 'busso' }) },
          {
            label: 'Passo',
            icon: 'pass',
            disabled: !mine.canPasso,
            onClick: () => act({ kind: 'bussa', choice: 'passo' }),
          },
          { label: 'Mischio', icon: 'shuffle', onClick: () => act({ kind: 'bussa', choice: 'mischio' }) },
        ];
        break;
      case 'ciVa':
        text = `${brig} ha bussato. Ci vai?`;
        buttons = [
          { label: 'Non ci vado', icon: 'close', onClick: () => act({ kind: 'ciVa', yes: false }) },
          { label: 'Ci vado', icon: 'swords', kind: 'primary', onClick: () => act({ kind: 'ciVa', yes: true }) },
        ];
        break;
      case 'volontario':
        text = `Nessuno ci è andato. Vuoi andarci da solo contro ${brig}?`;
        buttons = [
          {
            label: 'Non ci vado',
            icon: 'close',
            onClick: () => act({ kind: 'volontario', yes: false }),
          },
          { label: 'Ci vado', icon: 'swords', kind: 'primary', onClick: () => act({ kind: 'volontario', yes: true }) },
        ];
        break;
      case 'cambio': {
        const must = mine.mustDiscard ?? 0;
        const n = selected.length;
        const receive = Math.max(0, n - must);
        text =
          must > 0
            ? `Hai 5 carte: scartane almeno una (mazzo: ${view.deckCount})`
            : `Tocca le carte da cambiare (mazzo: ${view.deckCount})`;
        buttons = [
          {
            label:
              n < must
                ? 'Scegli la carta da scartare'
                : receive === 0
                  ? must > 0
                    ? 'Scarta e sono servito'
                    : 'Sono servito'
                  : `Cambia ${receive} ${receive === 1 ? 'carta' : 'carte'}`,
            icon: receive === 0 ? 'check' : 'swap',
            kind: 'primary',
            disabled: n < must,
            onClick: () => act({ kind: 'cambio', discard: selected }),
          },
        ];
        break;
      }
      case 'gioca':
        text = isTouch()
            ? 'Tocca a te: tocca due volte una carta per giocarla'
            : 'Tocca a te: clicca una carta per giocarla';
        if (isTouch() && selected.length === 1) {
          buttons = [
            {
              label: 'Gioca',
              icon: 'play',
              kind: 'primary',
              onClick: () => act({ kind: 'gioca', card: selected[0] }),
            },
          ];
        }
        break;
      case 'trionfo': {
        const count = mine.count ?? 0;
        const must = mine.mustTrump ?? 0;
        const forced = trionfoForced(view, mine).length;
        const free = count - forced;
        const valid = trionfoValid(view, mine, selected);
        text =
          `Trionfo di ${brig}! Butta ${count} carte insieme: ` +
          (must === 0
            ? 'non hai briscole, scegli quelle che vuoi'
            : forced > 0
              ? free > 0
                ? `le briscole sono obbligatorie, scegli le altre ${free}`
                : 'devi buttare tutte le tue briscole'
              : `devi corrispondere: scegli ${must} briscole`);
        buttons = [
          {
            label: valid ? `Butta ${count} carte` : `Scegli ancora ${count - selected.length}`,
            icon: valid ? 'check' : 'cards',
            kind: 'primary',
            disabled: !valid,
            onClick: () => act({ kind: 'trionfo', cards: selected }),
          },
        ];
        break;
      }
    }
  } else {
    text = statusText(view);
    const me = view.you.seat !== null ? view.seats[view.you.seat] : null;
    if (me?.status === 'fuori' && view.phase !== 'finita') text = `Sei fuori da questa giocata · ${text}`;
  }

  return (
    <div className={`action-bar ${mine ? 'is-mine' : ''}`}>
      <div className="action-text" key={text}>
        {mine ? (
          <span className="you-badge">
            <Icon name="bell" />
            Tocca a te
          </span>
        ) : (
          text && <Icon name={statusIcon(view)} className="status-icon" />
        )}
        <span>{text}</span>
      </div>
      {buttons.length > 0 && (
        <div className="action-buttons">
          {buttons.map((b) => (
            <button
              key={b.label}
              className={`btn ${b.kind === 'primary' ? 'btn-primary' : 'btn-plain'}`}
              disabled={b.disabled}
              onClick={b.onClick}
            >
              {b.icon && <Icon name={b.icon} />}
              {b.label}
            </button>
          ))}
        </div>
      )}
      {mine && <TimerBar key={mine.deadline} p={mine} offset={offset} />}
    </div>
  );
}

function Hand({
  view,
  mine,
  selected,
  onCard,
}: {
  view: TableView;
  mine: PendingView | null;
  selected: string[];
  onCard: (id: string) => void;
}) {
  // Momento in cui ogni carta è entrata in mano: l'animazione di distribuzione
  // vale solo per le carte nuove, non quando la mano viene riordinata (es. passo).
  const seen = useRef(new Map<string, number>());
  const now = Date.now();
  const ids = new Set(view.hand.map((c) => c.id));
  for (const id of seen.current.keys()) if (!ids.has(id)) seen.current.delete(id);
  for (const id of ids) if (!seen.current.has(id)) seen.current.set(id, now);
  if (view.you.seat === null) {
    return (
      <div className="hand hand-empty">
        {view.you.queued ? (
          <span>
            <Icon name="clock" /> Ti siederai alla prossima giocata
          </span>
        ) : view.canSit ? (
          <button className="btn btn-primary" onClick={send.sit}>
            <Icon name="user" />
            Siediti al tavolo
          </button>
        ) : (
          <span>
            <Icon name="eye" /> Stai guardando la partita
          </span>
        )}
      </div>
    );
  }
  const trump = view.briscola?.suit ?? null;
  // Non ci sei andato: le carte restano in vista, oscurate e non giocabili.
  if (view.hand.length === 0 && view.folded.length > 0) {
    return (
      <div className={`hand n-${view.folded.length} is-folded`} title="Non ci sei andato: queste carte non si giocano">
        {sortHand(view.folded, trump).map((c, i) => (
          <Card
            key={c.id}
            card={c}
            className="hand-card folded"
            style={{ '--i': i, '--n': view.folded.length } as React.CSSProperties}
            title={cardLabel(c)}
          />
        ))}
      </div>
    );
  }
  const cards = sortHand(view.hand, trump);
  const forced = mine?.kind === 'trionfo' ? trionfoForced(view, mine) : [];
  if (cards.length === 0) return <div className="hand hand-empty" />;
  return (
    <div className={`hand n-${cards.length} ${mine?.kind === 'gioca' ? 'is-playing' : ''}`}>
      {cards.map((c, i) => {
        const cls = ['hand-card'];
        if (now - (seen.current.get(c.id) ?? 0) < 2000) cls.push('dealing');
        if (mine?.kind === 'gioca') cls.push(mine.legal?.includes(c.id) ? 'playable' : 'disabled');
        if (mine?.kind === 'cambio') cls.push('selectable');
        if (mine?.kind === 'trionfo') {
          if (forced.includes(c.id)) cls.push('forced');
          else if (selected.includes(c.id) || canPick(view, mine, selected, c.id)) cls.push('selectable');
          else cls.push('disabled');
        }
        if (selected.includes(c.id)) cls.push(mine?.kind === 'cambio' ? 'discard' : 'selected');
        if (c.suit === trump) cls.push('trump');
        return (
          <Card
            key={c.id}
            card={c}
            className={cls.join(' ')}
            style={{ '--i': i, '--n': cards.length } as React.CSSProperties}
            onClick={() => onCard(c.id)}
            title={cardLabel(c)}
          />
        );
      })}
    </div>
  );
}
