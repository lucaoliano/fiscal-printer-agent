import './index.css';
import type { ConfigField } from './agent/driver';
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

let state: RuntimeState;
let ports: SerialPortInfo[] = [];

interface ElProps {
  className?: string;
  textContent?: string;
  type?: string;
  value?: string;
  spellcheck?: boolean;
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
    add('bad', `Il server dell'agent non è attivo: ${state.serverError}`);
  else if (state.serverPort !== null) {
    alerts.append(
      el(
        'p',
        { className: 'alert' },
        `Agent attivo su http://127.0.0.1:${state.serverPort}`,
      ),
    );
  }
  if (state.driverError)
    add('bad', `La stampante salvata non è utilizzabile: ${state.driverError}`);
  if (state.unresolvedOperations > 0) {
    add(
      'warn',
      `${state.unresolvedOperations} operazion${state.unresolvedOperations === 1 ? 'e ha' : 'i hanno'} esito ignoto: controlla gli scontrini stampati e riconciliale dal gestionale prima di ripetere la vendita.`,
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
      field.label + (field.required ? '' : ' (facoltativo)'),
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
        textContent: 'Aggiorna elenco',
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
    options.unshift({ value: current, label: `${current} (non trovata)` });
  if (options.length === 0)
    options.push({
      value: '',
      label: 'Nessuna porta trovata: collega la stampante e aggiorna',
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
    el('option', { value: '', textContent: 'Nessuna stampante' }),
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
}

function applyResult(result: Result<RuntimeState>, okText: string): void {
  if (result.ok) {
    render(result.value);
    say(message, okText, 'ok');
  } else {
    say(message, result.message, 'bad');
  }
}

driverSelect.addEventListener('change', renderDriverFields);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  say(message, 'Salvataggio…');
  const result = await window.agent.save({
    driverId: driverSelect.value || null,
    driverConfig: driverSelect.value ? readDriverConfig() : {},
    port: Number(portInput.value),
    allowedOrigins: originsInput.value
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
  });
  applyResult(result, 'Impostazioni salvate.');
});

checkButton.addEventListener('click', async () => {
  checkButton.disabled = true;
  say(checkResult, 'Verifica in corso…');
  const result = await window.agent.check();
  say(checkResult, result.message, result.ok ? 'ok' : 'bad');
  checkButton.disabled = false;
});

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(tokenInput.value);
  say(message, 'Token copiato.', 'ok');
});

$('regenerate').addEventListener('click', async () => {
  if (
    !confirm(
      'Rigenerare il token? Il gestionale smetterà di funzionare finché non lo aggiorni.',
    )
  )
    return;
  applyResult(
    await window.agent.regenerateToken(),
    'Nuovo token generato: aggiornalo nel gestionale.',
  );
});

void (async () => {
  ports = await window.agent.listPorts();
  render(await window.agent.getState());
})();
