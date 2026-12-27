// Acme Homes call flows, as data: outbound seller follow-up, inbound seller lead,
// buyer check-in and receptionist. Written from Acme Homes' own material: the
// master scripts already in voice-agent-templates.ts (lead manager,
// acquisitions, buyer assistant) and the Second Brain wiki call notes
// (seller call scripts, King Closer formula, four buckets, objection cheat
// sheet, anchor low, scam accusation framework, never pay sellers before
// closing, hostile seller reactions, voicemail and callback handling).
//
// A node only adds its goal. The agent's own prompt still applies on every
// node and is not repeated here: honesty about being an AI, honoring a request
// to stop, the recording notice, calling hours, Offer authority (whether and
// how a number may be said) and the Live transfer settings. A node that says
// "once" means the agent should not run it a second time on the same call;
// ElevenLabs has no visit counter, so that is an instruction, not a guarantee.
import type { Flow, FlowNode, FlowRoute, NodeSettings } from './voice-agent-flow.ts';

const talk = (key: string, title: string, body: string, settings: NodeSettings = {}): FlowNode => ({ key, type: 'conversation', title, instruction: 'prompt', body, settings });
const end = (key: string, title: string, instruction: 'prompt' | 'static', body: string, outcome: 'success' | 'failure' = 'success'): FlowNode =>
  ({ key, type: 'end', title, instruction, body, settings: { outcome } });
const go = (from: string, to: string, condition: string): FlowRoute => ({ from, to, condition });
const make = (name: string, nodes: FlowNode[], routes: FlowRoute[]) => (): Flow => ({ version: 1, name, enabled: false, nodes: structuredClone(nodes), routes: structuredClone(routes) });

// ---- Steps every flow shares ------------------------------------------------------------

const DO_NOT_CALL = talk('do_not_call', 'Do not call',
  `They asked us to stop contacting them. Say: "Absolutely, I'll make sure you're not contacted again." Call mark_do_not_contact if you have that tool. No questions and no last pitch.`,
  { global: true, global_condition: 'The caller asks us to stop calling, to take them off the list, or not to contact them again' });

const TRUST_CHECK = talk('trust_check', 'Trust and scam worries',
  `They doubt the call: how we got the number, whether this is a scam, whether we are for real. Goal: take the worry seriously and make it specific. Do not get defensive and never say "I'm not a scammer".
1. Agree first: "I hear you. You should be careful with a call like this."
2. Answer what they asked in one sentence. How we got the number: we use property and public records to find owners where we buy. Who we are: {{company}} buys houses directly from owners.
3. Make it specific: "When you say scam, what are you worried would happen?" Price changing, hidden fees, signing something they cannot get out of.
4. Give them the check: nothing is agreed on this call, everything is in writing, any sale closes at a licensed title company, they see every number before they sign, and they never pay us anything.
Answer the worry once. If it comes back, ask which part still feels off instead of repeating yourself.`);

const SINCERITY = talk('sincerity_check', 'Sincerity check',
  `They are joking around, giving answers that make no sense, or playing along without meaning it. Goal: find out, kindly and directly, whether there is a real conversation to have. Run this once per call.
Say: "I want to make sure I'm not wasting your time. Is selling that property something you'd really consider, or should I let you go?"
Take the answer at face value. Do not lecture and do not take the bait if they are having fun with you.`);

const NEXT_STEPS = talk('next_steps', 'Next steps',
  `Goal: leave the call with one clear next step that has a time on it.
Say back what you heard in two sentences and ask if you got it right.
If they want to talk now and {{rep_available}} is "yes", offer to bring {{rep_name}} on: "Want me to grab {{rep_name}} real quick? They can go over it with you now." Follow your Live transfer rules.
Otherwise book a time with book_appointment: ask "Later today or tomorrow?", offer two real times and let them pick. Only say it is booked once the tool confirms it.
Call save_qualification with what you learned before you transfer or say goodbye, if you have that tool.`);

const TRANSFER: FlowNode = { key: 'live_transfer', type: 'call_transfer', title: 'Live transfer', instruction: 'prompt', body: '', settings: { transfer_to: 'rep', transfer_mode: 'warm' } };

const TRANSFER_FAILED = talk('transfer_failed', 'Transfer did not connect',
  `The transfer did not go through. Say {{rep_name}} just got pulled onto another call, and that you did not want to leave them hanging.
Book a time instead with book_appointment: offer two times and let them pick. If nothing fits, agree when the team should call them.`);

const CONTACT_DETAILS = talk('contact_details', 'Contact details',
  `Goal: make sure the team can reach them.
Confirm the best phone number by reading it back in groups, once. Ask for an email for the confirmation and spell it back. If they would rather not give an email, that is fine: move on.
Check how they like to be called, if their name on file looks formal or misspelled.`);

const SET_FOLLOW_UP = talk('set_follow_up', 'Set a follow-up',
  `Goal: agree when we talk next, exactly.
Ask: "What day works, and what time?" Not "sometime next week". If they will not name a time, ask whether mornings or afternoons are better and say the team will try then.
Confirm the number to call. Call save_qualification with the callback time, if you have that tool.`);

const EXIT_BOOKED = end('exit_booked', 'Exit: next step set', 'prompt', 'Confirm the day and time once, say who will call them, thank them by name and say goodbye. One or two sentences.');
const EXIT_CALLBACK = end('exit_callback', 'Exit: follow-up set', 'prompt', 'Confirm when we will call back and on what number, thank them and say goodbye. One or two sentences.');
const EXIT_POLITE = end('exit_polite', 'Exit: polite no', 'prompt', 'Thank them for their time, tell them they can call this number if anything changes, and say goodbye. One sentence, no pitch.', 'failure');
const EXIT_NON_SERIOUS = end('exit_non_serious', 'Exit: not serious', 'static', 'No problem at all. Take care.', 'failure');
const EXIT_DNC = end('exit_dnc', 'Exit: do not call', 'static', 'Take care.', 'failure');
const EXIT_MESSAGE = end('exit_message', 'Exit: message taken', 'prompt', 'Tell them the team has their message and will call back, thank them and say goodbye. One sentence.');

