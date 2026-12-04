import './index.css';
import type { RtStatusReport } from './agent/agent';
import type { ConfigField } from './agent/driver';
import {
  CUSTOM_DRIVER_ID,
  defaultPaymentChoice,
  type PaymentCandidate,
  proposalFormValues,
  type RxImportView,
} from './agent/drivers/custom-rx-import';
import { t, type Locale, type MessageKey } from './agent/i18n';
import type { RuntimeState } from './agent/runtime';
import type { AgentApi, Result, SerialPortInfo } from './ipc';

declare global {
  interface Window {
    agent: AgentApi;
  }
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento mancante: ${id}`);
  return el as T;
};

const form = $<HTMLFormElement>('form');
const driverSelect = $<HTMLSelectElement>('driver');
const driverFields = $('driver-fields');
const portInput = $<HTMLInputElement>('port');
const originsInput = $<HTMLTextAreaElement>('origins');
const tokenInput = $<HTMLInputElement>('token');
const message = $('message');
const checkResult = $('check-result');
const alerts = $('alerts');
const checkButton = $<HTMLButtonElement>('check');
const testPrintButton = $<HTMLButtonElement>('test-print');
const testPrintResult = $('test-print-result');
const rtButton = $<HTMLButtonElement>('rt-refresh');
const rtMessage = $('rt-message');
const rtLines = $('rt-lines');
const importButton = $<HTMLButtonElement>('import-choose');
const importMessage = $('import-message');
const importNotices = $('import-notices');

/** Sopra questa quota di memoria del giornale si avvisa. */
const JOURNAL_WARNING_PERCENT = 90;

let testPrinting = false;
let rtReading = false;
let importing = false;

let state: RuntimeState;
/** Lingua dell'interfaccia, decisa dal processo principale (lingua del sistema). */
let locale: Locale = 'it';

/** Imposta `<html lang>` e i testi fissi della pagina (`data-i18n`). */
function applyLocale(next: Locale): void {
  locale = next;
  document.documentElement.lang = next;
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    node.textContent = t(next, node.dataset.i18n as MessageKey & 'app.name');
  }
  document.title = t(next, 'app.name');
}
let ports: SerialPortInfo[] = [];

interface ElProps {
  className?: string;
  textContent?: string;
  type?: string;
  value?: string;
  spellcheck?: boolean;
  name?: string;
}

/** Crea un elemento con solo testo: mai HTML. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function say(
  target: HTMLElement,
  text: string,
  kind: 'ok' | 'bad' | 'warn' | '' = '',
) {
  target.textContent = text;
  target.className = kind;
}

function renderAlerts(): void {
  alerts.replaceChildren();
  const add = (kind: 'bad' | 'warn', text: string) =>
    alerts.append(el('p', { className: `alert ${kind}` }, text));
  if (state.serverError)
    add('bad', t(locale, 'ui.serverDown', { reason: state.serverError }));
  else if (state.serverPort !== null) {
    alerts.append(
      el(
        'p',
        { className: 'alert' },
        t(locale, 'ui.active', { port: state.serverPort }),
      ),
    );
  }
  if (state.driverError)
    add('bad', t(locale, 'ui.printerUnusable', { reason: state.driverError }));
  if (state.unresolvedOperations > 0) {
    add(
      'warn',
      t(
        locale,
        state.unresolvedOperations === 1
          ? 'ui.unresolvedOne'
          : 'ui.unresolvedMany',
        { count: state.unresolvedOperations },
      ),
    );
  }
}

function fieldValue(field: ConfigField): string {
  const saved = (state.settings.driverConfig ?? {}) as Record<string, unknown>;
  const v = saved[field.key] ?? field.defaultValue ?? '';
  return String(v);
}

function renderDriverFields(): void {
  driverFields.replaceChildren();
  const driver = state.drivers.find((d) => d.id === driverSelect.value);
  if (!driver) return;
  for (const field of driver.fields) {
    let input: HTMLInputElement | HTMLSelectElement;
    if (field.type === 'select' || field.type === 'serial-port') {
      const select = el('select');
      const options =
        field.type === 'serial-port'
          ? portOptions(fieldValue(field))
          : [...(field.options ?? [])];
      for (const o of options)
        select.append(el('option', { value: o.value, textContent: o.label }));
      select.value = fieldValue(field);
      // senza un valore salvato (o se non c'è più) si parte dalla prima voce, non da un menu vuoto
      if (select.selectedIndex === -1) select.selectedIndex = 0;
      input = select;
    } else {
      input = el('input', {
        type: field.type === 'number' ? 'number' : 'text',
        spellcheck: false,
      });
      input.value = fieldValue(field);
    }
    input.name = field.key;
    input.required = field.required;
    input.addEventListener('change', updateVisibility);

    const label = el(
      'label',
      { className: 'field' },
      field.label + (field.required ? '' : ` ${t(locale, 'ui.optional')}`),
      input,
    );
    label.dataset.key = field.key;
    if (field.visibleWhen) {
      label.dataset.when = field.visibleWhen.key;
      label.dataset.values = field.visibleWhen.values.join(',');
    }
    if (field.hint) {
      label.append(
        el('span', { className: 'muted small', textContent: field.hint }),
      );
    }
    if (field.type === 'serial-port') {
      const refresh = el('button', {
        type: 'button',
        textContent: t(locale, 'ui.refreshPorts'),
      });
      refresh.addEventListener('click', async () => {
        ports = await window.agent.listPorts();
        renderDriverFields();
      });
      label.append(el('span', { className: 'row' }, refresh));
    }
    driverFields.append(label);
  }
  updateVisibility();
}

function portOptions(current: string): { value: string; label: string }[] {
  const options = ports.map((p) => ({ value: p.path, label: p.label }));
  if (current && !options.some((o) => o.value === current))
    options.unshift({
      value: current,
      label: `${current} ${t(locale, 'ui.portNotFound')}`,
    });
  if (options.length === 0)
    options.push({
      value: '',
      label: t(locale, 'ui.noPorts'),
    });
  return options;
}

/** Mostra solo i campi pertinenti al collegamento scelto; quelli nascosti non sono obbligatori né inviati. */
function updateVisibility(): void {
  for (const label of driverFields.querySelectorAll<HTMLLabelElement>(
    'label.field',
  )) {
    const when = label.dataset.when;
    const visible =
      !when ||
      (label.dataset.values ?? '').split(',').includes(readField(when));
    label.hidden = !visible;
    const input = label.querySelector<HTMLInputElement | HTMLSelectElement>(
      'input, select',
    );
    if (input) input.disabled = !visible;
  }
}

function readField(key: string): string {
  const input = driverFields.querySelector<
    HTMLInputElement | HTMLSelectElement
  >(`[name="${CSS.escape(key)}"]`);
  return input?.value ?? '';
}

function readDriverConfig(): Record<string, string> {
  const config: Record<string, string> = {};
  for (const input of driverFields.querySelectorAll<
    HTMLInputElement | HTMLSelectElement
  >('input:not(:disabled), select:not(:disabled)')) {
    if (input.name && input.value !== '') config[input.name] = input.value;
  }
  return config;
}

function render(next: RuntimeState): void {
  state = next;
  driverSelect.replaceChildren(
    el('option', { value: '', textContent: t(locale, 'ui.noPrinter') }),
    ...state.drivers.map((d) =>
      el('option', { value: d.id, textContent: d.label }),
    ),
  );
  driverSelect.value = state.settings.driverId ?? '';
  portInput.value = String(state.settings.http.port);
  originsInput.value = state.settings.http.allowedOrigins.join('\n');
  tokenInput.value = state.settings.http.token;
  renderDriverFields();
  renderAlerts();
  updateDeviceButtons();
}

/** I pulsanti che parlano col registratore servono solo con una stampante salvata e utilizzabile. */
function updateDeviceButtons(): void {
  const usable = state.settings.driverId !== null && !state.driverError;
  testPrintButton.disabled = !usable || testPrinting;
  rtButton.disabled = !usable || rtReading;
  importButton.disabled =
    importing || !state.drivers.some((d) => d.id === CUSTOM_DRIVER_ID);
  if (!usable && rtLines.childElementCount === 0)
    say(rtMessage, t(locale, 'ui.rtNeedsPrinter'));
}

/** `AAAA-MM-GG` nel formato della lingua dell'interfaccia. */
function displayDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return locale === 'it' ? `${d}/${m}/${y}` : iso;
}

function renderRtStatus(report: RtStatusReport): void {
  rtLines.replaceChildren();
  const add = (kind: 'ok' | 'bad' | 'warn' | '', text: string) =>
    rtLines.append(el('li', { className: kind }, text));
  if (report.state === 'busy')
    return say(rtMessage, t(locale, 'ui.rtBusy'), 'warn');
  if (report.state === 'offline')
    return say(rtMessage, t(locale, 'ui.rtOffline'), 'bad');
  say(rtMessage, '');

  if (report.isRT === false) add('bad', t(locale, 'ui.rtNotRt'));
  else if (report.inService === true) add('ok', t(locale, 'ui.rtInService'));
  else if (report.inService === false)
    add('bad', t(locale, 'ui.rtNotInService'));
  if (report.inServiceSince)
    add(
      '',
      t(locale, 'ui.rtSince', { date: displayDate(report.inServiceSince) }),
    );
  if (report.trainingMode === true) add('bad', t(locale, 'ui.rtTrainingOn'));
  else if (report.trainingMode === false)
    add('', t(locale, 'ui.rtTrainingOff'));

  const { usedPercent, nearEnd, full } = report.journal;
  if (usedPercent !== null) {
    add(
      usedPercent >= JOURNAL_WARNING_PERCENT ? 'warn' : '',
      t(locale, 'ui.rtJournalPercent', { percent: usedPercent }),
    );
    if (usedPercent >= JOURNAL_WARNING_PERCENT)
      add('warn', t(locale, 'ui.rtJournalHigh'));
  }
  if (full === true) add('bad', t(locale, 'ui.rtJournalFull'));
  else if (nearEnd === true) add('warn', t(locale, 'ui.rtJournalNearEnd'));

  const tx = report.transmission;
  if (tx?.ok === true) add('ok', t(locale, 'ui.rtTransmissionOk'));
  else if (tx?.ok === false) add('bad', t(locale, 'ui.rtTransmissionError'));
  else add('', t(locale, 'ui.rtTransmissionUnknown'));

  if (report.serialNumber)
    add('', t(locale, 'ui.rtSerial', { serial: report.serialNumber }));
}

/** Etichette dei campi riportati dal file (solo chiavi senza parametri). */
const FIELD_LABELS: Readonly<
  Record<
    string,
    | 'ui.importFieldConnection'
    | 'ui.importFieldHost'
    | 'ui.importFieldPort'
    | 'ui.importFieldBaud'
    | 'ui.importFieldProtocol'
  >
> = {
  connection: 'ui.importFieldConnection',
  host: 'ui.importFieldHost',
  port: 'ui.importFieldPort',
  baudRate: 'ui.importFieldBaud',
  protocol: 'ui.importFieldProtocol',
};

/** Il campo del driver con quel nome, se il modulo lo mostra. */
function fieldInput(key: string): HTMLInputElement | HTMLSelectElement | null {
  return driverFields.querySelector<HTMLInputElement | HTMLSelectElement>(
    `[name="${CSS.escape(key)}"]`,
  );
}

/**
 * Riporta nel modulo i valori proposti (modificabili, non salvati): il file non è mai applicato da solo.
 * Restituisce le etichette dei soli campi visibili e attivi che hanno ricevuto un valore.
 */
function fillFormFromProposal(view: RxImportView): string[] {
  if (driverSelect.value !== CUSTOM_DRIVER_ID) {
    driverSelect.value = CUSTOM_DRIVER_ID;
    renderDriverFields();
  }
  const values = proposalFormValues(view);
  // I pagamenti non passano di qui: hanno il loro elenco di scelta.
  const set: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (key === 'cardPaymentId') continue;
    const input = fieldInput(key);
    if (!input) continue;
    input.value = value;
    if (input.value !== value) continue; // un'opzione che il modulo non offre
    set.push(key);
  }
  updateVisibility();
  return set
    .filter((key) => {
      const input = fieldInput(key);
      return input !== null && !input.disabled;
    })
    .map((key) => t(locale, FIELD_LABELS[key]!));
}

/**
 * Trasforma il campo numerico di un indice di pagamento in un elenco con la voce «nessuna» in cima e le forme del file.
 * Parte da `chosen` se c'è, altrimenti da quella preferita per descrizione, altrimenti dalla prima voce solo se `fallbackToFirst`; se il file non
 * ha forme, resta solo «nessuna». Restituisce la voce scelta per il messaggio di revisione. Non è salvato.
 */
function swapPaymentField(
  key: string,
  candidates: readonly PaymentCandidate[],
  chosen: number | undefined,
  preferred: string,
  fallbackToFirst: boolean,
): string {
  const input = fieldInput(key);
  const initial =
    candidates.find((c) => c.id === chosen) ??
    defaultPaymentChoice(candidates, preferred, fallbackToFirst);
  const select = el('select', { name: key });
  select.append(el('option', { value: '' }, t(locale, 'ui.importNoneOption')));
  for (const c of candidates)
    select.append(
      el(
        'option',
        { value: String(c.id) },
        t(locale, 'ui.importCandidate', {
          id: c.id,
          description: c.description,
        }),
      ),
    );
  select.value = initial ? String(initial.id) : '';
  if (input) {
    select.required = input.required;
    select.disabled = input.disabled;
    input.replaceWith(select);
  }
  return initial
    ? t(locale, 'ui.importCandidate', {
        id: initial.id,
        description: initial.description,
      })
    : t(locale, 'ui.importNoProposal');
}

function renderNotices(view: RxImportView): void {
  importNotices.replaceChildren(
    ...view.notices.map((n) =>
      el(
        'p',
        {
          className:
            n.severity === 'block'
              ? 'alert bad'
              : n.severity === 'warn'
                ? 'alert warn'
                : 'alert',
        },
        n.text,
      ),
    ),
  );
}

function renderProposal(view: RxImportView): void {
  // Un nuovo import riparte dai campi salvati: niente menu di un import precedente.
  renderDriverFields();
  const filled = fillFormFromProposal(view);
  renderNotices(view);
  const card = swapPaymentField(
    'cardPaymentId',
    view.paymentCandidates.filter((c) => c.electronic),
    view.cardPaymentId,
    'CARTA DI CREDITO',
    true,
  );
  const other = swapPaymentField(
    'otherPaymentId',
    view.paymentCandidates.filter((c) => !c.electronic),
    undefined,
    'PAGAMENTO GENERICO',
    false,
  );
  updateDeviceButtons();
  const filledText =
    filled.length > 0
      ? t(locale, 'ui.importFilled', { fields: filled.join(', ') })
      : t(locale, 'ui.importNothingFilled');
  const review = t(locale, 'ui.importReviewPayments', { card, other });
  say(
    importMessage,
    t(locale, 'ui.importSummary', { filled: filledText, review }),
    'warn',
  );
}

function applyResult(result: Result<RuntimeState>, okText: string): void {
  if (result.ok) {
    importNotices.replaceChildren();
    say(importMessage, '');
    render(result.value);
    say(message, okText, 'ok');
  } else {
    say(message, result.message, 'bad');
  }
}

driverSelect.addEventListener('change', renderDriverFields);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  say(message, t(locale, 'ui.saving'));
  const result = await window.agent.save({
    driverId: driverSelect.value || null,
    driverConfig: driverSelect.value ? readDriverConfig() : {},
    port: Number(portInput.value),
    allowedOrigins: originsInput.value
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
  });
  applyResult(result, t(locale, 'ui.saved'));
});

checkButton.addEventListener('click', async () => {
  checkButton.disabled = true;
  say(checkResult, t(locale, 'ui.checking'));
  const result = await window.agent.check();
  say(checkResult, result.message, result.ok ? 'ok' : 'bad');
  checkButton.disabled = false;
});

testPrintButton.addEventListener('click', async () => {
  testPrinting = true;
  updateDeviceButtons();
  say(testPrintResult, t(locale, 'ui.testPrinting'));
  try {
    const result = await window.agent.testPrint();
    if (result.ok) say(testPrintResult, t(locale, 'ui.testPrintDone'), 'ok');
    else say(testPrintResult, result.message, 'bad');
  } catch {
    say(testPrintResult, t(locale, 'main.operationFailed'), 'bad');
  } finally {
    testPrinting = false;
    updateDeviceButtons();
  }
});

rtButton.addEventListener('click', async () => {
  rtReading = true;
  updateDeviceButtons();
  say(rtMessage, t(locale, 'ui.rtReading'));
  try {
    const result = await window.agent.rtStatus();
    if (result.ok) renderRtStatus(result.value);
    else {
      rtLines.replaceChildren();
      say(rtMessage, result.message, 'bad');
    }
  } catch {
    rtLines.replaceChildren();
    say(rtMessage, t(locale, 'main.operationFailed'), 'bad');
  } finally {
    rtReading = false;
    updateDeviceButtons();
  }
});

importButton.addEventListener('click', async () => {
  importing = true;
  importNotices.replaceChildren();
  updateDeviceButtons();
  say(importMessage, t(locale, 'ui.importReading'));
  try {
    const result = await window.agent.importFile();
    if (!result.ok) say(importMessage, result.message, 'bad');
    else if (result.value === null)
      say(importMessage, t(locale, 'ui.importCancelled'));
    else renderProposal(result.value);
  } catch {
    say(importMessage, t(locale, 'main.operationFailed'), 'bad');
  } finally {
    importing = false;
    updateDeviceButtons();
  }
});

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(tokenInput.value);
  say(message, t(locale, 'ui.tokenCopied'), 'ok');
});

$('regenerate').addEventListener('click', async () => {
  if (!confirm(t(locale, 'ui.confirmRegenerate'))) return;
  applyResult(
    await window.agent.regenerateToken(),
    t(locale, 'ui.tokenRegenerated'),
  );
});

void (async () => {
  ports = await window.agent.listPorts();
  const initial = await window.agent.getState();
  applyLocale(initial.locale);
  render(initial);
})();
