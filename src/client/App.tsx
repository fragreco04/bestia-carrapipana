import { useEffect, useRef, useState } from 'react';
import { BASE_OPTIONS, CON_BESTIA_OPTIONS, type MoneySettings } from '../shared/economics';
import { ROOM_CODE_LENGTH, parseRoomCode } from '../shared/protocol';
import type { ChatMessage, JoinRequest, JoinResponse, Reaction, TableView } from '../shared/protocol';
import { Card, preloadCards } from './components/Card';
import { Icon } from './components/Icons';
import { TableScreen } from './components/TableScreen';
import {
  cents,
  euro,
  hello,
  reloadIfOutdated,
  roomFromUrl,
  setRoomUrl,
  settleSoon,
  socket,
  storage,
  type Hello,
} from './lib';

const PREVIEW_MS = 5500;

export function App() {
  const [view, setView] = useState<TableView | null>(null);
  const [offset, setOffset] = useState(0);
  const [connected, setConnected] = useState(socket.connected);
  const [joined, setJoined] = useState(false);
  /** Il tavolo scelto (dal link o dopo averlo creato); null = schermata iniziale. */
  const [room, setRoomState] = useState<string | null>(roomFromUrl);
  const roomRef = useRef(room);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>();
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  /** Messaggi appena arrivati, mostrati per qualche secondo sopra il tavolo. */
  const [previews, setPreviews] = useState<ChatMessage[]>([]);

  function setRoom(r: string | null) {
    roomRef.current = r;
    setRoomState(r);
    setRoomUrl(r);
  }

  /** `auto`: ingresso fatto da solo (rientro dopo un riavvio), non dal bottone. */
  function join(req: JoinRequest, auto = false) {
    setBusy(true);
    socket.emit('join', req, (r: JoinResponse) => {
      setBusy(false);
      if (r.ok && r.token && r.room) {
        storage.setToken(r.room, r.token);
        storage.remember(r.name ?? req.name ?? storage.getName());
        storage.setRejoin(false);
        setRoom(r.room);
        setJoined(true);
        setError(null);
        setNotice(null);
        return;
      }
      // Token non più valido (server ripartito, tavolo chiuso perché vuoto): si rientra da soli
      // con lo stesso nome, riaprendo il tavolo con lo stesso codice se serve.
      if (req.token && req.room) {
        storage.clearToken(req.room);
        if (storage.getName()) {
          rejoin(req.room);
          return;
        }
      }
      storage.setRejoin(false);
      setJoined(false);
      setView(null);
      setNotice(null);
      if (r.notFound) setRoom(null);
      setError(req.token ? null : auto ? `Non sono riuscito a farti rientrare: ${r.error ?? 'riprova'}` : (r.error ?? null));
    });
  }

  function rejoin(r: string) {
    setNotice('Rientro al tavolo…');
    const money = storage.getMoney(r) ?? undefined;
    join({ room: r, name: storage.getName(), restore: true, money }, true);
  }

  useEffect(() => preloadCards(), []);

  useEffect(() => {
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    // Il primo stato dopo un rientro si mostra già fermo: niente animazioni rimaste a metà.
    let fresh = true;
    const onState = (v: TableView) => {
      setOffset(v.now - Date.now());
      setView(v);
      storage.setMoney(v.room, v.money);
      if (fresh || document.hidden) settleSoon();
      fresh = false;
    };
    // Ogni connessione (anche dopo un riavvio del server) comincia con "hello":
    // prima si controlla la versione, poi si rientra al tavolo.
    let handled: string | null = null;
    const onHello = (h: Hello) => {
      if (handled !== null && handled === socket.id) return;
      fresh = true;
      handled = socket.id ?? null;
      if (reloadIfOutdated(h.version)) return;
      const r = roomRef.current;
      if (!r) return;
      const token = storage.getToken(r);
      if (token) join({ room: r, token });
      else if (storage.wantsRejoin() && storage.getName()) rejoin(r);
    };
    const onError = (msg: string) => {
      setToast(msg);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 2500);
    };
    const onChatHistory = (h: ChatMessage[]) => setChat(Array.isArray(h) ? h : []);
    const onChat = (m: ChatMessage) => {
      setChat((c) => (c.some((x) => x.id === m.id) ? c : [...c, m].slice(-100)));
      setPreviews((ps) => [...ps.filter((x) => x.id !== m.id), m].slice(-3));
      window.setTimeout(() => setPreviews((ps) => ps.filter((x) => x.id !== m.id)), PREVIEW_MS);
    };
    const onReaction = (r: Reaction) => {
      setReactions((rs) => [...rs, r]);
      window.setTimeout(() => setReactions((rs) => rs.filter((x) => x.id !== r.id)), 2600);
    };
    // Il server viene spento: tutti fuori, e alla riaccensione si ricomincia da capo.
    const onShutdown = () => {
      if (roomRef.current) storage.clearToken(roomRef.current);
      setJoined(false);
      setView(null);
      setChat([]);
      setReactions([]);
      setPreviews([]);
      setError(null);
      storage.setRejoin(true);
      setNotice('Il tavolo si sta riavviando: rientri da solo appena riapre.');
    };
    socket.on('shutdown', onShutdown);
    socket.on('connect', onConnect);
    socket.on('chatHistory', onChatHistory);
    socket.on('chat', onChat);
    socket.on('reaction', onReaction);
    socket.on('disconnect', onDisconnect);
    socket.on('state', onState);
    socket.on('hello', onHello);
    socket.on('errore', onError);
    if (socket.connected) {
      onConnect();
      // L'"hello" di questa connessione può essere arrivato prima che l'interfaccia fosse pronta.
      if (hello.last && hello.socketId === socket.id) onHello(hello.last);
    }
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('state', onState);
      socket.off('hello', onHello);
      socket.off('errore', onError);
      socket.off('shutdown', onShutdown);
      socket.off('chatHistory', onChatHistory);
      socket.off('chat', onChat);
      socket.off('reaction', onReaction);
    };
  }, []);

  if (!joined || !view) {
    return (
      <JoinScreen
        room={room}
        connected={connected}
        busy={busy}
        error={error}
        notice={notice}
        waiting={joined && !view}
        onJoin={(name) => room && join({ room, name })}
        onCreate={(name, money) => {
          storage.setLastMoney(money);
          join({ create: true, name, money });
        }}
        onEnter={(name, code) => {
          // Si è già stati in quel tavolo (es. scheda chiusa): si rientra con lo stesso posto.
          const token = storage.getToken(code);
          join(token ? { room: code, token, name } : { room: code, name });
        }}
        onHome={() => {
          setError(null);
          setRoom(null);
        }}
      />
    );
  }

  return (
    <>
      <TableScreen
        view={view}
        offset={offset}
        connected={connected}
        chat={chat}
        previews={previews}
        reactions={reactions}
      />
      {toast && (
        <div className="toast" role="alert">
          <Icon name="alert" />
          {toast}
        </div>
      )}
    </>
  );
}