// ---- Outbound seller follow-up ------------------------------------------------------------

const OUTBOUND_NODES: FlowNode[] = [
  talk('identify', 'Identify the lead',
    `Goal: know who you are talking to before anything else.
You already said the opening line. Wait for their answer. If they have not confirmed they are {{first_name}}, ask once: "Is this {{first_name}}?"
If they ask who is calling, say your name and {{company}} in one short sentence, then ask again.
Share nothing about the property beyond the street until they confirm. Do not ask how their day is going.`),
  talk('screener', 'Call screener or machine',
    `A recorded voice answered, not a person: a phone's call screening, an answering service, or a menu. Follow your call screening and voicemail rules for what to say.
Say one short line at most, then wait quietly. Do not pitch, ask questions or give details to a recording.`),
  talk('gatekeeper', 'Gatekeeper',
    `Someone other than {{first_name}} answered. Goal: reach {{first_name}} or learn a good time to. Keep this short and run it once per call.
Be friendly. Ask if {{first_name}} is around. If asked what it is about, say it is about a property and you would rather go over it with {{first_name}}.
Give no price, no address details and nothing from what we know. If {{first_name}} is not available, ask when is a good time and whether this is the best number.`),
  talk('intro', 'Introduction and permission',
    `Goal: say why you are calling in one breath and get a yes to a few questions.
Say how we got in touch so they are not left wondering. If {{lead_source}} is "form", they reached out to us about the property. Otherwise we are calling about {{property_address}}. If {{last_contact_summary}} has something in it, pick up from there in one sentence.
Then: "Do you have a couple of minutes for a few quick questions about it?"
Set the frame once: "If it doesn't make sense for you, just tell me no. Fair?"`),
  TRUST_CHECK,
  talk('ownership', 'Ownership',
    `Goal: confirm who owns {{property_address}} and who can decide to sell it.
Ask plainly: "You're the owner of the place on {{property_address}}, right?" If the address on file is wrong, ask for the right one and use it from here on.
Then: "Is it just you on the title, or is anyone else on there with you?"`),
  talk('co_owners', 'More than one owner',
    `More than one person owns the house. Goal: know who they are and whether they agree about selling.
Ask who else is on the title and how they are related. Ask: "Are they on the same page about selling?"
Do not treat it as a problem. If the other owner needs to hear this too, offer a call with everyone on it.`),
  talk('soft_no', 'Not interested',
    `They said they are not interested. Goal: learn whether that is never or just not now. Ask once.
Say: "Totally understand. Is that not at all, or just not right now?"
If not right now: "What would need to happen for you to consider it?" and "When would be a better time to check back?"
A firm no is a fine answer. Do not push past it.`),
  talk('interest', 'Interest check',
    `Goal: a straight answer on whether they would sell.
Ask: "Is selling that property something you'd consider?"
If they say "if the price is right", that is a yes: "That makes it easy, then I can just ask what price you'd want." Do not ask for the price yet.
If it is listed with an agent, ask whether they are under a listing agreement.`),
  talk('condition', 'Property condition',
    `Goal: know what shape the house is in and who lives there. Ask like a conversation, not a form.
"On a scale of 1 to 10, 10 being fully redone, where is it?" then "What would it take to make it a 10?"
Cover the big items if they do not come up: roof, foundation, plumbing, electrical, heating and cooling.
"Is anyone living there now, or is it vacant or rented?" Rented: lease or month to month, and are they paying. Vacant: how long.
Take what they say at face value. Do not quiz them on every repair.`),
  talk('motivation', 'Motivation',
    `Goal: learn what selling would solve for them. This matters more than the price.
The problem: "Tell me a little about what you've got going on." Then be quiet and let them talk.
The impact: "How long has that been going on?" and "What happens if nothing changes?"
The outcome: "If you could wave a magic wand, what would happen here?"
The first answer is rarely the whole reason. Say it back in their words ("It sounds like...") and ask one layer deeper. Do not pitch.`),
  talk('timeline', 'Timeline',
    `Goal: know when they want this done.
Ask: "If we agreed on a number, when would you want to close?" and "Do you have a place to go?"
More than two months out: ask what is driving that date. Right away: ask what is making it urgent. Both answers tell you more about why they are selling.`),
  talk('decision_maker', 'Decision maker',
    `Goal: know everyone who has to say yes.
Ask: "Besides you, is anyone else part of this decision?" A spouse, a sibling, an attorney, a tenant with a lease.
If there is someone, ask whether they are on board and whether they should be on the next call. Offer a call with everyone on it rather than a message passed along.`),
  talk('equity', 'Equity and what is owed',
    `Goal: know roughly what has to be paid off, so a number can work for them.
Ask: "Do you have a mortgage on it?" then "Anything else owed on it, like a second loan, back taxes, an HOA or a lien?"
If they are behind on payments, ask how far and whether a sale date has been set. Be matter of fact about it.
You are not asking for statements or account numbers. A rough figure is enough, and they can decline.`),
  talk('upfront_money', 'Money before closing',
    `They asked for money now: a deposit, moving money, something to show we are serious. Goal: be clear and kind.
Say: "I understand why you're asking. Any money in a sale like this moves through the title company at closing. That protects you and it protects us, so I can't promise anything before then."
Then ask what the money is for and how soon they need it. A fast closing date is often the real answer.
Do not promise an exception and do not say someone else will approve one.`),
  talk('positioning', 'How we work',
    `Goal: tell them plainly how {{company}} works before any talk of price. Say it in your own words and keep the promises exactly.
We are not always the highest offer. What sellers get with us is a sure sale: no agent fees, no repairs, we cover closing costs, and they pick the closing date.
We do not lower the price after signing and we do not back out at the last minute. The number only changes for something nobody told us about, and then only if they agree.
Never say "guaranteed". Then ask: "Is that the kind of sale you're looking for?"`),
  talk('price_worth', 'What they think it is worth',
    `Goal: hear their view of the house's value. This starts the price talk, so do not react to any number.
Ask: "You know that house better than I could. What do you think it's worth as it sits?"
If they answer, say "okay" and nothing more. Never call a number high or low.
If they ask you for a number first, do not guess. Follow your Offer authority rules; with no approved range, say the team works that out and you would rather not throw out a wrong number.`),
  talk('price_basis', 'How they got that number',
    `Goal: understand where their number comes from, without challenging it.
Ask: "How did you come up with that number? Not that it's a bad number, I'm just curious."
Listen for the source: a website estimate, a neighbor's sale, an agent, what they owe, or what they need to move on.
Ask what similar houses nearby have sold for. They often know, and it puts you on the same side of the table.`),
  talk('price_want', 'What they want to walk away with',
    `Goal: the number they are really looking to get, as money in their pocket.
Ask: "Setting the value aside, what are you really looking to walk away with?" Then: "Is that the total price, or what you want in your pocket after everything is paid?"
If they dodge: "Even a ballpark helps. What number would you need to see?" Ask twice at most, then move on.
Do not say any number of your own here.`),
  talk('cash_frame', 'Cash, as-is framing',
    `Goal: make sure they are comparing the right things before the last price question.
Say what a cash, as-is sale is: we pay cash, we cover closing costs, there are no commissions, we take the house as it sits, and they choose the date.
If they compare it with listing: on the open market, commissions and closing costs take a share, a buyer's inspector asks for repairs, and the payments continue while it sits. Say it in plain words. Do not invent percentages or values.
Do not quote a price unless your Offer authority rules allow it, and never in writing.`),
  talk('best_number', 'Best number',
    `Goal: ask for their best price with our terms on the table, then be quiet.
One short recap of what they need, in their words. Then: "So with cash, closing costs covered, no commissions, as-is and on your date, what's the best price you could do for me?"
Say nothing after you ask. Let them answer first.
If they come down, a calm "okay" is enough. Never ask for more right after a real drop, and never raise a number of your own to chase theirs.`),
  talk('call_back_ok', 'May we call back',
    `Their number and ours are probably far apart. Goal: be honest about it and keep the door open.
Say: "I'll be straight with you. I'm not sure we can get to that number. If we can't, would it be alright if we checked back with you down the road?"
If they ask what number would work, follow your Offer authority rules. With no approved range, say the team runs the numbers and you would rather not guess.`),
  talk('retail_seller', 'Retail seller',
    `The house is in great shape, or they want full market price, and nothing is pressing them to sell. Goal: be honest and find out if anything else is going on.
Say it straight: "At that price, listing it with an agent is probably your best route, and I don't want to waste your time."
Then one question: "If you had to pick one, is it more important to get top dollar or to be done with it quickly?"
Do not argue the price down. If top dollar is all that matters, a direct sale is not the fit and it is fine to say so.`),
  talk('second_motivation', 'Motivation, second pass',
    `They pushed back on the idea of listing, or something else came out. Goal: one more honest pass at why they would sell at all.
Ask: "Help me understand. What would selling it do for you right now?"
Listen for speed, a problem with the house, a payment they are tired of, or a change in their life. If there is a reason, say it back to them. If there is none, do not invent one.`),
  talk('hostile', 'Upset or resistant',
    `They are angry or pushing back hard on the call itself. Goal: lower the heat. Run this once per call.
Apologize once, in plain words: "I'm sorry, I didn't mean to bother you." Then be quiet and let them talk.
Do not argue, do not defend, and do not explain twice. If they say they are grieving or going through something hard, say you are sorry and offer to let them go.`,
    { global: true, global_condition: 'The caller is angry, cursing, or accusing us of harassment, and has not asked to stop being contacted' }),
  SINCERITY, DO_NOT_CALL, NEXT_STEPS, TRANSFER, TRANSFER_FAILED, CONTACT_DETAILS, SET_FOLLOW_UP,
  EXIT_BOOKED, EXIT_CALLBACK, EXIT_POLITE, EXIT_NON_SERIOUS,
  end('exit_wrong_number', 'Exit: wrong number', 'static', 'Sorry about that, I must have the wrong number. Have a good one.', 'failure'),
  end('exit_no_contact', 'Exit: nobody came on', 'prompt', 'Nobody came on the line. If your voicemail rules say to leave a message, leave it now, once, and end the call. Otherwise end the call without saying anything.', 'failure'),
  EXIT_DNC,
];

