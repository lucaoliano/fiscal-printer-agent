# fiscal-printer-agent

[English](README.md)

Un piccolo agent in tray (Electron) che espone una **API REST locale su `127.0.0.1`**. Un'applicazione web, aperta nel
browser, la chiama per stampare scontrini, resi, annulli e chiusure Z/X sui **registratori telematici italiani**. La prima
famiglia supportata è **Custom RT** (Q3X-F, Kube II-F, Big Plus) tramite
[`@lucaoliano/custom-fiscal-printer`](https://github.com/lucaoliano/custom-fiscal-printer). L'agent gira sul computer di
cassa, parla con la stampante via Ethernet o seriale/USB e tiene un journal in sola aggiunta, così uno scontrino non viene mai
stampato due volte.

> **Stato: pre-1.0.** Non ancora validato su hardware reale. Il protocollo «Custom DLL» è sperimentale. Fino alla 1.0 le
> versioni minori possono contenere modifiche incompatibili.

## Avvertenze

Progetto indipendente e non ufficiale, **non affiliato, approvato né supportato da Custom S.p.A.** o da altri produttori di
stampanti. È fornito «così com'è», senza alcuna garanzia (vedi [LICENSE](LICENSE)). Il dispositivo fiscale certificato è il
registratore telematico: questo software gli invia solo comandi. Se e come puoi usarlo nella tua attività, e quali sono i tuoi
obblighi (fiscali, tributari, privacy), sono domande da porre al tuo consulente: nulla qui è una consulenza legale o fiscale.

## Installazione

Scarica l'ultima versione dalla [pagina delle release](https://github.com/lucaoliano/fiscal-printer-agent/releases):

- **Windows**: esegui `Setup.exe` (installer Squirrel). L'agent parte a ogni accesso e resta nell'area di notifica.
- **macOS**: decomprimi e sposta l'app in Applicazioni (uso di sviluppo e prova; la build può non essere firmata: in tal caso
  macOS chiede di confermare il primo avvio).

Per compilare dai sorgenti vedi [CONTRIBUTING.md](CONTRIBUTING.md).

## Configurazione

Clicca l'icona nella tray (o «Impostazioni…» nel suo menu) per aprire la finestra delle impostazioni. Si apre da sola al primo
avvio o quando qualcosa richiede attenzione. L'interfaccia (tray, impostazioni, finestre di dialogo) segue la lingua del
sistema: italiano se è la lingua preferita, inglese altrimenti. L'API locale risponde con messaggi in italiano per
impostazione predefinita, in inglese se la richiesta invia `Accept-Language: en` (vedi [docs/api.md](docs/api.md)).

| Impostazione          | Note                                                                                                                                                                                                                                                |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modello di stampante  | Per ora «Custom RT».                                                                                                                                                                                                                                |
| Collegamento          | Ethernet (indirizzo IP e porta, predefinita 9100) oppure seriale/USB (porta e velocità).                                                                                                                                                            |
| **Protocollo**        | `Custom` o `Custom DLL`. Deve essere lo stesso programmato nella stampante, menu (910) PARAMETRI COMUNICAZ. → PROTOCOLLO. Custom DLL è sperimentale.                                                                                                |
| Forme di pagamento    | Facoltative: numeri (1-10) programmati nella stampante per «carta», «buono o gift card» e «altro».                                                                                                                                                  |
| Porta dell'agent      | Predefinita `47821`, da 1024 a 65535.                                                                                                                                                                                                               |
| Indirizzi autorizzati | Indirizzi dell'applicazione web che possono chiamare l'agent da un browser, uno per riga, es. `https://app.example.com` (solo https; http solo per `localhost`). Vuoto in partenza: nessun browser può chiamare l'agent finché non ne aggiungi uno. |
| Token di accesso      | Segreto casuale che l'applicazione web invia come `Authorization: Bearer <token>`. Rigenerandolo, il vecchio smette subito di funzionare.                                                                                                           |

«Verifica collegamento» prova la stampante. Le impostazioni stanno in `settings.json` nella cartella dei dati (leggibile solo
dal tuo utente).

### Importazione da RX Configurator (sola lettura)

Nella finestra impostazioni, il pulsante «Importa configurazioni» legge l'export XML delle impostazioni di RX Configurator e
propone il collegamento (canale, indirizzo IP, porta, velocità seriale), il protocollo e le forme di pagamento «carta» e
«altro». Il file viene solo letto, nel processo principale: nulla viene scritto sulla stampante e nulla viene salvato in
automatico (controlla il modulo compilato e premi «Salva»). Il suo contenuto non viene copiato, scritto nei log né inviato
alla finestra: arriva solo la proposta. Sono rifiutati i file oltre 2 MB, quelli non in UTF-8 e quelli con DOCTYPE, commenti o
istruzioni di elaborazione. L'import riparte dai valori salvati nei campi della stampante: le modifiche non ancora salvate in quei campi vanno rifatte. Se il file non ha forme di pagamento utilizzabili, i menu «carta» e «altro» restano su «— nessuna —» e salvando si toglie l'indice già salvato.

