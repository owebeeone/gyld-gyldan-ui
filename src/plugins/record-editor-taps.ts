import { defineGrip } from '@grythjs/plugin-api';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { createAsyncValueTap, createAtomValueTap, type AsyncTapController, type Tap } from '@owebeeone/grip-react';
import type { Catalog } from '../catalog-connection';
import { read } from '../catalog-reads';
import type { Receipt } from '../catalog-writes';
import type { Form } from '../generated-view-metadata';
import { GyldCommandError, type GyldRequest, type RecordChanges } from '../live-stream';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { fieldLabel } from '../record-presentation';
import { isChoice, type ReferenceChoice } from '../task-concept-fields';

/** A text field's value is its text. A single reference's value is the target record ID. */
type Field = { name: string; property_id: string; required: boolean; value: string | null; choices?: string[];
  target?: string; current?: ReferenceChoice | null };
type Draft = { changes: RecordChanges; labels?: Readonly<Record<string, string>> };
type Save = { pending?: boolean; conflict?: boolean; error?: string };
type Picker = { key: string; catalog: Catalog; recordId: string; field: string; search: string; cursors: string[] };
type Choices = { key: string; items: ReferenceChoice[]; next?: string; error?: string };
export type RecordIntent = { kind: 'edit' } | { kind: 'save' } | { kind: 'cancel' }
  | { kind: 'record-close' } | { kind: 'record-more' }
  | { kind: 'record-field'; name: string; value: string }
  | { kind: 'record-resolve'; name: string; keep: boolean }
  | { kind: 'record-pick'; name: string }
  | { kind: 'record-search'; value: string }
  | { kind: 'record-choose'; name: string; choice: ReferenceChoice };
export type RecordEditorField = Field & {
  label: string; draft: string | null; conflict: boolean; multiline: boolean;
  /** Display labels of the draft and of the latest saved reference. */
  draftLabel?: string; savedLabel?: string;
};
export type RecordEditor = {
  concept: string;
  editing: boolean;
  fields: RecordEditorField[];
  picker?: { field: string; label: string; search: string; items: ReferenceChoice[];
    loading: boolean; more: boolean; error?: string };
  disabled: boolean;
  saving?: boolean;
  unavailable: boolean;
  error?: string;
  act: (intent: RecordIntent) => void;
};

type Reconcile = { key: string; run: () => void };
const DRAFTS = defineGrip<Readonly<Record<string, Draft>>>('Gyld.Views.RecordDrafts', {});
const SAVES = defineGrip<Readonly<Record<string, Save>>>('Gyld.Views.RecordSaves', {});
const PICKER = defineGrip<Picker | undefined>('Gyld.Views.RecordPicker');
const CHOICES = defineGrip<Choices | undefined>('Gyld.Views.RecordChoices');
export const RECORD_RECONCILE = defineGrip<Reconcile | undefined>('Gyld.Views.RecordReconcile');
export const RECORD_RECONCILED = defineGrip<boolean>('Gyld.Views.RecordReconciled');

const pickerKey = (picker: Picker) =>
  JSON.stringify([picker.catalog.key, picker.key, picker.field, picker.search, picker.cursors.at(-1) ?? null]);

type Metadata = { concept: string; fields: Field[] };
function editorMetadata(metadata: unknown): Metadata | undefined {
  if (!metadata || typeof metadata !== 'object' || !('operation' in metadata) || metadata.operation !== 'record.update' ||
      !('concept' in metadata) || typeof metadata.concept !== 'string' ||
      !('fields' in metadata) || !Array.isArray(metadata.fields)) return undefined;
  const fields: Field[] = [];
  for (const field of metadata.fields) {
    if (!field || typeof field.name !== 'string' || typeof field.property_id !== 'string' ||
        typeof field.required !== 'boolean') continue;
    const common = { name: field.name, property_id: field.property_id, required: field.required };
    if (field.type === 'string' && (field.value === null || typeof field.value === 'string') &&
        (field.choices === undefined || (Array.isArray(field.choices) &&
          field.choices.every((choice: unknown) => typeof choice === 'string')))) {
      fields.push({ ...common, value: field.value, ...(field.choices ? { choices: field.choices } : {}) });
    } else if (field.type === 'concept_instance' && typeof field.target === 'string' &&
        (field.value === null || isChoice(field.value))) {
      fields.push({ ...common, value: field.value?.id ?? null, target: field.target, current: field.value });
    }
  }
  return { concept: metadata.concept, fields };
}