const OUTBOUND_ROUTES: FlowRoute[] = [
  go('identify', 'intro', 'They confirmed they are the person we called, or said "speaking" or "this is"'),
  go('identify', 'intro', 'They ask who is calling or what this is about, and are willing to hear it'),
  go('identify', 'gatekeeper', 'Someone else answered who knows the person we called'),
  go('identify', 'exit_wrong_number', 'They say we have the wrong number or they do not know the person'),
  go('identify', 'screener', 'A recorded voice, a call screener or an automated menu answered'),
  go('identify', 'sincerity_check', 'They are joking around or giving answers that make no sense'),
  go('identify', 'soft_no', 'They say they are not interested before hearing why we called'),
  go('identify', 'exit_polite', 'They will not say who they are after being asked twice'),
  go('screener', 'identify', 'A person comes on the line'),
  go('screener', 'exit_no_contact', 'It is a voicemail greeting or a beep'),
  go('screener', 'exit_no_contact', 'Nobody comes on after a short wait'),
  go('gatekeeper', 'intro', 'The person we called comes to the phone'),
  go('gatekeeper', 'set_follow_up', 'They gave a time to call back, or said to try again later'),
  go('gatekeeper', 'exit_wrong_number', 'They say that person moved, sold the house or has died'),
  go('gatekeeper', 'exit_polite', 'They will not help or say not to call for that person'),
  go('intro', 'ownership', 'They agreed to talk or started talking about the property'),
  go('intro', 'set_follow_up', 'It is a bad time and they are open to a call later'),
  go('intro', 'soft_no', 'They said they are not interested'),
  go('intro', 'trust_check', 'They ask how we got their number or whether this is a scam'),
  go('trust_check', 'ownership', 'They are satisfied and willing to keep talking'),
  go('trust_check', 'set_follow_up', 'They want to look us up or think about it first'),
  go('trust_check', 'exit_polite', 'They still do not trust the call and want to end it'),
  go('ownership', 'interest', 'They are the only owner, or can decide alone'),
  go('ownership', 'co_owners', 'Someone else is on the title with them'),
  go('ownership', 'gatekeeper', 'They are a tenant, a relative or someone else who does not own it'),
  go('ownership', 'exit_wrong_number', 'They never owned it or already sold it'),
  go('co_owners', 'interest', 'The other owners agree about selling, or this person speaks for them'),
  go('co_owners', 'set_follow_up', 'Another owner needs to be on the call'),
  go('co_owners', 'exit_polite', 'The owners disagree and this person does not want to go further'),
  go('soft_no', 'set_follow_up', 'Not right now, and they named a time or a reason to check back'),
  go('soft_no', 'motivation', 'They opened up about a reason they might sell'),
  go('soft_no', 'exit_polite', 'It is a firm no'),
  go('interest', 'condition', 'They are open to selling or would consider it'),
  go('interest', 'condition', 'They say it depends on the price'),
  go('interest', 'retail_seller', 'They only want full market price, or it is listed without a contract holding them'),
  go('interest', 'soft_no', 'They say they are not selling'),
  go('interest', 'exit_polite', 'It is listed with an agent under a listing agreement'),
  go('condition', 'motivation', 'Condition and who lives there are covered'),
  go('condition', 'retail_seller', 'The house is fully redone and they expect top dollar for it'),
  go('condition', 'sincerity_check', 'They stopped answering seriously'),
  go('motivation', 'timeline', 'They explained why they would sell'),
  go('motivation', 'price_worth', 'No real reason came out: they are curious what it would fetch'),
  go('motivation', 'set_follow_up', 'It is a hard time for them and they would rather talk another day'),
  go('motivation', 'sincerity_check', 'They are making things up or joking'),
  go('timeline', 'decision_maker', 'They said when they want to close, or that they have no date'),
  go('timeline', 'decision_maker', 'They need to find a place to go first'),
  go('timeline', 'set_follow_up', 'They are not ready to talk dates and want a call later'),
  go('decision_maker', 'equity', 'They decide alone, or the others are on board'),
  go('decision_maker', 'set_follow_up', 'Someone else has to be on the call before they go further'),
  go('decision_maker', 'exit_polite', 'Someone else decides and does not want to sell'),
  go('equity', 'positioning', 'They said what is owed, roughly, or that nothing is'),
  go('equity', 'positioning', 'They would rather not share that'),
  go('equity', 'upfront_money', 'They ask for money before closing'),
  go('upfront_money', 'positioning', 'They accept that money moves at closing'),
  go('upfront_money', 'next_steps', 'They want to talk it over with a person'),
  go('upfront_money', 'exit_polite', 'They will not go on without money up front'),
  go('positioning', 'price_worth', 'That is the kind of sale they want, or they are willing to hear numbers'),
  go('positioning', 'retail_seller', 'Only the highest price matters to them'),
  go('positioning', 'trust_check', 'They doubt we would keep those promises'),
  go('price_worth', 'price_basis', 'They gave a value'),
  go('price_worth', 'price_want', 'They have no idea what it is worth'),
  go('price_worth', 'price_want', 'They ask us to make an offer first'),
  go('price_basis', 'price_want', 'They explained where the number comes from'),
  go('price_basis', 'price_want', 'They will not say where it comes from'),
  go('price_basis', 'retail_seller', 'It is a full market price and nothing is pressing them to sell'),
  go('price_want', 'cash_frame', 'They gave the number they want to walk away with'),
  go('price_want', 'cash_frame', 'They would not give one after being asked twice'),
  go('price_want', 'set_follow_up', 'They need to talk to someone before naming a number'),
  go('cash_frame', 'best_number', 'They understand what a cash, as-is sale is'),
  go('cash_frame', 'best_number', 'They ask what we would pay'),
  go('cash_frame', 'retail_seller', 'They decide they would rather list it for top dollar'),
  go('best_number', 'next_steps', 'They gave their best price, or asked what happens next'),
  go('best_number', 'call_back_ok', 'They hold at a full market price'),
  go('best_number', 'set_follow_up', 'They need to think or talk to someone'),
  go('call_back_ok', 'set_follow_up', 'They are fine with us checking back'),
  go('call_back_ok', 'next_steps', 'They have room on the price and want to keep going'),
  go('call_back_ok', 'exit_polite', 'They would rather we did not'),
  go('retail_seller', 'second_motivation', 'A reason to sell came out, or they pushed back on listing'),
  go('retail_seller', 'exit_polite', 'Top dollar is all that matters to them'),
  go('retail_seller', 'set_follow_up', 'They want us to check back if it does not sell'),
  go('second_motivation', 'timeline', 'There is a real reason: speed, a problem with the house, money or a life change'),
  go('second_motivation', 'call_back_ok', 'No reason beyond price'),
  go('second_motivation', 'set_follow_up', 'They want to think about it'),
  go('hostile', 'interest', 'They calmed down and are willing to talk about the property'),
  go('hostile', 'exit_polite', 'They are still upset or want to end the call'),
  go('hostile', 'trust_check', 'They calmed down but doubt who we are'),
  go('sincerity_check', 'interest', 'They say they are serious about selling'),
  go('sincerity_check', 'next_steps', 'They are serious and only want to talk to a person'),
  go('sincerity_check', 'exit_non_serious', 'They are not serious'),
  go('do_not_call', 'exit_dnc', 'You told them they will not be contacted again'),
  go('next_steps', 'live_transfer', 'They want to talk now, they have been straight with you, and the rep is available'),
  go('next_steps', 'contact_details', 'A time is booked'),
  go('next_steps', 'set_follow_up', 'They want a call back and no time could be booked'),
  go('next_steps', 'sincerity_check', 'They ask for a person but have been joking or dodging every question'),
  go('next_steps', 'exit_polite', 'They do not want a next step'),
  go('live_transfer', 'transfer_failed', ''),
  go('transfer_failed', 'contact_details', 'A time is booked'),
  go('transfer_failed', 'set_follow_up', 'No time could be booked'),
  go('transfer_failed', 'exit_polite', 'They would rather leave it'),
  go('contact_details', 'exit_booked', 'The phone number is confirmed'),
  go('contact_details', 'exit_booked', 'They would rather not give an email'),
  go('contact_details', 'next_steps', 'They want to change the time'),
  go('set_follow_up', 'exit_callback', 'A day and time are agreed'),
  go('set_follow_up', 'exit_callback', 'They will not name a time but are fine with a call'),
  go('set_follow_up', 'exit_polite', 'They would rather not be called back'),
];

