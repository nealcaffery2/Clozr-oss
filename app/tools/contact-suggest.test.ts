// New contacts from the team's mail: who is an agent, who is title, who is nobody to suggest.
import { classifyStranger, namesOf, planTitleContacts, titleDomains, type MailSight, type TitlePartyRef, type TitleVendorRow } from '../supabase/functions/_shared/contact-suggest';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  } else console.log(`ok   ${name}`);
}

const titles = titleDomains([
  { business_name: 'Sample Title', email: 'closings@sampletitle.com' },
  { business_name: 'Capital Title', email: 'escrow1@captitle.example; escrow2@captitle.example' },
  { business_name: 'Somebody', email: 'someone@gmail.com' },
  { business_name: '', email: 'x@nameless.com' },
]);
eq('title domains from vendors, split lists, no freemail, no nameless', Array.from(titles.entries()), [['sampletitle.com', 'Sample Title'], ['captitle.example', 'Capital Title']]);

const kind = (e: string, name: string | null, text: string) => {
  const c = classifyStranger(e, name, text, titles);
  return c ? [c.kind, c.company, c.known_company] : null;
};
eq('a new person at a title company we use is title under that company', kind('Evan@SampleTitle.com', 'Evan Lee', ''), ['title', 'Sample Title', true]);
eq('second address on a vendor row counts too', kind('closer@captitle.example', null, ''), ['title', 'Capital Title', true]);
eq('an unknown title shop by its domain', kind('jane@alamotitle.com', 'Jane', ''), ['title', null, false]);
eq('an escrow domain word', kind('amy@lonestarescrow.com', 'Amy', ''), ['title', null, false]);
eq('a national underwriter subdomain', kind('officer@tx.stewart.com', null, ''), ['title', null, false]);
eq('a brokerage domain', kind('rick@kw.com', 'Rick', ''), ['agent', null, false]);
eq('a realty domain word', kind('sam@alamorealty.net', null, ''), ['agent', null, false]);
eq('a gmail agent by the words on the mail', kind('agentjoe@gmail.com', 'Joe', 'Re: 123 Main St - listing agent here, MLS shows'), ['agent', null, false]);
eq('a gmail escrow officer by the words', kind('sara@yahoo.com', 'Sara', 'Wire instructions and earnest money receipt'), ['title', null, false]);
eq('a gmail person with nothing to go on', kind('mom@gmail.com', 'Mom', 'dinner sunday'), null);
eq('no words given (unfiled mail): gmail person is skipped', kind('agentjoe@gmail.com', 'Joe', ''), null);
eq('no-reply is never suggested', kind('no-reply@kw.com', null, 'listing'), null);
eq('notifications is never suggested', kind('notifications@stewart.com', null, ''), null);
eq('intake mailbox is never suggested', kind('intake@sampletitle.com', 'Intake', ''), null);
eq('orders mailbox is never suggested', kind('orders@captitle.example', 'Orders', ''), null);
eq('admin mailbox is never suggested', kind('admin@sampletitle.com', 'Admin', ''), null);
eq('closings mailbox is never suggested', kind('closings@sampletitle.com', 'Closings', ''), null);
eq('a plain company with no signal', kind('bob@acme-plumbing.com', 'Bob', 'invoice attached'), null);

const names = namesOf('"Doe, Jane" <JANE@x.com>, Bob Smith <bob@y.com>, plain@z.com, "<odd>" <o@w.com>');
eq('display names: quoted last-first flipped, plain kept, bare address has none', Array.from(names.entries()), [['jane@x.com', 'Jane Doe'], ['bob@y.com', 'Bob Smith'], ['o@w.com', '<odd>']]);

eq('a gmail vendor does not teach its domain', Array.from(titleDomains([
  { business_name: 'Easy Street Offers', email: 'pat@easystreetoffers.example', source: 'gmail', source_id: 'suggestion:9' },
  { business_name: 'Easy Street Offers', email: 'more@easystreetoffers.example', source: 'gmail', source_id: 'gmail-title:more@easystreetoffers.example' },
  { business_name: 'Sample Title', email: 'casey@sampletitle.com', source: 'podio', source_id: 'item:1' },
]).entries()), [['sampletitle.com', 'Sample Title']]);