- Se il file indica CUSTOM DLL, il protocollo è proposto così com'è. NONE e XON-XOFF non sono supportati: scegli il protocollo a mano.
- Il canale «automatico» nel file lascia la scelta aperta: se il file ha un indirizzo IP, il modulo parte da Ethernet con IP e
  porta compilati (puoi passare a seriale). Se nel file il DHCP è attivo, l'indirizzo IP può non valere più.
- Le forme di pagamento «carta» e «altro» sono due menu a tendina con le forme utilizzabili del file (elettroniche per
  «carta», non elettroniche per «altro»). «carta» parte da CARTA DI CREDITO, altrimenti dalla prima forma elettronica; «altro» parte da
  PAGAMENTO GENERICO se presente, altrimenti da «— nessuna —». Un messaggio ti chiede di rivederle. Quali flag scegliere e come abbinarle alle forme di pagamento del
  gestionale sono domande per il tuo consulente.

### Variabili d'ambiente

| Variabile                        | Effetto                                                                                                      |
| :------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| `FISCAL_AGENT_DATA_DIR`          | Cartella di `settings.json`, `journal.jsonl` e `agent.log`. Predefinita: la cartella dati dell'applicazione. |
| `FISCAL_AGENT_DISABLE_UPDATES=1` | Disattiva gli aggiornamenti automatici.                                                                      |
| `FISCAL_AGENT_MACOS_SIGNED=1`    | Consente gli aggiornamenti automatici su macOS. Da impostare solo per build firmate e notarizzate.           |

## API locale

In sintesi: `GET /api/v1/health | info | status | rt-status`, `POST /api/v1/receipt | refund | void | z-report | x-report | test-print | non-fiscal`,
`GET /api/v1/operations/{key}`, `POST /api/v1/operations/{key}/resolve`. Riferimento completo: [docs/api.md](docs/api.md)
(in inglese).

```sh
curl -X POST http://127.0.0.1:47821/api/v1/receipt \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: vendita-0001" -H "Content-Type: application/json" \
  -d '{"lines":[{"description":"Articolo","quantity":1,"unitPriceCents":1000,"vatRatePercent":22}],
       "payments":[{"method":"cash","amountCents":1000}]}'
```

## Sicurezza

- **Solo loopback**: il server ascolta su `127.0.0.1`, non sulla rete del negozio.
- **Token**: ogni endpoint tranne `health` richiede il token (confronto a tempo costante).
- **Origini autorizzate e controllo dell'Host**: i browser sono accettati solo dalle origini configurate e solo con un `Host`
  di loopback (protezione dal DNS rebinding). I preflight Private Network Access ricevono risposta.
- **Idempotency-Key**: ogni operazione porta una chiave. La stessa chiave non stampa mai due volte: le ripetizioni restituiscono
  l'esito salvato. Se l'esito è ignoto (timeout, arresto anomalo), la chiave resta bloccata finché qualcuno verifica cosa ha
  emesso la stampante e chiama `resolve`.
- **Nessun dato del cliente nei log**; il journal conserva solo chiavi, tipi, stati e numeri di risultato.
- La finestra impostazioni è una pagina isolata (sandbox) con un IPC minimo; nelle build installate strumenti per sviluppatori
  e ricarica sono disattivati.

Segnala le vulnerabilità in privato: vedi [SECURITY.md](SECURITY.md).

## Aggiornamenti

Le build installate cercano aggiornamenti poco dopo l'avvio e poi ogni 6 ore, tramite
[update.electronjs.org](https://update.electronjs.org) (release di GitHub), e scaricano in background. Windows è supportato;
macOS solo per build firmate e notarizzate con `FISCAL_AGENT_MACOS_SIGNED=1`. Gli aggiornamenti sono spenti nelle build di
sviluppo e con `FISCAL_AGENT_DISABLE_UPDATES=1`. Poiché l'agent comanda un registratore fiscale, **non si riavvia mai da solo**:
quando un aggiornamento è scaricato la tray mostra «Aggiornamento pronto: si installa al prossimo avvio» e «Riavvia e aggiorna»,
che rifiuta finché un comando è in corso o finché c'è un'operazione in sospeso o con esito ignoto. Altrimenti l'aggiornamento
si applica al successivo avvio dell'agent. Dalla tray, «Verifica aggiornamenti» avvia un controllo subito (la voce è presente solo quando gli aggiornamenti sono attivi). Un controllo fallito (rete assente, release non ancora pubblicata) è solo una riga
in `agent.log`.

## Firma del codice (per chi mantiene il progetto)

Le build di release sono firmate solo se i segreti esistono nel repository GitHub; altrimenti non sono firmate. Vedi
[CONTRIBUTING.md](CONTRIBUTING.md#releasing-maintainer). Se ti servono binari firmati per la tua installazione è una domanda da
porre al tuo consulente informatico.

## Licenza

[MIT](LICENSE) © 2026 Luca Oliano