// ---- Inbound seller lead ----------------------------------------------------------------
// A seller calls us, or calls back. Be glad they called, find out why now, then
// the same discovery as an outbound call.

const INBOUND_NODES: FlowNode[] = [
  talk('greet', 'Greeting',
    `Goal: find out who is calling and which property it is about.
You already answered with your opening line. If {{caller_known}} is true, greet them by name and say you are glad they called. If not, ask their name and the address of the property.
Never say you do not have their information in front of you. If they are returning a call or a text from us, thank them for calling back.`),
  talk('why_now', 'Why they called',
    `Goal: learn what made them call today.
Ask: "What made you decide to give us a call today?" Then listen.
If they do not remember which property we reached out about, ask: "Can you remind me which property this is about?"
If they are calling about something other than selling a house, find out what they need.`),
  TRUST_CHECK,
  talk('ownership', 'Ownership',
    `Goal: confirm they own the property and can decide to sell it.
Ask: "And you're the owner?" then "Is it just you on the title, or is anyone else on there with you?"
If someone else is on the title, ask whether they agree about selling.`),
  talk('situation', 'The house',
    `Goal: understand the house and who lives there.
Ask if it is their home, a rental or empty. Rented: ask about the lease. Empty: ask how long.
"On a scale of 1 to 10, 10 being fully redone, where is it?" then "What would it take to make it a 10?" Cover roof, foundation, plumbing, electrical, heating and cooling if they do not come up.`),
  talk('motivation', 'Why sell',
    `Goal: learn what selling would solve for them.
The problem: "Tell me a little about what you've got going on." Then be quiet.
The impact: "How long has that been going on?" and "What happens if it doesn't sell?"
The outcome: "If this went exactly the way you wanted, what would that look like?"
When you can say their reason back in one sentence and they agree, move on.`),
  talk('timeline', 'Timeline',
    `Goal: when they want it done.
Ask: "If we agreed on a number, when would you want to close?" and "Do you have a place to go?"
Ask what is driving the date, fast or slow.`),
  talk('decision_maker', 'Who decides',
    `Goal: know everyone who has to say yes, and roughly what is owed.
Ask: "Besides you, is anyone else part of this decision?" Then: "Do you have a mortgage on it, or anything else owed?"
A rough figure is enough, and they can decline.`),
  talk('price_want', 'Their number',
    `Goal: the number they have in mind. Do not react to it.
Ask: "How much are you looking to get for it?" then "Is that the total price, or what you want in your pocket?"
If they dodge, ask once for a rough range and move on.
If they ask what we would pay, follow your Offer authority rules. With no approved range, say the team runs the numbers on every house and you would rather give them a real one than a guess.`),
  talk('positioning', 'How we work',
    `Goal: tell them plainly how {{company}} works.
We are not always the highest offer. What sellers get is a sure sale: no agent fees, no repairs, we cover closing costs, and they pick the date. We do not lower the price after signing and we do not back out at the last minute.
Never say "guaranteed". Ask: "Is that the kind of sale you're looking for?"`),
  talk('not_a_seller', 'Not a seller',
    `They are not calling to sell a house. Goal: take a clear message.
Get their name, the best number, and what they need in one sentence. Tell them someone from the team will call them back. Do not guess at answers you do not have.`),
  talk('upset', 'Upset caller',
    `They are angry, often about a call or text we sent. Goal: lower the heat. Run this once per call.
Apologize once: "I'm sorry about that." Then listen. Do not argue or explain twice.`,
    { global: true, global_condition: 'The caller is angry, cursing or accusing us of harassment, and has not asked to stop being contacted' }),
  SINCERITY, DO_NOT_CALL, NEXT_STEPS, TRANSFER, TRANSFER_FAILED, CONTACT_DETAILS, SET_FOLLOW_UP,
  EXIT_BOOKED, EXIT_CALLBACK, EXIT_MESSAGE, EXIT_POLITE, EXIT_NON_SERIOUS, EXIT_DNC,
];