const company: TitleVendorRow[] = [
  { id: 7, business_name: 'Sample Title', email: 'casey@sampletitle.com', source: 'podio', source_id: 'item:1' },
  { id: 4, business_name: 'Sample Title', email: 'old@sampletitle.com', source: 'gmail', source_id: 'gmail-title:old@sampletitle.com' },
];
const cc = ['a', 'b', 'c', 'd', 'e'].map((x) => `${x}@sampletitle.com`);
const sightNames = new Map<string, string>([
  ['evan@sampletitle.com', 'Evan Lee'],
  ...cc.map((e, i) => [e, `Coworker ${i + 1}`] as [string, string]),
  ['intake@sampletitle.com', 'Intake Desk'],
]);
const thread = (over: Partial<MailSight> = {}): MailSight => ({
  from: 'evan@sampletitle.com',
  to: ['rep@yourcompany.com', ...cc, 'intake@sampletitle.com'],
  names: sightNames, text: 'title commitment', dealId: 6446, subject: 'File', seenAt: '2026-11-18T00:00:00.000Z',
  ...over,
});
const knownRep = (e: string) => e === 'rep@yourcompany.com';
const planned = planTitleContacts({ messages: [thread()], vendors: company, parties: [], known: knownRep });
eq('a thread with 1 sender and 5 cc coworkers adds 1 party', planned.auto.map((p) => [p.email, p.vendorId, p.dealId]), [['evan@sampletitle.com', 7, 6446]]);
eq('cc coworkers are suggestions and the intake mailbox is not', planned.suggestions.filter((s) => !s.auto).map((s) => s.email), cc);

const manual: TitlePartyRef[] = [{ dealId: 6446, email: 'casey@sampletitle.com', company: 'Sample Title', vendorId: 7 }];
eq('a deal that already has a manual title contact adds 0', planTitleContacts({ messages: [thread()], vendors: company, parties: manual, known: knownRep }).auto, []);
const byCompany: TitlePartyRef[] = [{ dealId: 6446, email: 'closer@gmail.com', company: 'Sample Title', vendorId: null }];
eq('a title party matched by company name adds 0', planTitleContacts({ messages: [thread()], vendors: company, parties: byCompany, known: knownRep }).auto, []);

const nameless = thread();
nameless.names = new Map(sightNames);
nameless.names.delete('evan@sampletitle.com');
const namelessPlan = planTitleContacts({ messages: [nameless], vendors: company, parties: [], known: knownRep });
eq('a sender with no name adds 0', namelessPlan.auto, []);
eq('a sender with no name is not suggested', namelessPlan.suggestions.filter((s) => s.email === 'evan@sampletitle.com'), []);

const again = thread({ from: 'a@sampletitle.com', seenAt: '2026-11-18T01:00:00.000Z' });
eq('a second sender from the same company adds 0 more', planTitleContacts({ messages: [thread(), again], vendors: company, parties: [], known: knownRep }).auto.map((p) => p.email), ['evan@sampletitle.com']);

const withExact: TitleVendorRow[] = [...company, { id: 3, business_name: 'Sample Title', email: 'evan@sampletitle.com', source: 'podio' }];
eq('an existing vendor with the same email is reused', planTitleContacts({ messages: [thread()], vendors: withExact, parties: [], known: knownRep }).auto.map((p) => p.vendorId), [3]);

const eso: TitleVendorRow[] = [{ id: 9, business_name: 'Easy Street Offers', email: 'pat@easystreetoffers.example', source: 'gmail', source_id: 'suggestion:9' }];
eq('a domain taught only by a gmail vendor adds 0', planTitleContacts({
  messages: [thread({
    from: 'pat@easystreetoffers.example',
    to: ['coworker@easystreetoffers.example'],
    names: new Map([['pat@easystreetoffers.example', 'Pat'], ['coworker@easystreetoffers.example', 'Coworker']]),
    text: 'title commitment',
  })],
  vendors: eso, parties: [],
}).auto, []);

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
