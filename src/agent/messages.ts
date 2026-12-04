/**
 * Message catalog: one key per message, each with its Italian and English text. A missing translation is a
 * compile error. `{name}` marks a parameter; both languages must use the same parameters (a test checks it).
 * Italian is the reference text (and the default language of the HTTP API).
 * Rules: name the problem and the fix, no internal names; legal or fiscal points are questions for one's own
 * consultant, never asserted obligations.
 */
interface Entry {
  readonly it: string;
  readonly en: string;
}

export const MESSAGES = {
  // --- application ---
  'app.name': { it: 'Agent stampante fiscale', en: 'Fiscal printer agent' },

  // --- request validation (HTTP API) ---
  'validation.request': { it: 'Richiesta', en: 'Request' },
  'validation.expectedObject': {
    it: '{what}: atteso un oggetto.',
    en: '{what}: an object is expected.',
  },
  'validation.unknownField': {
    it: '{what}: campo non previsto «{field}».',
    en: '{what}: unexpected field «{field}».',
  },
  'validation.amount': {
    it: '{what}: serve un importo intero in centesimi tra {min} e {max}.',
    en: '{what}: an integer amount in cents between {min} and {max} is required.',
  },
  'validation.expectedText': {
    it: '{what}: atteso un testo.',
    en: '{what}: a text is expected.',
  },
  'validation.textLength': {
    it: '{what}: da 1 a {max} caratteri.',
    en: '{what}: must be 1 to {max} characters long.',
  },
  'validation.controlChars': {
    it: '{what}: contiene caratteri non stampabili.',
    en: '{what}: contains non-printable characters.',
  },
  'validation.arrayLength': {
    it: '{what}: servono da {min} a {max} elementi.',
    en: '{what}: {min} to {max} items are required.',
  },
  'validation.quantity': {
    it: '{what}.quantity: serve una quantità maggiore di zero, con al massimo 3 decimali.',
    en: '{what}.quantity: a quantity greater than zero is required, with at most 3 decimals.',
  },
  'validation.vatRate': {
    it: "{what}.vatRatePercent: serve un'aliquota tra 0 e 100, con al massimo 2 decimali.",
    en: '{what}.vatRatePercent: a rate between 0 and 100 is required, with at most 2 decimals.',
  },
  'validation.total': {
    it: 'Totale non valido: serve un importo tra 1 e {max} centesimi.',
    en: 'Invalid total: an amount between 1 and {max} cents is required.',
  },
  'validation.paymentMethod': {
    it: '{what}.method: usa {methods}.',
    en: '{what}.method: use {methods}.',
  },
  'validation.paymentsShort': {
    it: 'I pagamenti ({paid}) non coprono il totale ({total}) in centesimi.',
    en: 'The payments ({paid}) do not cover the total ({total}), in cents.',
  },
  'validation.paymentSuperfluous': {
    it: 'Un pagamento è superfluo: i pagamenti precedenti coprono già il totale.',
    en: 'A payment is not needed: the previous payments already cover the total.',
  },
  'validation.changeOnlyCash': {
    it: "L'eccedenza sul totale può essere solo resto di un pagamento in contanti.",
    en: 'Any amount above the total can only be change from a cash payment.',
  },
  'validation.barcode': {
    it: 'barcode: serve un codice EAN-13 di 13 cifre con la cifra di controllo corretta.',
    en: 'barcode: a 13-digit EAN-13 code with a correct check digit is required.',
  },
  'validation.lotteryCode': {
    it: 'lotteryCode: servono 8 caratteri alfanumerici maiuscoli.',
    en: 'lotteryCode: 8 uppercase letters or digits are required.',
  },
  'validation.fiscalCode': {
    it: 'fiscalCode: servono 16 caratteri alfanumerici maiuscoli.',
    en: 'fiscalCode: 16 uppercase letters or digits are required.',
  },
  'validation.referenceInt': {
    it: 'reference.{what}: serve un numero intero positivo.',
    en: 'reference.{what}: a positive whole number is required.',
  },
  'validation.referenceDate': {
    it: 'reference.date: serve una data nel formato AAAA-MM-GG.',
    en: 'reference.date: a date in the format YYYY-MM-DD is required.',
  },
  'validation.referenceSerial': {
    it: 'reference.deviceSerial: serve la matricola del registratore (lettere e cifre).',
    en: "reference.deviceSerial: the printer's serial number is required (letters and digits).",
  },
  'validation.printedFlag': {
    it: 'printed: serve true o false.',
    en: 'printed: true or false is required.',
  },
  'validation.resultNotAllowed': {
    it: 'result: non va indicato quando il documento non è stato emesso.',
    en: 'result: must not be given when the document was not issued.',
  },
  'validation.resultMissing': {
    it: 'result: indica i dati del documento emesso.',
    en: 'result: give the details of the issued document.',
  },
  'validation.resultFields': {
    it: 'result: ammessi al massimo 10 campi numerici o testuali.',
    en: 'result: at most 10 numeric or text fields are allowed.',
  },

  // --- HTTP API ---
  'http.hostNotAllowed': {
    it: 'Host non consentito.',
    en: 'Host not allowed.',
  },
  'http.originNotAllowed': {
    it: "Origine non autorizzata: aggiungila nelle impostazioni dell'agent.",
    en: "Origin not authorized: add it in the agent's settings.",
  },
  'http.unauthorized': {
    it: 'Token mancante o non valido.',
    en: 'Token missing or not valid.',
  },
  'http.internal': {
    it: "Errore interno dell'agent.",
    en: 'Internal error of the agent.',
  },
  'http.operationKeyInvalid': {
    it: "Chiave dell'operazione non valida.",
    en: 'Operation key not valid.',
  },
  'http.operationNotFound': {
    it: 'Operazione non trovata.',
    en: 'Operation not found.',
  },
  'http.resourceNotFound': {
    it: 'Risorsa non trovata.',
    en: 'Resource not found.',
  },
  'http.idempotencyKeyRequired': {
    it: "Serve l'intestazione Idempotency-Key (da 8 a 128 caratteri: lettere, cifre, . _ : -), per esempio l'id della vendita.",
    en: 'The Idempotency-Key header is required (8 to 128 characters: letters, digits, . _ : -), for example the sale id.',
  },
  'http.payloadTooLarge': {
    it: 'Richiesta troppo grande.',
    en: 'Request too large.',
  },
  'http.unsupportedMediaType': {
    it: 'Il corpo deve essere application/json.',
    en: 'The body must be application/json.',
  },
  'http.invalidJson': {
    it: 'Il corpo non è un JSON valido.',
    en: 'The body is not valid JSON.',
  },
  'http.portInUse': {
    it: "La porta {port} è già in uso: cambiala nelle impostazioni o chiudi l'altro programma.",
    en: 'Port {port} is already in use: change it in the settings or close the other program.',
  },
  'http.unsupportedCapability': {
    it: 'Questa stampante non supporta {what}.',
    en: 'This printer does not support {what}.',
  },
  'http.capabilityRefunds': { it: 'i resi', en: 'refunds' },
  'http.capabilityVoids': { it: 'gli annulli', en: 'voids' },
  'http.capabilityXReport': { it: 'il rapporto X', en: 'the X report' },
  'http.capabilityTestPrint': {
    it: 'la stampa di prova',
    en: 'the test print',
  },
  'http.capabilityNonFiscal': {
    it: 'i documenti non fiscali',
    en: 'non-fiscal documents',
  },
  'http.capabilityRtStatus': {
    it: 'la lettura dello stato del registratore',
    en: 'reading the recorder status',
  },

  // --- agent and journal ---
  'agent.operationRunning': {
    it: "Un'operazione con questa chiave è già in corso.",
    en: 'An operation with this key is already in progress.',
  },
  'agent.operationUnknown': {
    it: "L'esito dell'operazione precedente con questa chiave è ignoto: controlla cosa ha emesso il registratore e riconciliala.",
    en: 'The outcome of the previous operation with this key is unknown: check what the printer issued and reconcile it.',
  },
  'agent.printerNotSupported': {
    it: 'Stampante non supportata: {id}.',
    en: 'Printer not supported: {id}.',
  },
  'agent.notConfigured': {
    it: "Nessuna stampante configurata: apri le impostazioni dell'agent.",
    en: "No printer configured: open the agent's settings.",
  },
  'agent.unreachable': {
    it: 'Stampante non raggiungibile.',
    en: 'Printer not reachable.',
  },
  'agent.unexpected': {
    it: "Errore imprevisto durante l'operazione sul registratore.",
    en: 'Unexpected error during the operation on the printer.',
  },
  'journal.keyReusedKind': {
    it: 'La chiave di idempotenza è già stata usata per un altro tipo di operazione.',
    en: 'The idempotency key has already been used for another type of operation.',
  },
  'journal.keyReusedContent': {
    it: 'La chiave di idempotenza è già stata usata con contenuto diverso.',
    en: 'The idempotency key has already been used with different content.',
  },
  'journal.notUnknown': {
    it: 'Solo le operazioni con esito ignoto possono essere riconciliate.',
    en: 'Only operations with an unknown outcome can be reconciled.',
  },

  // --- runtime (settings and connection check) ---
  'runtime.chooseFirst': {
    it: 'Scegli e salva una stampante prima di verificare.',
    en: 'Choose and save a printer before checking.',
  },
  'runtime.ready': { it: 'Stampante pronta.', en: 'Printer ready.' },
  'runtime.busy': {
    it: 'La stampante sta lavorando: riprova tra poco.',
    en: 'The printer is busy: try again in a moment.',
  },
  'runtime.offline': {
    it: 'La stampante non risponde: controlla cavo, indirizzo e che sia accesa.',
    en: 'The printer does not answer: check the cable, the address and that it is switched on.',
  },
  'runtime.paperOut': {
    it: 'Carta esaurita: sostituisci il rotolo.',
    en: 'Out of paper: replace the roll.',
  },
  'runtime.coverOpen': {
    it: 'Coperchio aperto: chiudilo.',
    en: 'Cover open: close it.',
  },
  'runtime.deviceError': {
    it: 'La stampante segnala un errore.',
    en: 'The printer reports an error.',
  },
  'runtime.checkFailed': {
    it: 'Verifica non riuscita.',
    en: 'The check did not succeed.',
  },
  'runtime.invalidPort': {
    it: "Porta dell'agent non valida: serve un numero da {min} a {max}.",
    en: 'Invalid agent port: a number from {min} to {max} is required.',
  },
  'runtime.tokenTooShort': {
    it: 'Il token deve avere almeno 16 caratteri: rigeneralo.',
    en: 'The token must be at least 16 characters long: regenerate it.',
  },
  'runtime.tooManyOrigins': {
    it: 'Al massimo {max} origini autorizzate.',
    en: 'At most {max} authorized origins.',
  },
  'runtime.printerNotSupported': {
    it: 'Stampante non supportata.',
    en: 'Printer not supported.',
  },
  'runtime.originUnparsable': {
    it: 'Origine non valida: «{origin}». Esempio: https://gestionale.example',
    en: 'Invalid origin: «{origin}». Example: https://webapp.example',
  },
  'runtime.originInvalid': {
    it: 'Origine non valida: «{origin}». Indica schema e dominio senza percorso, con https (esempio: https://gestionale.example).',
    en: 'Invalid origin: «{origin}». Give scheme and domain without a path, using https (example: https://webapp.example).',
  },

  // --- Custom RT driver ---
  'custom.field.connection': { it: 'Collegamento', en: 'Connection' },
  'custom.option.tcp': { it: 'Ethernet (TCP/IP)', en: 'Ethernet (TCP/IP)' },
  'custom.option.serial': {
    it: 'Porta seriale / USB',
    en: 'Serial port / USB',
  },
  'custom.field.host': { it: 'Indirizzo IP', en: 'IP address' },
  'custom.field.port': { it: 'Porta', en: 'Port' },
  'custom.field.path': { it: 'Porta seriale', en: 'Serial port' },
  'custom.field.baudRate': { it: 'Velocità (baud)', en: 'Speed (baud)' },
  'custom.field.protocol': { it: 'Protocollo', en: 'Protocol' },
  'custom.option.protocolCustom': { it: 'Custom', en: 'Custom' },
  'custom.option.protocolCustomDll': { it: 'Custom DLL', en: 'Custom DLL' },
  'custom.hint.protocol': {
    it: 'Scegli il valore mostrato nel menu di programmazione della stampante, in (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.',
    en: "Choose the value shown in the printer's programming menu, at (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.",
  },
  'custom.field.cardPayment': {
    it: 'Forma di pagamento «carta» (1-10)',
    en: 'Payment method «card» (1-10)',
  },
  'custom.field.voucherPayment': {
    it: 'Forma di pagamento «buono o gift card» (1-10)',
    en: 'Payment method «voucher or gift card» (1-10)',
  },
  'custom.field.otherPayment': {
    it: 'Forma di pagamento «altro» (1-10)',
    en: 'Payment method «other» (1-10)',
  },
  'custom.name.cardPayment': {
    it: 'Forma di pagamento «carta»',
    en: 'Payment method «card»',
  },
  'custom.name.voucherPayment': {
    it: 'Forma di pagamento «buono»',
    en: 'Payment method «voucher»',
  },
  'custom.name.otherPayment': {
    it: 'Forma di pagamento «altro»',
    en: 'Payment method «other»',
  },
  'custom.paymentIdInvalid': {
    it: '{what}: serve un numero da 1 a 10, come programmato nella stampante.',
    en: '{what}: a number from 1 to 10 is required, as programmed in the printer.',
  },
  'custom.serialInvalid': {
    it: "Porta seriale non valida: scegli una porta dall'elenco (per esempio /dev/ttyACM0 o COM3).",
    en: 'Invalid serial port: choose a port from the list (for example /dev/ttyACM0 or COM3).',
  },
  'custom.baudInvalid': {
    it: 'Velocità non valida: usa {rates} baud.',
    en: 'Invalid speed: use {rates} baud.',
  },
  'custom.connectionInvalid': {
    it: 'Collegamento non valido: scegli Ethernet o porta seriale.',
    en: 'Invalid connection: choose Ethernet or serial port.',
  },
  'custom.hostInvalid': {
    it: 'Indirizzo della stampante non valido: indica un indirizzo IP o un nome, senza http:// né porta.',
    en: 'Invalid printer address: give an IP address or a name, without http:// or a port.',
  },
  'custom.portInvalid': {
    it: 'Porta non valida: serve un numero da 1 a 65535.',
    en: 'Invalid port: a number from 1 to 65535 is required.',
  },
  'custom.protocolInvalid': {
    it: 'Protocollo non valido: scegli «Custom» o «Custom DLL», come impostato nella stampante.',
    en: 'Invalid protocol: choose «Custom» or «Custom DLL», as set in the printer.',
  },
  'custom.unreachableTcp': {
    it: 'Stampante non raggiungibile su {host}:{port}.',
    en: 'Printer not reachable at {host}:{port}.',
  },
  'custom.unreachableSerial': {
    it: 'Stampante non raggiungibile sulla porta seriale {path}: controlla il cavo e che nessun altro programma la usi.',
    en: 'Printer not reachable on serial port {path}: check the cable and that no other program is using it.',
  },
  'custom.unreachableProtocol': {
    it: '{base} Se la stampante è accesa e il collegamento è giusto, controlla che «Protocollo» sia lo stesso impostato nella stampante, in (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.',
    en: '{base} If the printer is on and the connection is right, check that «Protocol» is the same as set in the printer, at (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.',
  },
  'custom.notConnected': {
    it: 'Stampante non connessa.',
    en: 'Printer not connected.',
  },
  'custom.refusedByPrinter': {
    it: 'rifiutato dal registratore',
    en: 'refused by the printer',
  },
  'custom.operationRefused': {
    it: 'Operazione rifiutata dal registratore: {reason}.',
    en: 'Operation refused by the printer: {reason}.',
  },
  'custom.dataRejected': {
    it: 'Dati non accettati dal registratore: {reason}',
    en: 'Data not accepted by the printer: {reason}',
  },
  'custom.noAnswerNothingIssued': {
    it: 'La stampante non risponde: nessun documento è stato emesso, riprova.',
    en: 'The printer does not answer: no document was issued, try again.',
  },
  'custom.unexpectedBeforePayment': {
    it: 'Errore imprevisto prima del pagamento: nessun documento emesso.',
    en: 'Unexpected error before payment: no document was issued.',
  },
  'custom.unknownOutcome': {
    it: "Non è noto se il documento sia stato emesso: controlla lo scontrino stampato e riconcilia l'operazione.",
    en: 'It is not known whether the document was issued: check the printed receipt and reconcile the operation.',
  },
  'custom.refundNotDone': {
    it: 'Reso non eseguito: {reason}.',
    en: 'Refund not done: {reason}.',
  },
  'custom.voidNotDone': {
    it: 'Annullo non eseguito: {reason}.',
    en: 'Void not done: {reason}.',
  },
  'custom.vatZero': {
    it: 'Aliquota 0%: la gestione di esenti e non imponibili va configurata con un reparto.',
    en: 'Rate 0%: exempt and non-taxable items must be set up with a department.',
  },
  'custom.vatNotProgrammed': {
    it: "L'aliquota IVA {rate}% non è programmata nella stampante.",
    en: 'The VAT rate {rate}% is not programmed in the printer.',
  },
  'custom.cardNotConfigured': {
    it: 'Pagamento con carta non configurato: indica nelle impostazioni la forma di pagamento programmata nella stampante.',
    en: 'Card payment not set up: give in the settings the payment method programmed in the printer.',
  },
  'custom.voucherNotConfigured': {
    it: 'Pagamento con buono non configurato: indica nelle impostazioni la forma di pagamento programmata nella stampante.',
    en: 'Voucher payment not set up: give in the settings the payment method programmed in the printer.',
  },
  'custom.otherNotConfigured': {
    it: 'Pagamento altro non configurato: indica nelle impostazioni la forma di pagamento programmata nella stampante.',
    en: 'Payment «other» not set up: give in the settings the payment method programmed in the printer.',
  },
  // Descriptions of the printer's error codes (the library's Italian wording is the reference).
  'custom.err.tech': {
    it: 'Errore tecnico della stampante: richiesta assistenza tecnica',
    en: 'Technical error of the printer: technical support is needed',
  },
  'custom.err.illegal': {
    it: 'Comando o parametro non valido',
    en: 'Invalid command or parameter',
  },
  'custom.err.state': {
    it: 'Stato della stampante non valido per il comando richiesto',
    en: 'The printer is in a state that does not allow this command',
  },
  'custom.err.word': {
    it: 'Parola o testo non consentito',
    en: 'Word or text not allowed',
  },
  'custom.err.busy': {
    it: 'Stampante occupata: riprovare più tardi',
    en: 'Printer busy: try again later',
  },
  'custom.err.totalOverflow': {
    it: 'Totale dello scontrino oltre il limite consentito',
    en: 'Receipt total above the allowed limit',
  },
  'custom.err.itemAmount': {
    it: 'Importo articolo non valido',
    en: 'Invalid item amount',
  },
  'custom.err.date': {
    it: 'Data o ora non valida',
    en: 'Invalid date or time',
  },
  'custom.err.paperEmpty': { it: 'Carta esaurita', en: 'Out of paper' },
  'custom.err.missingDevices': {
    it: 'Periferica o dispositivo mancante',
    en: 'Peripheral or device missing',
  },
  'custom.err.communication': {
    it: 'Stampante non raggiungibile o fuori linea',
    en: 'Printer not reachable or offline',
  },
  'custom.err.negativeTotal': {
    it: 'Totale negativo non consentito',
    en: 'Negative total not allowed',
  },
  'custom.err.memoryDisconnected': {
    it: 'Memoria fiscale scollegata',
    en: 'Fiscal memory disconnected',
  },
  'custom.err.memoryFull': {
    it: 'Memoria fiscale piena',
    en: 'Fiscal memory full',
  },
  'custom.err.coverOpen': { it: 'Coperchio aperto', en: 'Cover open' },
  'custom.err.internalExtended': {
    it: 'Errore esteso interno (richiede lettura codice esteso)',
    en: 'Internal extended error (the extended code must be read)',
  },
  'custom.err.generic': {
    it: 'Errore stampante fiscale Custom: {code}',
    en: 'Custom fiscal printer error: {code}',
  },
  'custom.err.withExtended': {
    it: '{description} [Codice esteso: {code}]',
    en: '{description} [Extended code: {code}]',
  },

  // --- tray, dialogs, menus (main process) ---
  'tray.serverDown': { it: 'Server non attivo', en: 'Server not running' },
  'tray.active': {
    it: 'Attivo su 127.0.0.1:{port}',
    en: 'Running on 127.0.0.1:{port}',
  },
  'tray.noPrinter': {
    it: 'Nessuna stampante configurata',
    en: 'No printer configured',
  },
  'tray.printerReconfigure': {
    it: 'Stampante da riconfigurare',
    en: 'Printer needs to be set up again',
  },
  'tray.unresolved': {
    it: '{count} operazioni da riconciliare',
    en: '{count} operations to reconcile',
  },
  'tray.unresolvedOne': {
    it: '1 operazione da riconciliare',
    en: '1 operation to reconcile',
  },
  'tray.updateReady': {
    it: 'Aggiornamento pronto: si installa al prossimo avvio',
    en: 'Update ready: it installs at the next start',
  },
  'tray.restartUpdate': { it: 'Riavvia e aggiorna', en: 'Restart and update' },
  'tray.checkUpdates': {
    it: 'Verifica aggiornamenti',
    en: 'Check for updates',
  },
  'tray.checkingUpdates': {
    it: 'Ricerca aggiornamenti in corso…',
    en: 'Checking for updates…',
  },
  'tray.settings': { it: 'Impostazioni…', en: 'Settings…' },
  'tray.quit': { it: 'Esci', en: 'Quit' },
  'dialog.updateNotInstalled': {
    it: 'Aggiornamento non installato adesso',
    en: 'Update not installed now',
  },
  'dialog.ok': { it: 'OK', en: 'OK' },
  'main.operationFailed': {
    it: 'Operazione non riuscita: i dettagli sono nel file agent.log.',
    en: 'The operation did not succeed: details are in the agent.log file.',
  },
  'menu.about': { it: 'Informazioni su {appName}', en: 'About {appName}' },
  'menu.hide': { it: 'Nascondi {appName}', en: 'Hide {appName}' },
  'menu.hideOthers': { it: 'Nascondi altre', en: 'Hide Others' },
  'menu.showAll': { it: 'Mostra tutte', en: 'Show All' },
  'menu.quit': { it: 'Esci da {appName}', en: 'Quit {appName}' },
  'menu.edit': { it: 'Modifica', en: 'Edit' },
  'menu.undo': { it: 'Annulla', en: 'Undo' },
  'menu.redo': { it: 'Ripeti', en: 'Redo' },
  'menu.cut': { it: 'Taglia', en: 'Cut' },
  'menu.copy': { it: 'Copia', en: 'Copy' },
  'menu.paste': { it: 'Incolla', en: 'Paste' },
  'menu.selectAll': { it: 'Seleziona tutto', en: 'Select All' },

  // --- updater ---
  'updater.nothingReady': {
    it: 'Nessun aggiornamento pronto.',
    en: 'No update is ready.',
  },
  'updater.busy': {
    it: "Il registratore sta lavorando: riprova tra poco, oppure chiudi l'agent quando hai finito.",
    en: 'The printer is working: try again in a moment, or close the agent when you are done.',
  },
  'updater.unknownOperations': {
    it: 'Ci sono operazioni con esito ignoto: riconciliale dal gestionale, poi riprova. Intanto l’aggiornamento si installa al prossimo avvio.',
    en: 'There are operations with an unknown outcome: reconcile them from the web app, then try again. Meanwhile the update installs at the next start.',
  },
  'updater.restartFailed': {
    it: 'Non riesco a riavviare per aggiornare: l’aggiornamento si installerà al prossimo avvio.',
    en: 'Could not restart to update: the update will install at the next start.',
  },

  // --- IPC requests from the settings window ---
  'ipc.invalidRequest': { it: 'Richiesta non valida.', en: 'Invalid request.' },
  'ipc.invalidPrinter': { it: 'Stampante non valida.', en: 'Invalid printer.' },
  'ipc.invalidConfig': {
    it: 'Configurazione non valida.',
    en: 'Invalid configuration.',
  },
  'ipc.invalidPort': { it: 'Porta non valida.', en: 'Invalid port.' },
  'ipc.invalidOrigins': { it: 'Origini non valide.', en: 'Invalid origins.' },

  // --- settings window ---
  'ui.intro': {
    it: 'Collega il gestionale al registratore telematico di questo computer.',
    en: "Connects the web app to this computer's fiscal printer (RT).",
  },
  'ui.printer': { it: 'Stampante', en: 'Printer' },
  'ui.model': { it: 'Modello', en: 'Model' },
  'ui.noPrinter': { it: 'Nessuna stampante', en: 'No printer' },
  'ui.check': { it: 'Verifica collegamento', en: 'Check connection' },
  'ui.connection': {
    it: 'Collegamento con il gestionale',
    en: 'Connection with the web app',
  },
  'ui.port': { it: "Porta dell'agent", en: 'Agent port' },
  'ui.origins': {
    it: 'Indirizzi del gestionale autorizzati (uno per riga)',
    en: 'Authorized web app addresses (one per line)',
  },
  'ui.token': { it: 'Token di accesso', en: 'Access token' },
  'ui.copy': { it: 'Copia', en: 'Copy' },
  'ui.regenerate': { it: 'Rigenera', en: 'Regenerate' },
  'ui.tokenNote': {
    it: 'Il gestionale deve inviare il token in ogni richiesta. Rigenerandolo, quello vecchio smette di funzionare subito.',
    en: 'The web app must send the token with every request. When you regenerate it, the old one stops working immediately.',
  },
  'ui.save': { it: 'Salva', en: 'Save' },
  'ui.serverDown': {
    it: "Il server dell'agent non è attivo: {reason}",
    en: 'The agent server is not running: {reason}',
  },
  'ui.active': {
    it: 'Agent attivo su http://127.0.0.1:{port}',
    en: 'Agent running on http://127.0.0.1:{port}',
  },
  'ui.printerUnusable': {
    it: 'La stampante salvata non è utilizzabile: {reason}',
    en: 'The saved printer cannot be used: {reason}',
  },
  'ui.unresolvedOne': {
    it: '{count} operazione ha esito ignoto: controlla gli scontrini stampati e riconciliale dal gestionale prima di ripetere la vendita.',
    en: '{count} operation has an unknown outcome: check the printed receipts and reconcile it from the web app before repeating the sale.',
  },
  'ui.unresolvedMany': {
    it: '{count} operazioni hanno esito ignoto: controlla gli scontrini stampati e riconciliale dal gestionale prima di ripetere la vendita.',
    en: '{count} operations have an unknown outcome: check the printed receipts and reconcile them from the web app before repeating the sale.',
  },
  'ui.optional': { it: '(facoltativo)', en: '(optional)' },
  'ui.refreshPorts': { it: 'Aggiorna elenco', en: 'Refresh list' },
  'ui.portNotFound': { it: '(non trovata)', en: '(not found)' },
  'ui.noPorts': {
    it: 'Nessuna porta trovata: collega la stampante e aggiorna',
    en: 'No port found: connect the printer and refresh',
  },
  'ui.saving': { it: 'Salvataggio…', en: 'Saving…' },
  'ui.saved': { it: 'Impostazioni salvate.', en: 'Settings saved.' },
  'ui.checking': { it: 'Verifica in corso…', en: 'Checking…' },
  'ui.tokenCopied': { it: 'Token copiato.', en: 'Token copied.' },
  'ui.confirmRegenerate': {
    it: 'Rigenerare il token? Il gestionale smetterà di funzionare finché non lo aggiorni.',
    en: 'Regenerate the token? The web app will stop working until you update it.',
  },
  'ui.tokenRegenerated': {
    it: 'Nuovo token generato: aggiornalo nel gestionale.',
    en: 'New token generated: update it in the web app.',
  },
  'ui.testPrint': { it: 'Stampa di prova', en: 'Test print' },
  'ui.testPrintHint': {
    it: 'Stampa un breve documento non fiscale per controllare il collegamento e la carta. Non ha valore fiscale e non modifica i totali. Usa le impostazioni salvate.',
    en: 'Prints a short non-fiscal document to check the connection and the paper. It has no fiscal value and does not change the totals. It uses the saved settings.',
  },
  'ui.testPrinting': { it: 'Stampa in corso…', en: 'Printing…' },
  'ui.testPrintDone': {
    it: 'Stampa di prova inviata: controlla il documento uscito dalla stampante.',
    en: 'Test print sent: check the document that came out of the printer.',
  },
  'ui.rtTitle': { it: 'Stato registratore', en: 'Recorder status' },
  'ui.rtRefresh': { it: 'Aggiorna', en: 'Refresh' },
  'ui.rtReading': { it: 'Lettura in corso…', en: 'Reading…' },
  'ui.rtIntro': {
    it: 'Legge dal registratore telematico lo stato di servizio, la memoria del giornale e l’ultimo invio all’Agenzia delle Entrate.',
    en: 'Reads the in-service state, the journal memory and the last transmission to the tax authority from the fiscal recorder.',
  },
  'ui.rtNeedsPrinter': {
    it: 'Scegli e salva una stampante per leggerne lo stato.',
    en: 'Choose and save a printer to read its status.',
  },
  'ui.rtBusy': {
    it: 'Il registratore sta lavorando: riprova tra poco.',
    en: 'The recorder is busy: try again in a moment.',
  },
  'ui.rtOffline': {
    it: 'Il registratore non risponde: controlla cavo, indirizzo e che sia acceso.',
    en: 'The recorder does not answer: check the cable, the address and that it is switched on.',
  },
  'ui.rtNotRt': {
    it: 'Questo apparecchio non risponde come registratore telematico: controlla il modello scelto.',
    en: 'This device does not answer as a fiscal recorder: check the selected model.',
  },
  'ui.rtInService': { it: 'In servizio: sì', en: 'In service: yes' },
  'ui.rtNotInService': {
    it: 'Non in servizio: chiedi al tecnico del registratore.',
    en: 'Not in service: ask the recorder’s technician.',
  },
  'ui.rtTrainingOn': {
    it: 'ATTENZIONE: modalità addestramento attiva. I documenti emessi non hanno valore fiscale: chiedi al tecnico di disattivarla.',
    en: 'WARNING: training mode is on. Documents issued have no fiscal value: ask the technician to turn it off.',
  },
  'ui.rtTrainingOff': {
    it: 'Modalità addestramento: no',
    en: 'Training mode: off',
  },
  'ui.rtJournalPercent': {
    it: 'Memoria del giornale elettronico: {percent}% usata',
    en: 'Electronic journal memory: {percent}% used',
  },
  'ui.rtJournalHigh': {
    it: 'La memoria del giornale è quasi piena. Al tuo consulente o al tecnico: come si procede prima che si esaurisca?',
    en: 'The journal memory is almost full. Ask your consultant or the technician: how should you proceed before it runs out?',
  },
  'ui.rtJournalNearEnd': {
    it: 'Il giornale elettronico è in esaurimento. Al tuo consulente o al tecnico: come si procede?',
    en: 'The electronic journal is running out. Ask your consultant or the technician: how should you proceed?',
  },
  'ui.rtJournalFull': {
    it: 'Il giornale elettronico è esaurito: il registratore potrebbe rifiutare i documenti. Chiama subito il tecnico.',
    en: 'The electronic journal is full: the recorder may refuse documents. Call the technician right away.',
  },
  'ui.rtTransmissionOk': {
    it: 'Ultimo invio all’Agenzia delle Entrate: riuscito',
    en: 'Last transmission to the tax authority: succeeded',
  },
  'ui.rtTransmissionError': {
    it: 'Ultimo invio all’Agenzia delle Entrate: non riuscito. Controlla che il registratore sia collegato a internet e riprova più tardi. Se resta così, al tuo consulente: come si gestiscono i corrispettivi non ancora trasmessi?',
    en: 'Last transmission to the tax authority: failed. Check that the recorder is connected to the internet and try again later. If it stays that way, ask your consultant: how are the receipts not yet transmitted handled?',
  },
  'ui.rtTransmissionUnknown': {
    it: 'Ultimo invio all’Agenzia delle Entrate: non disponibile',
    en: 'Last transmission to the tax authority: not available',
  },
  'ui.rtSerial': { it: 'Matricola: {serial}', en: 'Serial number: {serial}' },
  'ui.rtSince': { it: 'In servizio dal {date}', en: 'In service since {date}' },
  // --- test print (text printed on the paper: plain ASCII, short lines) ---
  'custom.testPrint.heading': {
    it: 'DOCUMENTO NON FISCALE - STAMPA DI PROVA',
    en: 'NON-FISCAL DOCUMENT - TEST PRINT',
  },
  'custom.testPrint.dateTime': {
    it: 'Data e ora: {dateTime}',
    en: 'Date and time: {dateTime}',
  },
  'custom.testPrint.ok': {
    it: 'La stampante risponde correttamente.',
    en: 'The printer is responding correctly.',
  },
  'custom.testPrint.noValue': {
    it: 'Nessun valore fiscale.',
    en: 'No fiscal value.',
  },

  // --- import of the RX Configurator export (read-only: nothing is written to the printer) ---
  'import.field.protocol': { it: 'il protocollo', en: 'the protocol' },
  'import.field.baudRate': {
    it: 'la velocità seriale',
    en: 'the serial speed',
  },
  'import.field.host': { it: "l'indirizzo IP", en: 'the IP address' },
  'import.field.port': { it: 'la porta', en: 'the port' },
  'import.field.channel': {
    it: 'il canale di collegamento',
    en: 'the connection channel',
  },
  'import.err.empty': { it: 'Il file è vuoto.', en: 'The file is empty.' },
  'import.err.tooLarge': {
    it: 'Il file è troppo grande: il limite è {max} MB. Controlla di aver scelto il file esportato da RX Configurator.',
    en: 'The file is too large: the limit is {max} MB. Check that you chose the file exported by RX Configurator.',
  },
  'import.err.notReadable': {
    it: 'Non riesco a leggere il file: controlla che esista e che tu possa aprirlo.',
    en: 'The file cannot be read: check that it exists and that you can open it.',
  },
  'import.err.encoding': {
    it: 'Il file non è in formato UTF-8: esportalo di nuovo da RX Configurator.',
    en: 'The file is not in UTF-8 format: export it again from RX Configurator.',
  },
  'import.err.binary': {
    it: 'Il file contiene caratteri non validi: non sembra un export di RX Configurator.',
    en: 'The file contains invalid characters: it does not look like an RX Configurator export.',
  },
  'import.err.notXml': {
    it: 'Il file non è un XML ben formato: esportalo di nuovo da RX Configurator.',
    en: 'The file is not well-formed XML: export it again from RX Configurator.',
  },
  'import.err.unsafe': {
    it: 'Il file contiene costrutti XML non ammessi (dichiarazioni, commenti, istruzioni o entità): non sembra un export di RX Configurator.',
    en: 'The file contains XML constructs that are not allowed (declarations, comments, instructions or entities): it does not look like an RX Configurator export.',
  },
  'import.err.tooComplex': {
    it: 'Il file è troppo complesso da leggere: non sembra un export di RX Configurator.',
    en: 'The file is too complex to read: it does not look like an RX Configurator export.',
  },
  'import.err.notExport': {
    it: "Il file non contiene i dati attesi: scegli l'export delle impostazioni di RX Configurator.",
    en: 'The file does not contain the expected data: choose the settings export of RX Configurator.',
  },
  'import.err.duplicate': {
    it: 'Il file ripete più volte lo stesso parametro: esportalo di nuovo da RX Configurator.',
    en: 'The file repeats the same parameter more than once: export it again from RX Configurator.',
  },
  'import.err.busy': {
    it: 'Una scelta del file è già in corso.',
    en: 'A file selection is already in progress.',
  },
  'import.dialogTitle': {
    it: "Scegli l'export di RX Configurator",
    en: 'Choose the RX Configurator export',
  },
  'import.dialogFilter': { it: 'File XML', en: 'XML files' },
  'import.warn.version': {
    it: 'La versione del file non è quella attesa: controlla con attenzione i valori proposti.',
    en: 'The file version is not the expected one: check the proposed values carefully.',
  },
  'import.warn.valueMissing': {
    it: 'Nel file non trovo {what}: compilalo a mano.',
    en: 'The file does not contain {what}: fill it in by hand.',
  },
  'import.warn.valueInvalid': {
    it: 'Nel file {what} ha un valore non utilizzabile: compilalo a mano.',
    en: 'In the file, {what} has a value that cannot be used: fill it in by hand.',
  },
  'import.warn.protocolUnsupported': {
    it: 'Il protocollo indicato nel file non è supportato da questa applicazione: scegli a mano il protocollo, dopo averlo concordato con il tecnico.',
    en: 'The protocol indicated in the file is not supported by this application: choose the protocol by hand, after agreeing it with the technician.',
  },
  'import.warn.channelUnsupported': {
    it: 'Il canale indicato nel file (Bluetooth) non è supportato: scegli a mano il collegamento.',
    en: 'The channel indicated in the file (Bluetooth) is not supported: choose the connection by hand.',
  },
  'import.warn.dhcp': {
    it: "Nel file il DHCP è attivo: l'indirizzo IP del file può non valere più. Controlla l'indirizzo attuale sulla stampante.",
    en: 'In the file DHCP is on: the IP address in the file may no longer be valid. Check the current address on the printer.',
  },
  'import.warn.paymentsMissing': {
    it: 'Nel file non trovo la tabella delle forme di pagamento: i menu «carta» e «altro» restano su «nessuna». Salvando, un indice già salvato viene tolto.',
    en: 'The file does not contain the payment methods table: the «card» and «other» menus stay on «none». Saving removes an index already saved.',
  },
  'import.warn.paymentsColumns': {
    it: 'La tabella delle forme di pagamento del file ha colonne diverse dalle attese: nessuna forma viene proposta e i menu restano su «nessuna». Salvando, un indice già salvato viene tolto.',
    en: 'The payment methods table in the file has different columns than expected: no method is proposed and the menus stay on «none». Saving removes an index already saved.',
  },
  'import.warn.paymentsRows': {
    it: 'Le righe della tabella delle forme di pagamento non sono coerenti: nessuna forma viene proposta e i menu restano su «nessuna». Salvando, un indice già salvato viene tolto.',
    en: 'The payment methods table rows are not consistent: no method is proposed and the menus stay on «none». Saving removes an index already saved.',
  },
  'import.warn.paymentsNoCash': {
    it: 'Nel file i contanti (forma di pagamento 1) non risultano abilitati: i contanti sono il pagamento standard. Controlla con il tecnico.',
    en: 'In the file cash (payment method 1) does not appear to be enabled: cash is the standard payment. Check with the technician.',
  },
  'import.warn.paymentsQuestion': {
    it: 'Al tuo consulente: come si sceglie il flag «elettronico» e le opzioni «non riscosso» e «credito» di una forma di pagamento, visto che cambiano la registrazione dell’incasso? E come si abbinano le forme di pagamento della stampante a quelle del gestionale?',
    en: 'Ask your consultant: how should the «electronic» flag and the «not collected» and «credit» options of a payment method be chosen, given that they change how the payment is recorded? And how are the printer’s payment methods matched to those of the web app?',
  },

  // --- settings window: import (button in the printer section) ---
  'ui.importChoose': { it: 'Importa configurazioni', en: 'Import settings' },
  'ui.importReading': { it: 'Lettura del file…', en: 'Reading the file…' },
  'ui.importCancelled': {
    it: 'Nessun file scelto.',
    en: 'No file chosen.',
  },
  'ui.importCandidate': {
    it: '{id} · {description}',
    en: '{id} · {description}',
  },
  'ui.importReviewPayments': {
    it: 'Controlla le forme di pagamento proposte. «Carta»: {card}. «Altro»: {other}. Conferma le forme giuste per il tuo gestionale prima di salvare.',
    en: 'Check the proposed payment methods. «Card»: {card}. «Other»: {other}. Confirm the right ones for your web app before saving.',
  },
  'ui.importNoProposal': {
    it: 'nessuna proposta: scegli tu la forma giusta oppure lascia «— nessuna —»',
    en: 'no proposal: choose the right one yourself or leave «— none —»',
  },
  'ui.importSummary': { it: '{filled} {review}', en: '{filled} {review}' },
  'ui.importNoneOption': { it: '— nessuna —', en: '— none —' },
  'ui.importFilled': {
    it: 'Valori del file riportati nel modulo (modificabili): {fields}.',
    en: 'Values from the file placed in the form (editable): {fields}.',
  },
  'ui.importFieldConnection': { it: 'collegamento', en: 'connection' },
  'ui.importFieldHost': { it: 'indirizzo IP', en: 'IP address' },
  'ui.importFieldPort': { it: 'porta', en: 'port' },
  'ui.importFieldBaud': { it: 'velocità', en: 'speed' },
  'ui.importFieldProtocol': { it: 'protocollo', en: 'protocol' },
  'ui.importNothingFilled': {
    it: 'Il file non ha dato valori da riportare nel modulo: compila i campi a mano.',
    en: 'The file gave no values for the form: fill in the fields by hand.',
  },
} as const satisfies Record<string, Entry>;