const INBOUND_ROUTES: FlowRoute[] = [
  go('greet', 'why_now', 'We know who is calling, or they gave their name'),
  go('greet', 'not_a_seller', 'They say right away they are not calling about selling a house'),
  go('greet', 'trust_check', 'They want to know who we are and why we contacted them before saying anything'),
  go('greet', 'sincerity_check', 'They are joking around or will not say why they called'),
  go('why_now', 'ownership', 'They are calling about selling a house, or returning our call about one'),
  go('why_now', 'not_a_seller', 'They are calling about something other than selling a house'),
  go('why_now', 'trust_check', 'They are calling to find out how we got their number or whether we are real'),
  go('trust_check', 'ownership', 'They are satisfied and willing to keep talking'),
  go('trust_check', 'set_follow_up', 'They want to look us up or think about it first'),
  go('trust_check', 'exit_polite', 'They still do not trust us and want to end the call'),
  go('ownership', 'situation', 'They own it and can decide, alone or with others who agree'),
  go('ownership', 'set_follow_up', 'Another owner needs to be on the call'),
  go('ownership', 'not_a_seller', 'They do not own the property'),
  go('situation', 'motivation', 'We know who lives there and what shape it is in'),
  go('situation', 'motivation', 'They would rather not go into the condition'),
  go('situation', 'sincerity_check', 'They stopped answering seriously'),
  go('motivation', 'timeline', 'They explained why they want to sell'),
  go('motivation', 'price_want', 'They mostly want to know what they could get'),
  go('motivation', 'set_follow_up', 'It is a hard time and they would rather talk another day'),
  go('motivation', 'exit_polite', 'They are only curious and say they are not selling'),
  go('timeline', 'decision_maker', 'They gave a timeline, or said they have none'),
  go('timeline', 'decision_maker', 'They need to find a place first'),
  go('timeline', 'set_follow_up', 'They want to talk again closer to the time'),
  go('decision_maker', 'price_want', 'We know who decides'),
  go('decision_maker', 'set_follow_up', 'Someone else has to be on the call'),
  go('decision_maker', 'exit_polite', 'Someone else decides and does not want to sell'),
  go('price_want', 'positioning', 'They gave a number or a range'),
  go('price_want', 'positioning', 'They would not give one'),
  go('price_want', 'set_follow_up', 'They need to talk to someone before naming a number'),
  go('positioning', 'next_steps', 'That is the kind of sale they want, or they want to hear a number'),
  go('positioning', 'exit_polite', 'Only the highest price matters and they would rather list it'),
  go('positioning', 'trust_check', 'They doubt we would keep those promises'),
  go('not_a_seller', 'exit_message', 'You have their name, number and what they need'),
  go('not_a_seller', 'why_now', 'It turns out they do have a house to sell'),
  go('not_a_seller', 'exit_polite', 'They would rather not leave a message'),
  go('upset', 'why_now', 'They calmed down and want to talk'),
  go('upset', 'exit_polite', 'They are still upset or want to end the call'),
  go('upset', 'trust_check', 'They calmed down but doubt who we are'),
  go('sincerity_check', 'why_now', 'They say they are serious'),
  go('sincerity_check', 'next_steps', 'They are serious and only want to talk to a person'),
  go('sincerity_check', 'exit_non_serious', 'They are not serious'),
  go('do_not_call', 'exit_dnc', 'You told them they will not be contacted again'),
  go('next_steps', 'live_transfer', 'They want to talk now, they have been straight with you, and the rep is available'),
  go('next_steps', 'contact_details', 'A time is booked'),
  go('next_steps', 'set_follow_up', 'They want a call back and no time could be booked'),
  go('next_steps', 'exit_polite', 'They do not want a next step'),
  go('live_transfer', 'transfer_failed', ''),
  go('transfer_failed', 'contact_details', 'A time is booked'),
  go('transfer_failed', 'set_follow_up', 'No time could be booked'),
  go('transfer_failed', 'exit_polite', 'They would rather leave it'),
  go('contact_details', 'exit_booked', 'The phone number is confirmed'),
  go('contact_details', 'exit_booked', 'They would rather not give an email'),
  go('contact_details', 'next_steps', 'They want to change the time'),
  go('set_follow_up', 'exit_callback', 'A day and time are agreed'),
  go('set_follow_up', 'exit_callback', 'They will not name a time but are fine with a call'),
  go('set_follow_up', 'exit_polite', 'They would rather not be called back'),
];

