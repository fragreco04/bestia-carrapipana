import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server, Socket } from 'socket.io';
import { DEFAULT_MONEY, parseMoney } from '../shared/economics';
import { parseRoomCode } from '../shared/protocol';
import { Rooms } from './rooms';
import type { Table } from './table';

// Legge le impostazioni da .env, se c'è (le variabili già impostate nella shell hanno la precedenza).
try {
  process.loadEnvFile(path.resolve(process.cwd(), '.env'));
} catch {
  /* nessun file .env */
}

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const PUBLIC_URL = process.env.PUBLIC_URL;

/** Limiti contro abusi. */
const MAX_CONNECTIONS = 150;
const MAX_CONNECTIONS_PER_IP = 30;
const EVENTS_WINDOW_MS = 5000;
const MAX_EVENTS_PER_WINDOW = 40;
const MAX_JOINS_PER_SOCKET = 10;

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../dist');

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { maxAge: '1h', index: false }));
  app.use((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
} else {
  app.use((_req, res) => {
    res.status(503).send('Client non compilato: esegui "npm run build" (oppure "npm start").');
  });
}

/**
 * Versione del client: i nomi dei file JS/CSS compilati (cambiano a ogni modifica).
 * La si manda a chi si collega: se ha una pagina vecchia, si ricarica da solo.
 */
function clientVersion(): string | null {
  try {
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]).sort();
    return refs.length ? refs.join('|') : null;
  } catch {
    return null;
  }
}
const VERSION = clientVersion();

const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 8000,
  maxHttpBufferSize: 10_000,
});

const rooms = new Rooms(io);

/** IP reale del giocatore: dietro il tunnel lo fornisce Cloudflare. */
function clientIp(socket: Socket): string {
  const cf = socket.handshake.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf;
  return socket.handshake.address || 'sconosciuto';
}

const connectionsPerIp = new Map<string, number>();

io.on('connection', (socket) => {
  const ip = clientIp(socket);
  const count = (connectionsPerIp.get(ip) ?? 0) + 1;
  if (io.engine.clientsCount > MAX_CONNECTIONS || count > MAX_CONNECTIONS_PER_IP) {
    socket.emit('errore', 'Troppe connessioni: riprova più tardi');
    socket.disconnect(true);
    return;
  }
  connectionsPerIp.set(ip, count);

  // Limite di frequenza: chi manda troppi messaggi viene disconnesso.
  let windowStart = Date.now();
  let events = 0;
  let joins = 0;
  socket.use((_packet, next) => {
    const now = Date.now();
    if (now - windowStart > EVENTS_WINDOW_MS) {
      windowStart = now;
      events = 0;
    }
    if (++events > MAX_EVENTS_PER_WINDOW) {
      socket.emit('errore', 'Troppe richieste');
      socket.disconnect(true);
      return;
    }
    next();
  });

  /** Il tavolo in cui è entrata questa connessione (uno alla volta). */
  let table: Table | null = null;

  socket.emit('hello', { version: VERSION });
  socket.on('join', (raw, ack) => {
    if (typeof ack !== 'function') return;
    if (++joins > MAX_JOINS_PER_SOCKET) {
      ack({ ok: false, error: 'Troppi tentativi: ricarica la pagina' });
      return;
    }
    const req = raw && typeof raw === 'object' ? raw : {};
    let target: Table | undefined;
    // Entrate scelte da chi crea il tavolo (al rientro dopo un riavvio, quelle di prima).
    const money = parseMoney(req.money) ?? DEFAULT_MONEY;
    if (req.create === true) {
      const r = rooms.create(ip, money);
      if (!r.ok) return ack({ ok: false, error: r.error });
      target = r.table;
    } else {
      const code = parseRoomCode(req.room);
      if (!code) return ack({ ok: false, notFound: true, error: 'Codice del tavolo non valido' });
      target = rooms.get(code);
      if (!target && req.restore === true) {
        const r = rooms.create(ip, money, code);
        if (!r.ok) return ack({ ok: false, error: r.error });
        target = r.table;
      }
      if (!target) return ack({ ok: false, notFound: true, error: `Il tavolo ${code} non esiste (o è stato chiuso)` });
    }
    // Si cambia tavolo: in quello vecchio si risulta disconnessi.
    if (table && table !== target) table.disconnect(socket);
    table = target;
    target.join(socket, { token: req.token, name: req.name }, ack, ip);
  });
  socket.on('action', (a) => table?.action(socket, a));
  socket.on('start', () => table?.start(socket));
  socket.on('sit', () => table?.sit(socket));
  socket.on('leave', () => table?.leave(socket));
  socket.on('chat', (text) => table?.chat(socket, text));
  socket.on('react', (emoji) => table?.react(socket, emoji));
  socket.on('disconnect', () => {
    const n = (connectionsPerIp.get(ip) ?? 1) - 1;
    if (n <= 0) connectionsPerIp.delete(ip);
    else connectionsPerIp.set(ip, n);
    table?.disconnect(socket);
  });
});

/** Spegnendo il server (Ctrl+C): si avvisano tutti, si chiudono le connessioni e si esce. */
let closing = false;
function shutdown() {
  if (closing) process.exit(0); // secondo Ctrl+C: esce subito
  closing = true;
  console.log('\n  Spegnimento: disconnetto tutti i giocatori…');
  io.emit('shutdown');
  // Un attimo per far arrivare l'avviso, poi si chiude tutto.
  setTimeout(() => {
    io.close();
    server.close();
    process.exit(0);
  }, 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`\n  La Bestia è in ascolto su http://localhost:${PORT}`);
  console.log('  Chi apre la pagina può creare un tavolo e invitare gli amici con il codice o il link.');
  if (PUBLIC_URL) console.log(`  Indirizzo pubblico: ${PUBLIC_URL}`);
  console.log('');
});