function JoinScreen(props: {
  room: string | null;
  connected: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  waiting: boolean;
  onJoin: (name: string) => void;
  onCreate: (name: string, money: MoneySettings) => void;
  onEnter: (name: string, room: string) => void;
  onHome: () => void;
}) {
  const [name, setName] = useState(storage.getName);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [money, setMoney] = useState(storage.getLastMoney);
  const demo = [
    { id: 'denari-1', suit: 'denari', rank: 1 },
    { id: 'coppe-10', suit: 'coppe', rank: 10 },
    { id: 'spade-9', suit: 'spade', rank: 9 },
    { id: 'bastoni-8', suit: 'bastoni', rank: 8 },
  ] as const;
  const nameOk = name.trim().length >= 2;
  const disabled = !props.connected || props.busy || !nameOk;

  function enter() {
    const room = parseRoomCode(code);
    if (!room) {
      setCodeError(`Il codice ha ${ROOM_CODE_LENGTH} caratteri, lettere e numeri`);
      return;
    }
    setCodeError(null);
    props.onEnter(name, room);
  }

  const status = (
    <>
      {(codeError ?? props.error) && (
        <div className="join-error" role="alert">
          <Icon name="alert" />
          {codeError ?? props.error}
        </div>
      )}
      {props.notice && <div className="join-status">{props.notice}</div>}
      {!props.connected && <div className="join-status">Connessione al server…</div>}
      {props.waiting && <div className="join-status">Entrando…</div>}
    </>
  );

  return (
    <div className="join">
      <div className="join-fan">
        {demo.map((c, i) => (
          <Card key={c.id} card={c} className="join-card" style={{ '--i': i } as React.CSSProperties} />
        ))}
      </div>
      <h1 className="brand-title">La Bestia</h1>
      <p className="join-sub">Il gioco di carte di Valguarnera, online</p>
      {props.room ? (
        <form
          className="join-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled) props.onJoin(name);
          }}
        >
          <div className="join-room">
            <span>Sei invitato al tavolo</span>
            <strong className="room-code">{props.room}</strong>
          </div>
          <input
            className="input"
            placeholder="Il tuo nome"
            value={name}
            maxLength={16}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn btn-primary btn-lg" disabled={disabled}>
            <Icon name="user" />
            Siediti al tavolo
          </button>
          {status}
          <button type="button" className="join-link" onClick={props.onHome}>
            Crea un altro tavolo o entra con un altro codice
          </button>
        </form>
      ) : (
        <form
          className="join-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (disabled) return;
            // Invio: se hai scritto un codice entri in quel tavolo, altrimenti ne crei uno.
            if (code.trim()) enter();
            else props.onCreate(name, money);
          }}
        >
          <input
            className="input"
            placeholder="Il tuo nome"
            value={name}
            maxLength={16}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
          <div className="join-money">
            <div className="join-money-row">
              <span className="join-money-label">Entrate</span>
              <select
                className="input input-money"
                aria-label="Entrata con il piatto base"
                value={money.base}
                onChange={(e) => setMoney({ ...money, base: Number(e.target.value) })}
              >
                {BASE_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {cents(c)}
                  </option>
                ))}
              </select>
              <span>con</span>
              <select
                className="input input-money"
                aria-label="Entrata con la bestia nel piatto"
                value={money.conBestia}
                onChange={(e) => setMoney({ ...money, conBestia: Number(e.target.value) })}
              >
                {CON_BESTIA_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {cents(c)}
                  </option>
                ))}
              </select>
            </div>
            <p className="join-money-hint">
              Tutti mettono {euro(money.base)} con il piatto base, {euro(money.conBestia)} quando nel piatto c'è
              la bestia. Chi va in bestia aggiunge {euro(money.conBestia)}.
            </p>
          </div>
          <button type="button" className="btn btn-primary btn-lg" disabled={disabled} onClick={() => props.onCreate(name, money)}>
            <Icon name="plus" />
            Crea un tavolo
          </button>
          <div className="join-or">
            <span>oppure entra con un codice</span>
          </div>
          <div className="join-code-row">
            <input
              className="input input-code"
              placeholder="ABC234"
              aria-label="Codice del tavolo"
              value={code}
              maxLength={ROOM_CODE_LENGTH + 2}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase());
                setCodeError(null);
              }}
            />
            <button type="button" className="btn btn-plain" disabled={disabled || !code.trim()} onClick={enter}>
              <Icon name="login" />
              Entra
            </button>
          </div>
          {status}
        </form>
      )}
    </div>
  );
}