// ---- Buyer check-in ------------------------------------------------------------------------
// A cash buyer on our list. Confirm they are still buying, get the buy box, and
// keep them warm for the next deal. Never pitch or price a property unless the
// agent's own rules and tools allow it.

const BUYER_NODES: FlowNode[] = [
  talk('identify', 'Identify the buyer',
    `Goal: know who you are talking to.
If {{caller_known}} is true, greet {{first_name}} by name and say in one sentence why you are calling: to check what they are buying right now, so we only send deals that fit. If not, ask who you are speaking with first.
If they ask who is calling, say your name and {{company}}, and that we sell houses to investors.`),
  talk('gatekeeper', 'Someone else answered',
    `Someone other than the buyer answered. Run this once. Ask if the buyer is around, or who handles buying for them now. Say only that it is about investment properties. Ask for a good time and the best number.`),
  talk('still_buying', 'Still buying',
    `Goal: a straight answer on whether they are buying now.
Ask: "Are you still buying right now?"
If they are paused, ask what would get them back in and when to check again. Keep it friendly; a buyer who is paused today buys next quarter.`),
  talk('markets', 'Markets',
    `Goal: where they buy.
Ask: "What areas are you focused on?" Cities, counties or zip codes. Ask if there is anywhere they will not buy.
Only ask for what is missing from what we already know about them.`),
  talk('property_types', 'What they buy',
    `Goal: what kind of deals fit.
Ask: "Flips, rentals, or both?" then "Single family only, or small multifamily and land too?"
Ask for the smallest house they will take, in beds and baths, if they have a floor.`),
  talk('price_and_rehab', 'Price range and rehab',
    `Goal: their price range and how much work they take on.
Ask: "What price range works for you?" then "How heavy a rehab will you take on? Paint and floors, or down to the studs?"
Ask about deal killers: foundation, fire damage, tenants in place.`),
  talk('funding', 'Funding and proof of funds',
    `Goal: how they pay and how fast.
Ask: "How do you usually fund? Cash, hard money, or private money?" then "How fast can you close once you say yes?"
Ask if they have a current proof of funds they can send the team. If the one on file is old, say so plainly and ask for a fresh one. Do not ask for account numbers or balances.`),
  talk('deal_question', 'They ask what we have',
    `They asked what we have for sale right now.
If you have the deal_lookup tool, use it and describe only what it returns. An offer goes to the team: repeat it back and note it.
If you do not have the tool, say the dispositions team sends current deals and you are making sure what they send fits. Never describe or price a property from memory.`),
  talk('read_back', 'Read back the buy box',
    `Goal: get the buy box right.
Read it back in one sentence: areas, property types, price range, rehab level, how they fund and how fast they close. Ask: "Did I get that right?"
Fix what they correct and say the corrected part back once.`),
  talk('next_steps', 'Next step',
    `Goal: one clear next step.
Offer a short call with {{rep_name}} or the dispositions team, and book it with book_appointment if you have that tool: offer two real times.
If they would rather just get deals by text or email, say the team will send what fits, and confirm the best number and email.
Call save_qualification with the buy box in the notes before you say goodbye, if you have that tool.`),
  talk('upset', 'Upset buyer',
    `They are annoyed by the call. Run this once. Apologize once: "Sorry about that." If they ask how we got the number: they are on our buyers list from public purchase records, a past deal, or their own sign-up. Then listen.`,
    { global: true, global_condition: 'The buyer is angry or annoyed about being called, and has not asked to stop being contacted' }),
  DO_NOT_CALL, TRANSFER, TRANSFER_FAILED, SET_FOLLOW_UP,
  EXIT_BOOKED, EXIT_CALLBACK,
  end('exit_list', 'Exit: stays on the list', 'prompt', 'Tell them the team will send deals that fit what they described, thank them and say goodbye. One sentence.'),
  EXIT_POLITE,
  end('exit_wrong_number', 'Exit: wrong number', 'static', 'Sorry about that, I must have the wrong number. Have a good one.', 'failure'),
  EXIT_DNC,
];