/** Apply an authored form: named fields first in its order, then the rest in schema order. */
function arrange(fields: Field[], form: Form | undefined) {
  const order = form?.order ?? [];
  const rank = (name: string) => { const index = order.indexOf(name); return index < 0 ? order.length : index; };
  return fields.map((field, index) => ({ field, index }))
    .sort((a, b) => rank(a.field.name) - rank(b.field.name) || a.index - b.index)
    .map(({ field }) => ({ ...field,
      multiline: !field.choices && !field.target && !(form?.single_line ?? []).includes(field.name) }));
}

export function recordEditorTaps(storage: IndexedViewer, tabId: string) {
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: DRAFTS,
    fill: { domain: storage.slot(tabId), key: 'generated-record' } });
  const saves = createAtomValueTap(SAVES, { initial: {} });
  const picker = createAtomValueTap(PICKER);
  const taps: Tap[] = [drafts as unknown as Tap, saves, picker, createAsyncValueTap({
    provides: RECORD_RECONCILED, destinationParamGrips: [RECORD_RECONCILE],
    requestKeyOf: params => params.get(RECORD_RECONCILE)?.key,
    async fetcher(params, signal) {
      signal.throwIfAborted();
      params.get(RECORD_RECONCILE)?.run();
      return true;
    },
  }), createAsyncValueTap({
    provides: CHOICES, destinationParamGrips: [PICKER],
    requestKeyOf: params => { const active = params.get(PICKER); return active && pickerKey(active); },
    async fetcher(params, signal): Promise<Choices> {
      const active = params.get(PICKER)!;
      const key = pickerKey(active);
      const after = active.cursors.at(-1);
      try {
        const result = await read(active.catalog, { v: 1, op: 'record.references',
          args: { record_id: active.recordId, field: active.field, search: active.search, ...(after === undefined ? {} : { after }) },
        }, signal);
        signal.throwIfAborted();
        if (!Array.isArray(result.items) || !result.items.every(isChoice)) throw new Error('Gyldan did not return reference choices.');
        return { key, items: result.items, next: typeof result.next_after === 'string' ? result.next_after : undefined };
      } catch (error) {
        signal.throwIfAborted();
        return { key, items: [], error: error instanceof Error ? error.message : String(error) };
      }
    },
  })];

  return { taps, picker: PICKER, choices: CHOICES, scope(catalog: Catalog, recordId: string, metadata: unknown,
    forms: Readonly<Record<string, Form>> | undefined,
    ready: boolean, write: ((scope: Catalog, request: GyldRequest & { request_id: string }) => Promise<Receipt>) | undefined,
    refresh: AsyncTapController | undefined,
    savedDrafts: Readonly<Record<string, Draft>> | undefined, saveStates: Readonly<Record<string, Save>> | undefined,
    activePicker?: Picker, choices?: Choices,
  ): { editor?: RecordEditor; reconcile?: Reconcile } {
    // Drafts belong to one desktop, mounted catalog, handle, and record.
    const key = JSON.stringify([catalog.desktopId, catalog.mount.mountId, catalog.handle, recordId]);
    const draft = savedDrafts?.[key];
    const save = saveStates?.[key];
    const described = editorMetadata(metadata);
    const definitions = described?.fields ?? [];
    if (!definitions.length && !draft) return {};
    const concept = described?.concept ?? '';

    const pending = draft?.changes ?? {};
    const incompatible = Object.entries(pending).some(([name, edit]) =>
      !definitions.some(field => field.name === name && field.property_id === edit.property_id));
    const fields = arrange(definitions, forms?.[concept]).map(field => {
      const edit = pending[field.name];
      const matches = edit?.property_id === field.property_id;
      const value = matches ? edit.value : field.value;
      const referenceLabel = (id: string | null) => id === null ? undefined
        : id === field.current?.id ? field.current.label : draft?.labels?.[field.name] ?? id;
      return { ...field, label: fieldLabel(field.name), draft: value,
        ...(field.target ? { draftLabel: referenceLabel(value), savedLabel: field.current?.label } : {}),
        conflict: matches && field.value !== edit.base && field.value !== edit.value };
    });
    const conflicted = fields.some(field => field.conflict);
    const invalid = fields.some(field => pending[field.name] && (
      (field.required && !field.draft?.trim()) || (field.choices && field.draft !== null && !field.choices.includes(field.draft))));
    const unavailable = incompatible || !definitions.length;
    const disabled = unavailable || !ready || !write || save?.pending === true || conflicted || invalid;

    const store = (next?: Draft) => {
      const { [key]: previous, ...other } = drafts.get() ?? {};
      if (next || previous) drafts.set(next ? { ...other, [key]: next } : other);
    };
    const report = (value?: Save) => saves.update(values => {
      const { [key]: previous, ...other } = values;
      return value ? { ...other, [key]: value } : previous ? other : values;
    });
    // A draft field that now equals the saved value has converged and leaves the draft.
    const remaining = (changes: RecordChanges) => Object.fromEntries(Object.entries(changes).filter(([name, edit]) =>
      !definitions.some(field => field.name === name && field.property_id === edit.property_id && field.value === edit.value)));
    const labelsFor = (changes: RecordChanges, labels?: Readonly<Record<string, string>>) =>
      Object.fromEntries(Object.entries(labels ?? {}).filter(([name]) => changes[name]));
    const reconciled = remaining(pending);
    const reconcile = draft && ready && !save?.pending && Object.keys(reconciled).length !== Object.keys(pending).length
      ? { key: JSON.stringify([catalog.key, key, pending, reconciled]), run() {
        const live = drafts.get()?.[key];
        if (live && JSON.stringify(live.changes) === JSON.stringify(pending) && !saves.get()?.[key]?.pending) {
          store({ changes: reconciled, labels: labelsFor(reconciled, live.labels) });
        }
      } }
      : undefined;
    const label = fieldLabel(concept) || 'record';
    const open = draft && activePicker?.key === key ? activePicker : undefined;
    const pickedField = open && fields.find(field => field.name === open.field && field.target);
    const shown = open && choices?.key === pickerKey(open) ? choices : undefined;

    const act = (intent: RecordIntent) => {
      if (saves.get()?.[key]?.pending) return;
      const active = drafts.get()?.[key];
      if (intent.kind === 'cancel') {
        picker.set(undefined); store(); report(); return;
      }
      if (intent.kind === 'edit') {
        if (!active && ready && !unavailable) { store({ changes: {} }); report(); }
        return;
      }
      if (intent.kind === 'record-close') { picker.set(undefined); return; }
      if (!active || !ready || unavailable) return;
      const live = picker.get();
      if (intent.kind === 'record-search' || intent.kind === 'record-more') {
        if (live?.key !== key) return;
        if (intent.kind === 'record-search') picker.set({ ...live, search: intent.value, cursors: [] });
        else if (shown?.next) picker.set({ ...live, cursors: [...live.cursors, shown.next] });
        return;
      }
      const changes = remaining(active.changes);
      if (intent.kind === 'save') {
        if (disabled || !write) return;
        picker.set(undefined);
        if (!Object.keys(changes).length) { store(); report(); return; }
        report({ pending: true });
        void write(catalog, { v: 1, op: 'record.update', request_id: crypto.randomUUID(),
          args: { record_id: recordId, changes } }).then(() => {
          store(); report();
        }, (cause: unknown) => {
          const conflict = cause instanceof GyldCommandError && cause.code === 'conflict';
          report({ conflict, error: conflict ? `The ${label} changed before saving. Review the latest fields.` :
            cause instanceof Error ? cause.message : String(cause) });
          if (conflict) refresh?.refresh(true);
        });
        return;
      }
      const field = definitions.find(field => field.name === intent.name);
      if (!field) return;
      if (intent.kind === 'record-pick') {
        if (field.target) picker.set({ key, catalog, recordId, field: field.name, search: '', cursors: [] });
        return;
      }
      const labels = { ...active.labels };
      const prior = changes[field.name];
      const change = (value: string | null) => {
        if (value === field.value) delete changes[field.name];
        else changes[field.name] = { property_id: field.property_id, base: prior ? prior.base : field.value, value };
      };
      if (intent.kind === 'record-resolve') {
        if (!prior || field.value === prior.base) return;
        if (intent.keep) changes[field.name] = { ...prior, base: field.value };
        else delete changes[field.name];
      } else if (intent.kind === 'record-choose') {
        if (!field.target) return;
        change(intent.choice.id);
        labels[field.name] = intent.choice.label;
        picker.set(undefined);
      } else {
        // An empty value clears an optional field. A reference can only be cleared this way.
        if (field.target && (intent.value !== '' || field.required)) return;
        change(intent.value === '' && !field.required ? null : intent.value);
      }
      store({ changes, labels: labelsFor(changes, labels) }); report();
    };
    return { editor: { concept: label, editing: Boolean(draft), fields, disabled, saving: save?.pending,
      picker: open && pickedField ? { field: open.field, label: pickedField.label, search: open.search,
        items: shown?.items ?? [], loading: !shown, more: Boolean(shown?.next), error: shown?.error } : undefined,
      unavailable, error: save?.conflict && conflicted ? undefined : save?.error, act }, reconcile };
  }, drafts: DRAFTS, saves: SAVES };
}
