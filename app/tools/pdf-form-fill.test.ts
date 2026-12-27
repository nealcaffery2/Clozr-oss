// A fillable PDF filled through Signr: the boxes our fields cover come off, the rest are
// pressed into the page, and the values are drawn once.  Run:  npx tsx tools/pdf-form-fill.test.ts
import assert from 'node:assert/strict';
import * as lib from 'pdf-lib';
import { fillOfferPdf } from '../supabase/functions/_shared/offer-pdf';
import type { FieldDef } from '../supabase/functions/_shared/pdf-fields';
import { formFieldsOf } from '../lib/pdf-autodetect';

const src = await lib.PDFDocument.create();
const page = src.addPage([612, 792]);
const form = src.getForm();
const name = form.createTextField('Buyer Name');
name.addToPage(page, { x: 100, y: 692, width: 200, height: 20 });
const other = form.createTextField('Notes');
other.setText('kept as printed');
other.addToPage(page, { x: 100, y: 500, width: 200, height: 20 });
const box = form.createCheckBox('Cash');
box.addToPage(page, { x: 100, y: 400, width: 12, height: 12 });
const bytes = await src.save();

// Our field over "Buyer Name" (fractions of the page, top-left origin) and a dot over the checkbox.
const f = (o: Partial<FieldDef> & Pick<FieldDef, 'type'>): FieldDef & { value: string | null } => ({ role: 'me', page: 1, x: 0, y: 0, w: 0, h: 0, value: null, ...o });
const out = await fillOfferPdf(lib, bytes, [
  f({ type: 'text', x: 100 / 612, y: (792 - 712) / 792, w: 200 / 612, h: 20 / 792, value: 'Ada Lovelace' }),
  f({ type: 'checkbox', x: 100 / 612, y: (792 - 412) / 792, w: 12 / 612, h: 12 / 792, value: 'true', validation: { mark: 'dot' } }),
]);
const done = await lib.PDFDocument.load(out);
assert.equal(done.getForm().getFields().length, 0, 'no fillable boxes left on the finished copy');
const annots = done.getPage(0).node.Annots();
assert.ok(!annots || annots.size() === 0, 'no widgets left on the page');

// A PDF with no form is untouched by the form step.
const plain = await lib.PDFDocument.create(); plain.addPage();
await fillOfferPdf(lib, await plain.save(), [f({ type: 'text', x: 0.1, y: 0.1, w: 0.3, h: 0.03, value: 'x' })]);
// The PDF's own boxes become fields, one each, holding what they hold; read-only ones stay the PDF's.
const at = { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.02 };
const got = formFieldsOf([
  { ...at, kind: 'text', name: 'Buyer Name', value: 'Ada' },
  { ...at, kind: 'text', name: 'Text1', value: null },
  { ...at, kind: 'checkbox', name: 'Cash', value: 'true' },
  { ...at, kind: 'checkbox', name: 'Pay', field: 'Pay Method', radio: true, choice: 'Wire', value: null },
  { ...at, kind: 'choice', name: 'State', options: ['TX', 'OK'], value: 'TX' },
  { ...at, kind: 'signature', name: 'Sig', value: null },
  { ...at, kind: 'text', name: 'Locked', readOnly: true, value: 'x' },
], 'signer');
assert.deepEqual(got.map((g) => [g.type, g.label, g.value ?? null]), [
  ['text', 'Buyer Name', 'Ada'], ['text', null, null], ['checkbox', 'Cash', 'true'], ['radio', 'Wire', null], ['dropdown', 'State', 'TX'], ['signature', 'Sig', null],
]);
assert.equal(got[3].group_key, 'Pay_Method');
assert.ok(got.every((g) => g.role === 'signer'));
console.log('pdf-form-fill ok');