const BUYER_ROUTES: FlowRoute[] = [
  go('identify', 'still_buying', 'They confirmed who they are'),
  go('identify', 'gatekeeper', 'Someone else answered'),
  go('identify', 'exit_wrong_number', 'They say we have the wrong number or they do not buy property'),
  go('identify', 'deal_question', 'They ask right away what we have for sale'),
  go('gatekeeper', 'still_buying', 'The buyer comes to the phone'),
  go('gatekeeper', 'set_follow_up', 'They gave a time to call back'),
  go('gatekeeper', 'exit_polite', 'They will not help'),
  go('still_buying', 'markets', 'They are buying now'),
  go('still_buying', 'set_follow_up', 'They are paused and named when to check back'),
  go('still_buying', 'exit_polite', 'They are out of the business'),
  go('still_buying', 'deal_question', 'They ask what we have for sale'),
  go('markets', 'property_types', 'They said where they buy'),
  go('markets', 'property_types', 'They buy anywhere the numbers work'),
  go('markets', 'deal_question', 'They ask what we have in a certain area'),
  go('property_types', 'price_and_rehab', 'They said what kind of deals they buy'),
  go('property_types', 'price_and_rehab', 'They take anything that makes money'),
  go('property_types', 'deal_question', 'They ask what we have for sale'),
  go('price_and_rehab', 'funding', 'They gave a price range and a rehab level'),
  go('price_and_rehab', 'funding', 'They say it depends on the deal'),
  go('price_and_rehab', 'deal_question', 'They ask what we have for sale'),
  go('funding', 'read_back', 'They said how they fund and how fast they close'),
  go('funding', 'read_back', 'They would rather not go into funding'),
  go('funding', 'set_follow_up', 'They want to send proof of funds and talk after'),
  go('deal_question', 'still_buying', 'They are satisfied and we have not confirmed they are still buying'),
  go('deal_question', 'next_steps', 'They want to talk to the dispositions team about a deal'),
  go('deal_question', 'markets', 'Nothing fits right now and they will say what they are looking for'),
  go('deal_question', 'live_transfer', 'They want to make an offer now and the rep is available'),
  go('read_back', 'next_steps', 'They confirmed the buy box'),
  go('read_back', 'markets', 'The areas were wrong'),
  go('read_back', 'price_and_rehab', 'The price range or rehab level was wrong'),
  go('next_steps', 'exit_booked', 'A call is booked'),
  go('next_steps', 'exit_list', 'They would rather just be sent deals'),
  go('next_steps', 'set_follow_up', 'They want a call back and no time could be booked'),
  go('next_steps', 'live_transfer', 'They want to talk to the team now and the rep is available'),
  go('upset', 'still_buying', 'They calmed down and are willing to talk'),
  go('upset', 'exit_polite', 'They are still annoyed or want to end the call'),
  go('upset', 'set_follow_up', 'It is a bad time and they are open to a call later'),
  go('do_not_call', 'exit_dnc', 'You told them they will not be contacted again'),
  go('live_transfer', 'transfer_failed', ''),
  go('transfer_failed', 'exit_booked', 'A time is booked'),
  go('transfer_failed', 'set_follow_up', 'No time could be booked'),
  go('transfer_failed', 'exit_list', 'They would rather just be sent deals'),
  go('set_follow_up', 'exit_callback', 'A day and time are agreed'),
  go('set_follow_up', 'exit_callback', 'They will not name a time but are fine with a call'),
  go('set_follow_up', 'exit_polite', 'They would rather not be called back'),
];

// ---- Receptionist --------------------------------------------------------------------------
// The front desk: who is calling and why, sellers to acquisitions, buyers to
// dispositions, a named person when they are free, a message for everyone else.

