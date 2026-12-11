# La Bestia – online

Il gioco di carte siciliano **La Bestia**, giocabile nel browser da desktop e da telefono, con fino a 6 giocatori per tavolo (i posti vuoti li prendono i bot).

Le regole complete sono in [regole_bestia.md](regole_bestia.md).

## Avvio

Serve Node.js 20 o più recente.

```bash
npm install
npm start      # compila il client e avvia il server su http://localhost:3000
```

Crea un tavolo, condividi il link con il pulsante **Invita** e premi **Inizia la partita**.

### Giocare con amici da fuori casa

Serve [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (non serve un account Cloudflare).
Con il server già avviato, in un secondo terminale:

```bash
cloudflared tunnel --url http://localhost:3000
```

Dopo qualche secondo compare un indirizzo del tipo `https://<parole-a-caso>.trycloudflare.com`: aprilo e invita gli amici da lì.
L'indirizzo cambia ogni volta che riavvii `cloudflared`; se riavvii solo il server, resta lo stesso.

Variabili d'ambiente opzionali (anche in un file `.env`): `PORT` (default `3000`), `HOST` (default `127.0.0.1`), `PUBLIC_URL` (indirizzo pubblico da mostrare all'avvio).

## Sviluppo

```bash
npm test            # test del motore di gioco
npm run typecheck   # controllo dei tipi
npm run dev         # server con riavvio automatico
npm run dev:client  # client Vite con hot reload
```

## Crediti

Immagini delle carte ritagliate dalle scansioni "Carte da gioco siciliane" di Matsoftware su Wikimedia Commons (CC BY-SA 3.0 / GFDL).