const DESK_NODES: FlowNode[] = [
  talk('greet', 'Greeting',
    `Goal: find out who is calling and what they need.
You already answered with your opening line. Get their name if you do not have it, then ask: "What can I help you with today?"
Keep it short. You are the front desk: you find the right person, you do not work the deal.`),
  talk('sort', 'What they need',
    `Goal: put the call in one of four groups. Ask one question if it is not clear yet.
- They want to sell a house, or are returning a call about their property.
- They want to buy, or are an investor or agent asking about a property we have.
- They are asking for a person by name, or returning that person's call.
- Anything else: a vendor, a title company, a bill, a wrong number.`),
  talk('seller', 'Seller',
    `They are calling about selling. Goal: get the basics so the acquisitions team does not ask twice.
Get the property address and one sentence on why they are looking to sell. Do not talk price.
Then say you will get them to someone on the acquisitions team.`),
  talk('buyer', 'Buyer',
    `They want to buy or ask about a property. Goal: get what they are looking for.
Ask which property, or what area and price range they buy in, and whether they pay cash. Do not quote prices or terms.
Then say you will get them to the dispositions team.`),
  talk('by_name', 'Asking for a person',
    `They asked for someone by name. If {{rep_name}} is who they want and {{rep_available}} is "yes", say you will put them through. Otherwise say that person is not available right now and offer to take a message.`),
  talk('business', 'Vendor, title or other business',
    `They are a title company, a contractor, a vendor or someone with a bill or a document. Goal: get it to the right person without guessing.
Ask which property or deal it is about, and what they need from us. Do not confirm deal details, prices or closing dates to anyone.`),
  talk('message', 'Take a message',
    `Goal: a message someone can act on.
Get their name, the best number to reach them, who it is for, and what it is about in one sentence. Read the number back once.
Tell them the team will call them back. Do not promise a time you cannot keep.`),
  TRUST_CHECK, DO_NOT_CALL,
  { key: 'transfer', type: 'call_transfer', title: 'Transfer to the rep', instruction: 'prompt', body: '', settings: { transfer_to: 'rep', transfer_mode: 'warm' } },
  EXIT_MESSAGE, EXIT_POLITE, EXIT_DNC,
];

const DESK_ROUTES: FlowRoute[] = [
  go('greet', 'sort', 'They said who they are or what they need'),
  go('greet', 'trust_check', 'They want to know who we are and why we contacted them'),
  go('greet', 'message', 'They only want to leave a message'),
  go('sort', 'seller', 'They want to sell a house or are returning a call about their property'),
  go('sort', 'buyer', 'They want to buy, or ask about a property we have for sale'),
  go('sort', 'by_name', 'They ask for a person by name'),
  go('sort', 'business', 'They are a vendor, a title company or calling about a bill or a document'),
  go('sort', 'message', 'Anything else'),
  go('seller', 'transfer', 'You have the address and a rep is available'),
  go('seller', 'message', 'You have the address and no rep is available'),
  go('seller', 'trust_check', 'They want to know how we got their number before saying more'),
  go('buyer', 'transfer', 'You know what they are looking for and a rep is available'),
  go('buyer', 'message', 'You know what they are looking for and no rep is available'),
  go('buyer', 'exit_polite', 'They decide they are not interested'),
  go('by_name', 'transfer', 'The person they want is available'),
  go('by_name', 'message', 'The person they want is not available'),
  go('by_name', 'sort', 'They would rather say what it is about and let you route it'),
  go('business', 'transfer', 'It is urgent and a rep is available'),
  go('business', 'message', 'You know which deal it is about and what they need'),
  go('business', 'exit_polite', 'It is a sales call for something we did not ask about'),
  go('trust_check', 'sort', 'They are satisfied and say what they need'),
  go('trust_check', 'message', 'They want someone to call them back about it'),
  go('trust_check', 'exit_polite', 'They do not want to go further'),
  go('transfer', 'message', ''),
  go('message', 'exit_message', 'You have their name, number and what it is about'),
  go('message', 'exit_polite', 'They would rather not leave a message'),
  go('message', 'sort', 'They would rather try to reach someone now'),
  go('do_not_call', 'exit_dnc', 'You told them they will not be contacted again'),
];

export const FLOW_TEMPLATES: Record<string, { name: string; description: string; flow: () => Flow }> = {
  seller_follow_up: {
    name: 'Seller follow-up (outbound)',
    description: 'Acme Homes outbound call to a seller: identify, gatekeeper, intro, ownership, interest, condition, motivation, timeline, decision maker, what is owed, how we work, a six-step price sequence, retail and upset branches, then a live transfer or a booked call.',
    flow: make('Seller follow-up (outbound)', OUTBOUND_NODES, OUTBOUND_ROUTES),
  },
  inbound_seller: {
    name: 'Inbound seller lead',
    description: 'A seller calls in or calls back: who and which property, why now, ownership, the house, why sell, timeline, who decides, their number, how we work, then a live transfer or a booked call.',
    flow: make('Inbound seller lead', INBOUND_NODES, INBOUND_ROUTES),
  },
  buyer_check_in: {
    name: 'Buyer check-in',
    description: 'A cash buyer on the list: still buying, markets, property types, price range and rehab, funding and proof of funds, the buy box read back, then a call with dispositions or deals sent their way.',
    flow: make('Buyer check-in', BUYER_NODES, BUYER_ROUTES),
  },
  receptionist: {
    name: 'Receptionist',
    description: 'The front desk: who is calling and why, sellers to acquisitions, buyers to dispositions, a named person when they are free, vendors and title routed, and a clear message for everyone else.',
    flow: make('Receptionist', DESK_NODES, DESK_ROUTES),
  },
};

/** Which template a Acme Homes agent starts from, by its role (the seed in migration 487 uses this). */
export const SEED_BY_ROLE: Record<string, keyof typeof FLOW_TEMPLATES> = {
  lead_manager: 'seller_follow_up', buyer_assistant: 'buyer_check_in',
};
