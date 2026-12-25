# Voice money-commands over Telegram — plan & state

> **Status 2026-08-16:** deployed in SHADOW MODE (revision `077d0e3b` + the decodes
> follow-up). The bot holds the dialogue and persists validation samples; **no money
> operation is ever executed from this path** — `voicesession.ts` imports no manager and
> a jest test pins that. The samples decide whether recognition is ever allowed to act.
> (Since EXEC-1b-B1b this holds for every organisation whose `recordRentPayments` switch is
> not on: in one where it is, a confirmed rent command is executed by the engine; see below.)

> **State 2026-12-22 (VOICE0):** still shadow mode — a finished dialogue stores a sample;
> nothing in it records money. What the tests pin:
> - Months are read on whole words, and each word fills one slot: a given name such as
>   «Μαρία» is not read as March, and a corrected «Ιούλιος» changes the month, not the tenant.
> - The month carries a year: a year said beside it («Αύγουστος 2025», «Αυγούστου του 2025»)
>   when it lies in the organisation's year −10 to +2 (a number outside that window is an
>   ordinary number); otherwise the organisation's current month or one of the two after it
>   is the coming one, and any other month its most recent past one. A number with «€» or
>   «ευρώ» is the amount; a day before a month in the genitive («15 Μαΐου») is not.
> - «νοίκι …» is read like «ενοίκιο …». A typed «πληρωμή Χ …», «ο Χ πλήρωσε …»,
>   «/πληρωμή …» or bare «Χ 300 Αύγουστος» is a command only when it names a tenant and an
>   amount and the bot understands every word of it (a name word of that tenant, a number,
>   a number word, a month, the payment word, a filler); any other word makes it an ordinary
>   sentence for the bills lane. A typed question («;», «?») or a sentence with «δεν», «δε»,
>   «μη», «μην» is not a command, with a rent word too. A message with a payment word that is
>   not a command changes nothing in an open dialogue.
> - A tenant's full stored name names him; a word that is a month form or a number word names
>   a tenant only when no other word does. A tie is asked with a numbered list, and a message
>   of numbers only answers just that question.
> - In any state of an open dialogue (a missing piece, the confirmation, after «όχι»), a
>   command with a payment word, a tenant and an amount or a month that differs from what the
>   dialogue holds starts a new dialogue from that message; the old one is stored as
>   abandoned. A message without a payment word is an answer or a correction.
> - The offset is stored after every update; a message that an open dialogue or a stored
>   sample consumed is not answered again when Telegram re-delivers it; a failed save or
>   tenant lookup puts the dialogue back as it was before the turn.
> - An answer is in time when its own Telegram time is within 10 minutes of the last turn;
>   the sweep stores a dialogue as abandoned 3 minutes after that limit.
> - (BUTTONS) The confirmation carries the buttons «Ναι» and «Όχι» (`vc:<nonce>:y|n`, a random
>   nonce). A press counts only on that message, in the chat it was sent to, while the command
>   is pending. A press from another chat is ignored, with no answer; any other press that
>   does not count is answered «Η εντολή αυτή δεν είναι πια ενεργή.» and the bot asks Telegram
>   to remove its buttons (best effort: if Telegram refuses, the buttons stay on screen and a
>   press on them is refused the same way). After «όχι» the buttons «Όνομα», «Ποσό», «Μήνας»
>   ask that piece. When Telegram refuses the buttons the confirmation is sent once more
>   without them.
> - A typed or spoken yes validates only when all of these hold: it is THE VERY NEXT MESSAGE
>   of the chat after the delivered confirmation (Telegram numbers a chat's messages in one
>   rising sequence, the bot's among them: a photo, a document, a sticker, a voice note that
>   could not be heard, anyone else's message or another message of the bot in between leaves
>   a gap); it comes from the sender who gave the command, in the dialogue's chat; it is not a
>   Telegram reply to another message nor a quote; and it is a PLAIN yes, the same for both
>   modalities: nothing but yes-words and courtesy words («ναι», «οκ», «ναι, ευχαριστώ»), no
>   question mark («σωστό;» is a question); spoken, the recogniser's yes AND a transcript that
>   is itself plain. A yes with a different piece («ναι αλλά 350», a spoken «ΝΑΙ ΓΙΑ ΙΟΥΛΙΟ»)
>   is a correction; a yes with a no-word, or anything else («ναι 300», «ΝΑΙ ΑΥΓΟΥΣΤΟ»), shows
>   the confirmation again, as does a no that does not count. Nothing of this is stored: a
>   photo or a document writes nothing of the dialogue.
> - From its first confirmation a dialogue is one InboxItem record, status
>   `awaiting_confirmation` (not a sample: the samples card does not count it, the inbox
>   routes refuse it), holding its chat; its outcome is written into it. The record is the
>   truth: after a failed turn or an api restart a press, or a message of the chat, takes the
>   dialogue up from it. A record of another chat than today's admin chat is abandoned. The
>   sweep stores an expired record as abandoned and removes its buttons. A dialogue still
>   collecting its first pieces lives in memory only; a restart loses it.

> **State 2026-12-23 (FAST):** the bot reads Telegram with a LONG poll in a loop, not a short
> poll once a minute: each turn of the dialogue and each press is handled within seconds of
> its arrival, and a press is answered (`answerCallbackQuery`) in the pass that receives it,
> before the next `getUpdates` — a minute's wait made Telegram refuse the answer (400) and
> the pressed button showed no notice. The dialogues in memory are swept after every pass;
> the pending records (a read per organisation) and the stalled bills once a minute. The
> timings of the dialogue (10 minutes, 3 minutes of grace) are unchanged.

> **State 2026-12-23 (EXEC-1a):** the ledger has a door for the bot, and NOTHING calls it yet:
> no route, no import in the dialogue's files (a jest test pins both), so a confirmed command
> still only stores a sample. `rentmanager.ts` `previewBotRentPayment` answers what a month
> owes and what one more payment of an amount and a type would leave (the quote, or a refusal
> with a Greek sentence) and never writes; `recordBotRentPayment` writes exactly that payment,
> dated the organisation's day, with the reference «Telegram», only for a quote the server
> sealed (an HMAC with a key derived from the api's `CIPHER_KEY`), only if every part of the
> quote is still true, once per dialogue and on one tenant only (its receipt is pushed onto the
> tenant's `botReceipts` by the same conditional write; a unique index over the organisation and
> the dialogue holds across tenants). The bot writes one payment, the month's paid total and the
> carried balances of the later months (and its receipt and the version); nothing else of the
> tenant is written; when the pricing would move anything else, it refuses. Both run the
> payment window's own computation; on the sandbox the ledger they leave is byte for byte what
> the window's request leaves, except what the window's save would normalise besides (an older
> payment's missing fields and attribution), which the bot leaves as stored. Wiring them into the
> dialogue is the next order (EXEC-1b).

> **State 2026-12-24 (EXEC-1b-A):** the engine that carries ONE confirmed command to its told
> outcome exists, and NOTHING calls it yet (no route, no import but its own tests: a jest test
> pins it). `botexecution.ts`: `claim` (one compare-and-set on the command's record: pending →
> `executing`, with the confirming act's id and a fresh attempt token; another act meets `busy`;
> the same act again, held to the same nonce, mode and quote, goes on under a new attempt only
> when RESUME could, else `busy`; a settled command answers the same act `done`), `run` (RECORD
> with the record's sealed quote, then SETTLE by the attempt: → `validated`, outcome
> `validated`, the outcome frozen from the receipt), `resume` (from the records alone: a claim
> left 15 s, or a failed try left 5 s / 15 s / 30 s / 60 s …, is taken over by replacing its
> attempt, and the job goes on from the record as the takeover wrote it) and `tell` (the outcome
> through a function handed to it, tries spaced 10 s / 30 s / 60 s …, ten failures →
> `undeliverable`; a notice AT LEAST once per record for `unknown` and for `undeliverable`). THE
> DIALOGUE'S FATE IS DECIDED ON THE TENANT: before it settles anything that is not a payment (a
> refusal, ten failed tries), the engine CLOSES the dialogue (`rentmanager.ts`
> `closeBotDialogue`: a closed entry pushed onto the tenant's `botReceipts` by one conditional
> update, whichever is written first, the receipt or the closed entry, decides; a closed dialogue
> never pays). The close answers `paid` → settled `already`; closed → the refusal, or after ten
> failed tries `refused` `failed`; the close failing too → `unknown`, which means the tenant's
> document could not be written, so a payment may or may not exist. It does not stay: RESUME
> resolves it by the close as soon as the tenant can be written (tried every minute for a day
> after the settle, then every hour, without end): `paid` → `recorded`, closed → `refused`
> `failed`, no such tenant → `refused` with the ledger's code, each told again; RECORD is never
> called for it again. No ledger call is made for a record that was not `executing` under the
> worker's attempt at its last read; a worker held between that read and the ledger call can
> still complete it, and the tenant's closed entry, or its version, then decides. It holds
> no sentence. The record gains `voiceCommand.mode`, `.quote` and `.execution`, and the status
> `executing`, which no sweep, list, count or request of the app touches (the samples list is
> the one reader that needed a line: neither `awaiting_confirmation` nor `executing`). The
> dialogue's EXECUTE mode, its texts and the wiring are the next order (EXEC-1b-B).

> **State 2026-12-24 (EXEC-1b-B1a):** the dialogue has a second mode, EXECUTE, up to the
> confirmation, and NOTHING in production reaches it: the mode and the look at the ledger are
> handed to the dialogue by its wiring (`VoiceHandlerDeps.executeMode`, `.previewPayment`), and
> the scanner's wiring hands neither (a jest test pins its eleven keys). In an organisation the
> wiring says is in EXECUTE mode, a RENT command (the mode follows the intent at every turn; any
> other intent is today's rehearsal) has a fourth piece, how it was paid: exactly «μετρητά»,
> «μετρητοίς» (cash), «τράπεζα», «κατάθεση», «μεταφορά», «έμβασμα» (transfer), «επιταγή» (cheque),
> case, accents, final sigma and greeklish folded, nothing fuzzy, taken OUT of the text before
> the name is looked for and before the checks of a command (in every intent of such an
> organisation); two methods are none; missing, it is asked last, «Μέθοδος πληρωμής:» with three
> buttons (keys `t` `c` `q`). With every piece there the handler looks at the ledger
> (`previewPayment`): a quote → the confirmation made of the quote's figures (its label, amount,
> month, method, date, the balance now and after, the part that covers a previous balance; its
> last line depends on whether a voice note set or changed a piece), the quote stored whole on
> the record; a refusal → the ledger's sentence with four correction buttons (the fourth,
> «Μέθοδος», key `h`); a failed look → the ledger's «ledger» sentence, the same buttons. A
> correction makes a new look; a confirmation shown again keeps its quote. An EXECUTE dialogue is
> a record from its first reply on, holding the mode, the method, the spoken flag, a tie's
> tenants and the quote (a rehearsal's record holds none of them and is written as before), so a
> restart between any two messages goes on. A yes still ends as a rehearsal's does: the
> confirming act is the next order (EXEC-1b-B1b). The ledger's refusal sentences (`_botText`)
> were reworded to the approved texts. After the reviews (FIX-1, FIX-2): what the mode
> function answers for the organisation (true, or not true: false, absent, a throw) is taken
> at the dialogue's first message and kept on it and on its record (stored only when true). A
> message or a press is acted on only when the organisation's answer read AT IT equals the
> answer the dialogue began with; another answer ends the dialogue as its time limit does
> (abandoned, buttons removed; nothing validated, nothing looked up), the message then being one
> with no dialogue. A change undone before any completed message or press leaves no trace;
> expiry does not read the answer. ONE test says what a method word is: a piece of the
> text between white spaces that, its separators (`, - – — / ( ) [ ] « » " '`) and its
> trailing sentence marks (`. ; ? !`) set aside, is one of the seven words; taken, it leaves
> its sentence marks (a question stays a question); glued to anything inside the piece it is
> not one and the text stays as it was. A method word in any correction replaces the method,
> two different ones make it unknown (asked again); «όχι» with a method word is a correction.
> The spoken flag is set when a value of a piece was taken from a voice note. When the look is
> refused with a Greek sentence of the payment writer itself («Ο … είναι εκτός της διάρκειας
> της μίσθωσης, γι' αυτό δεν δέχεται καταβολή.»), the bot shows that sentence (the lead's
> ruling: it is the app's own and says why); the «ledger» sentence is for a refusal without
> one, and for a look that failed.

> **State 2026-12-24 (EXEC-1b-B1b):** the confirming act. In an organisation whose
> `thirdParties.telegram.recordRentPayments` is exactly true (the database and the settings
> request only: a boolean or nothing, anything else 422, kept when not sent; not on the screen
> yet; at the deploy it is off everywhere) a confirmed RENT command records the payment; with the
> switch absent or false, and for another intent, the bot rehearses exactly as before. The
> scanner hands the dialogue the mode (as the pass read the organisation), the look at the ledger
> (`previewBotRentPayment`) and the engine's `claim` and `run`, both loaded at their first use;
> `voicesession.ts` and `voicecommandhandler.ts` still import no money manager. WHEN AN ACT
> COUNTS: a press only from the command's sender (another's, or one with no sender, is refused
> and the buttons stay); when a piece of the command was spoken, or the month has a bot payment
> of the last 24 hours (T4: its buttons «Ναι, και δεύτερη» «Όχι»), only the button counts: a
> typed or spoken yes shows the confirmation again with «Πατήστε το κουμπί για να
> καταχωρηθεί.», and if that cannot carry its buttons the dialogue ends (abandoned) with «Δεν
> στάλθηκαν τα κουμπιά επιβεβαίωσης, …»; otherwise a typed or spoken yes bound to the
> confirmation counts as the button. An EXECUTE record keeps the confirmation's nonce whether
> or not its buttons came (`buttonsDelivered` says which). THE ACT: claim with the act's id (a
> press: its callback query's id; a yes: its message number, which is always the message after
> the confirmation's, and is how TELL tells a yes from a press); `claimed` → run at once, settled
> → told at once; `busy` → «Η εντολή αυτή εκτελείται.»; `done` (the same act delivered again) →
> its outcome told once more; `gone` → as an act with no command. TELL: after a press the
> confirmation message is EDITED into the outcome («not modified» counts as told; «not found» /
> «can't be edited»: one new message); after a yes a new message and the confirmation's buttons
> removed; by the record's organisation's bot as it is now. Two bell notices by `createNotice`
> (no Telegram copy): `bot-payment-unknown` (T9) and `bot-payment-undeliverable` (the outcome's
> text), one per dialogue and kind, linked to the month's Rents page. RESUME and TELL run on every
> pass of the poller (after a scan with errors too) and at its start; until some command was
> ever in EXECUTE mode the pass does not load the engine (there is nothing for it). The samples
> list gains `executionState` for an executed command (nothing else of the execution or the
> quote). A failed ending of a dialogue that has no record yet keeps it in memory as it was.

> **State 2026-12-25 (EXEC-1b-B2):** the switch is on the screen. Settings → «Υπηρεσίες τρίτων» →
> «Ειδοποιήσεις Telegram», after «Chat ID διαχειριστή»: «Καταχώρηση καταβολών ενοικίου από το bot»
> with its helper; a field of the form (it starts on only when the server's answer holds exactly true), saved by itself the moment it is flipped (EXEC-1b-B3: the form's request for the organisation as stored but for the Telegram part as shown; the other sections' unsaved edits are neither sent nor lost; a failure puts it back), as by «Αποθήκευση»
> and sent as `recordRentPayments` with the Telegram settings while the section is on; with the
> section off the request is as before and the server keeps the stored value. The commands list
> under it follows the switch as SAVED (the organisation as given to the form: as loaded, and again each
> time the organisations are fetched; and each save's answer at once, even when that fetch
> fails), never the unsaved toggle: on, its title is «Εντολές στο bot»
> and its helper «Οι καταβολές ενοικίου που επιβεβαιώνετε καταχωρούνται στα Ενοίκια. …»; off,
> as before. A row's pill follows `executionState`: `recorded`/`already` «Καταχωρήθηκε» (paid,
> check), `refused` «Δεν καταχωρήθηκε» (overdue, X), `unknown` «Προς έλεγχο» (archived, warning);
> a rehearsal row keeps its pill, and a state or an outcome that is not one of the list's own
> (`constructor`, `toString`) gives the fallback pill; the footer's counts are unchanged. The bell shows
> `bot-payment-unknown` with the warning glyph and `bot-payment-undeliverable` with the coins
> glyph; a notice of the bot keeps its lines (every other notice is rendered as before). `POST /realms` checks the switch as `PATCH` does (422).

> **State 2026-12-25 (EXEC-1b-B2b):** the bot reads the switch from the organisation's stored
> settings each time the dialogue asks for its mode: at a text or voice message that can start or
> continue a dialogue and at a press on a live confirmation (one read through the model, as
> `GET /realms` and so the Settings screen read it; an attachment, a message delivered twice and a
> press refused before that point cost no read), no longer as the poller's pass loaded it before
> its long poll. It takes effect with the next such message or press: turned off, a confirmation
> whose «Ναι» has not been accepted yet records nothing, even one shown a second earlier. A
> payment whose «Ναι» was accepted while the switch was on is completed, also after a restart.
> The read has no deadline of its own, as the dialogue's other reads have none.

## What is shipped

| Piece | Where | What it does |
|---|---|---|
| Recognition container | `services/voiceasr/` | Greek wav2vec2 (int8 ONNX, AVX2-free, runs on the NAS J4125 in 1.2–2.7 s/decode), Silero VAD, flashlight-text lexicon decode over a 1..9999 Greek numeral grammar, exact CTC forced-alignment rescoring, posterior + likelihood-ratio guards. Returns RAW `p`/`lr`/`nFrames` — thresholds are the api's job. |
| Dialogue state machine | `services/api/src/managers/voicesession.ts` | Modality-independent (first message and every reply may be voice OR text), noise-tolerant (phonetic-skeleton fuzzy matching with confidence floors, three-pass reply parsing), one session per realm, 10-min TTL, abandonment sweep. |
| Router | `services/api/src/jobs/voicecommandhandler.ts` | Claims dialogue messages, never claims a bill document/photo, idempotent against Telegram batch re-delivery, saves the sample BEFORE the «Καταγράφηκε» reply. |
| Sample store | `InboxItem` `kind:'voiceCommand'` | Slots, full transcript, Telegram file_ids (audio bytes stay in Telegram), corrections, outcome, and per-decode scores (`decodes[]` — see below). |

Example dialogue (synthetic names only — never real tenant data in this repo):

    Χρήστης  (φωνητικό) «καταβολή ενοικίου Δοκιμή Κάππα»
    Bot       Ποιο είναι το ποσό; Πείτε σκέτο το ποσό ή γράψτε το με ψηφία.
    Χρήστης  (γραπτό) 350
    Bot       Για ποιον μήνα;
    Χρήστης  Αύγουστος
    Bot       Επιβεβαιώστε: καταβολή ενοικίου — ΔΟΚΙΜΗ ΚΑΠΠΑ, 350,00 €, Αύγουστος 2026.
              Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. Δοκιμαστική λειτουργία:
              δεν θα καταχωρηθεί τίποτα αυτόματα.   [ Ναι ] [ Όχι ]
    Χρήστης  (πατά) Ναι
    Bot       Καταγράφηκε ως δείγμα επικύρωσης.

### «Ποιοι πλήρωσαν;» — a question, not a command (WHOPAID)

A TYPED message whose first words are «ποιοι πλήρωσαν», «ποιος πλήρωσε», «ποιοι δεν πλήρωσαν»,
«ποιοι χρωστάνε», «ποιοι χρωστούν» or «ποιος χρωστάει» (skeleton-compared: case, accents, greeklish;
in the three «χρωστ-» words a Latin «x» may stand for χ) is answered with ONE message: the month's
rents as the Rents list shows them (✓ / ◐ / ✗ with the balance, ✗ and ◐ by the largest balance,
✓ by name, at most 40 rows) and «Σύνολο που οφείλεται». The month: a month word after the trigger
(none, two or a tie: the organisation's current month), its year a four-digit number after it,
else `yearOfMonth`. A message that also holds an AMOUNT, as the dialogue reads amounts, is what it
was before (a money command, or the bills lane). The check runs in the router BEFORE the dialogue:
an open dialogue, its record and its buttons are not read or changed, and nothing is stored. The
rows come from `rentmanager.botRentsOfMonth` (the Rents list's own `_getRentsDataByTerm`, without
the e-mail status), handed to the router by the scanner as `rentsOfMonth`. A voice note is not read
for it (the recogniser's grammar is the money commands'). Tests: `botWhoPaid.test.js`, the corpus
rows `WP-*`.

### «Αναίρεση» — a recorded payment taken back from the chat, for 24 hours (BOTUNDO, EXEC-2)

The «✓ Καταχωρήθηκε στα Ενοίκια …» message carries ONE button, «Αναίρεση» (`vu:<nonce>:u`); the
typed word «αναίρεση» (any case and accents) means the sender's most recent bot payment of the last
24 hours in that chat (an undone one is none), answered beside an open dialogue as WHOPAID is. The
bot asks once, in a new message («Να αναιρεθεί η καταβολή;», the payment, «Μετά την αναίρεση: …»)
with «Ναι, αναίρεση» / «Όχι». The question is ONE decision stored on the command's record
(`execution.undoQuestion`: its own nonce, `open` → `yes` | `no` | `refused`, the message that shows
it), stored once Telegram took it: «Όχι» closes it for good (a «Ναι, αναίρεση» after it, from a
second device, late or repeated, is refused with «Η εντολή αυτή δεν είναι πια ενεργή.» and writes
nothing), and while it waits «Αναίρεση» or the typed word opens no second one. The yes runs the
engine's `undo` (botexecution.ts): the ledger's `undoBotRentPayment` (rentmanager.ts) takes the
payment out through the payment window's own COMPUTE / COMMIT with that payment left out, in ONE
conditional write that also marks the tenant's receipt (`undone`, `undoneAt`) and requires the
receipt to be within its 24 hours at the moment of the write; then the command's record follows
(`execution.state: 'undone'`, when, by which press, on which question) and TELL turns the question
into «↩ Αναιρέθηκε η καταβολή …» and takes «Αναίρεση» off. Refusals: 24 hours from the receipt's
`at`; the payment changed in Rents; taken back already; no bot payment of the last 24 hours; the
write failed (the question's buttons stay). Who: the command's sender in the command's chat. The
switch is not asked: an undo only takes back. WHICH PAYMENT: the bot's payment names its dialogue
(`dialogueId`) and its receipt says so (`named: true`); ONLY that payment is taken back. The payment
window's save keeps no name, so after the landlord saves that month in the window within the 24
hours the bot refuses the undo («η καταβολή άλλαξε στα Ενοίκια») and he deletes the payment in the
window. A receipt written before the bot named its payments (no `named`) is never taken back by
the bot (the same refusal): figures alone cannot tell a bot payment from one the landlord entered.
Tests: `botUndo.test.js`, the EXEC-2 part of `voiceDialogueAct.test.js`.

## The calibration dataset (`voiceCommand.decodes[]`)

Every voice turn records `{mode, value, p, lr, nFrames, accept, reason, ms}` raw.
The human ναι/όχι labels these scores; without them a sample is a label with
nothing to calibrate. Declared end-to-end (container → client → session →
schema → types) because mongoose strict silently drops undeclared sub-paths —
the `chargeableAmount` incident, documented in the schema itself.

A worked example of why labels matter more than scores: on the real eval clip
whose ground truth is 96 but whose recording is clipped mid-word, the pipeline
decodes 90 with `p=0.88, lr=-6.1/26 frames` — per-frame that is a BETTER score
than a correct «τριακόσια» clip (`lr=-45.2/41`). The error is score-invisible
by construction (the truncated audio genuinely is the best evidence for 90);
only the human labels expose it, which is what the gate below counts.

## Calibration & enable-gate procedure (researched, citations below)

# Calibrating accept thresholds for the Greek voice-command shadow stream

## 1. Which calibration methods survive n = 20–100

**Use Platt scaling (penalized logistic) as the primary tool; beta calibration as a refinement on `p`; do not use isotonic regression at this sample size.**

- **Platt scaling** fits a 2-parameter sigmoid `P(correct) = σ(A·s + B)` by maximum likelihood, and was explicitly designed with small-sample regularization built in: Platt replaces the 0/1 targets with smoothed targets `t₊ = (N₊+1)/(N₊+2)`, `t₋ = 1/(N₋+2)` precisely so the fit does not saturate on small calibration sets (Platt 1999). Two parameters means ~10–15 samples per parameter at n=30 — workable.
- **Isotonic regression** (Zadrozny & Elkan 2002) is nonparametric (PAV, piecewise-constant) and is documented to overfit below roughly 1000 calibration points; Niculescu-Mizil & Caruana (2005) show Platt dominating isotonic in the small-data regime, with isotonic only overtaking at ~1000+ samples. At n=30 an isotonic fit is essentially a lookup table of your noise. **Excluded.**
- **Beta calibration** (Kull, Silva Filho & Flach, AISTATS 2017) is a 3-parameter map for scores already in [0,1]; its family contains the identity, so it cannot make an already-calibrated posterior worse the way a sigmoid forced through logit space can. Appropriate for the forward-sum posterior `p`. For the likelihood ratio `lr` (an unbounded log-score), the natural form is affine log-LR calibration `llr' = a·llr + b` trained by logistic regression — this is the standard recipe in speaker/language recognition (Brümmer & du Preez 2006, the FoCal method behind Cllr evaluation) and is mathematically the same object as Platt scaling.
- **Small-n failure mode to plan for:** at n=30 with few or zero errors you get quasi-complete separation and vanilla logistic MLE diverges. Use **Firth's penalized likelihood** (Firth 1993), which always has a finite solution, or a weakly-informative prior (Gelman et al. 2008, Cauchy(0, 2.5) on standardized coefficients). Evaluate by **leave-one-out CV**, which is nearly free at this n.

Concrete model per mode:

```
P(correct) = σ( w0 + w1 · (lr / nFrames) + w2 · logit(p) )   # Firth-penalized fit, LOOCV
```

## 2. How the KWS / utterance-verification literature sets LR thresholds

**Duration normalization is standard.** The LR test in utterance verification descends from Rose & Paul (1990) (keyword vs. filler/background likelihood ratio). The follow-on UV literature normalizes the log-LR by the number of frames in the tested segment so that a single threshold is comparable across utterance lengths: Sukkar & Lee (1996) and Lleida & Rose (2000) both define frame-normalized (time-normalized) LR scores as the test statistic; Rahim, Lee & Juang (1997) pass the segment LR through a sigmoid — i.e. calibrate it — before thresholding. In speaker verification the same problem is handled by score normalization (Z-norm/T-norm; Auckenthaler et al. 2000) and, directly on point for you, by **using duration as a calibration covariate** (Mandasari et al. 2013, "quality measure functions" for duration-varying trials).

**Implication for the current gate:** the advisory `amount lr >= -150` is an *un-normalized* total, so it is implicitly length-dependent — a 3 s «τρεις χιλιάδες εξακόσια εβδομήντα δύο» accumulates far more nats than a 0.5 s «δέκα». Convert the gate to **nats/frame** (or nats/second): `lr / nFrames`. This is the single highest-value change and is exactly what the UV literature does.

**Per-keyword thresholds are also standard.** NIST Spoken Term Detection scoring (ATWV; Fiscus et al. 2007) drove per-term operating points: the ATWV-optimal threshold depends on the term's occurrence statistics (Miller et al. 2007 derive the per-term threshold analytically), and later systems fold this into **keyword-specific score normalization** so a single global threshold works after normalization (Karakos et al. 2013). Translation for you: per-*mode* thresholds (or a mode covariate in the calibration model) are the norm, not an exotic choice.

## 3. Sequential rule: when is there enough evidence to enable auto-accept?

Target: 95% confident that FA rate < 5%, where FA = "gate accepts AND human verdict was όχι/wrong", counted **only over samples the frozen gate would have accepted** (the bound is on the conditional error of the accept region, so the denominator is accepted samples, not all samples).

**Fixed-n answer (exact, verified numerically):**

| Observed FAs | Accepted samples needed (Clopper–Pearson, one-sided 95%, FA < 5%) |
|---|---|
| 0 | **59** (rule of three ≈ 3/0.05 = 60; Hanley & Lippman-Hand 1983) |
| 1 | 93 |
| 2 | 124 |

Wilson gives 52 at k=0 but is anticonservative exactly at the zero-numerator boundary (Brown, Cai & DasGupta 2001 recommend Wilson/Jeffreys generally but note the boundary behavior); Clopper–Pearson (1934) is the conservative, defensible choice for a go/no-go gate. The Bayesian versions bracket it: uniform prior → 58, Jeffreys prior → 38 (aggressive; use only if you accept the prior argument).

**Sequential answer (samples trickle in over weeks, you peek constantly):** repeatedly applying the fixed-n test inflates the error. Two clean options:

1. **Wald SPRT** (Wald 1945) — optional stopping is built in. Test H₀: FA = 5% (unacceptable) vs H₁: FA = 1% (acceptable), α = β = 0.05. Boundaries ±ln 19 = ±2.944; each clean accepted sample adds ln(0.99/0.95) = 0.0412, each FA subtracts ln 5 = 1.609. So: **enable after 72 consecutive clean accepted samples; each FA costs 40 additional clean samples; two FAs inside the first ~7 samples crosses the reject boundary** (stay advisory, raise the threshold).
2. **Anytime-valid confidence sequences** (Howard et al. 2021; Waudby-Smith & Ramdas 2023) if you want a running upper bound on FA that is valid at every peek. Overkill here; the milestone table above used as *pre-registered checkpoints* is the pragmatic middle ground.

**Selection-bias rule:** the threshold must be **frozen before the counter starts**. Samples used to pick τ (Phase 1 below) cannot count toward the 59/72. If τ is later changed, the counter resets.

## 4. Separate thresholds per mode — yes

- **Vocabulary size shapes the score distribution under both hypotheses.** Posterior-type confidences depend directly on the competing-hypothesis space (Wessel et al. 2001): a yes/no decode competes against 1 alternative, an amount decode against up to 9998 partially-confusable numeral strings (and the clipping-truncation confusions live almost entirely in amount mode). The KWS literature's per-term thresholds / per-term normalization (Miller et al. 2007; Karakos et al. 2013) is the same phenomenon at word granularity.
- **Utterance length differs systematically by mode** (yes/no ≈ 0.3–0.6 s; amounts 1–3 s). Even after per-frame normalization, the *variance* of the normalized LR scales like 1/duration, so short-mode and long-mode distributions differ; duration-aware calibration is established practice (Mandasari et al. 2013).
- With tiny per-mode n, don't fit three fully independent models: **pool the slope, free the intercept** (fit `w1` on all modes jointly, per-mode `w0`) — a standard partial-pooling compromise.
- **Amount mode deserves a stricter target** because the clipped-«ενενήντα έξι»→90 failure is an in-grammar substitution: the truncated audio genuinely is the best evidence for "90", the free decode sees the same truncated audio, so **neither `p` nor `lr` can flag it — it is score-invisible by construction**. It will, however, surface as an FA in the human-labelled stream, which is exactly what the sequential gate is for. If you want 95%-confident FA < 2% for amounts: **149 clean accepted samples** (0.98ⁿ ≤ 0.05).

## 5. Concrete procedure over InboxItem

Rows: `kind:'voiceCommand'`, `voiceCommand.outcome ∈ {validated, rejected}` (`services/common/src/collections/inboxItem.ts`).

**Step 0 — schema (blocking prerequisite).** The current `voiceCommand` payload stores `transcript: [{text, source}]` but **no per-decode telemetry**. Mongoose strict mode silently deletes undeclared sub-paths on write — documented in this exact schema (`inboxItem.ts:53-57`, the `chargeableAmount` incident) — so the fields must be declared before the container's output is persisted. Add a declared array:

```js
decodes: [{
  mode: String,        // 'amount' | 'yesno' | 'month' | 'command'
  decoded: String,     // canonical decoded value
  p: Number,           // forward-sum forced-alignment posterior
  lr: Number,          // total log-LR (nats), Viterbi both sides
  nFrames: Number,     // post-VAD speech frames in the decoded span
  durationSec: Number,
  verdict: Boolean     // human-confirmed correct (from the dialogue turn)
}]
```

**Step 1 — normalize.** `lrNorm = lr / nFrames` (nats/frame). Retire the raw `lr >= -150` gate; keep it only as a floor if you must.

**Step 2 — calibrate (per mode, once n ≥ ~30 with ≥ 3 errors).** Fit Firth-penalized logistic `P(correct) = σ(w0_mode + w1·lrNorm + w2·logit(p))`, slope pooled across modes, intercept per mode. Validate with LOOCV. While errors < 3 (separation), skip fitting: set τ conservatively at, e.g., the 90th percentile of *rejected*-sample scores or just above the worst observed correct-sample score, and let Step 3 carry the guarantee — the FA bound comes from the counter, not from the calibration.

**Step 3 — freeze τ, count prequentially (per mode).** A nightly job (or on-write hook) scans decodes newer than the freeze date: `accepted = calibratedScore ≥ τ`; `FA = accepted && !verdict`. Maintain `{mode, tau, nAccepted, nFA, frozenAt}`.

**Step 4 — enable gate.** Auto-accept for a mode turns on when the counter reaches a pre-registered milestone: **59 accepted / 0 FA** (or 93/1, 124/2) — or the SPRT crossing (72 consecutive clean, +40 per FA) if you prefer the fully sequential rule. Expect `yesno` to qualify first (high volume, 2-word vocab), `month` next, `amount` last — with the 149/0 milestone if you adopt FA < 2% there.

**Step 5 — post-enable monitoring.** Keep labeling a sampled fraction (the dialogue's ναι/όχι confirm is already the label source). Disable the gate the moment the running count violates the next milestone (e.g., 2nd FA before 124 accepted), and return to advisory + Step 2 refit.

## References

- Platt, J. (1999). Probabilistic outputs for support vector machines and comparisons to regularized likelihood methods. *Advances in Large Margin Classifiers*.
- Zadrozny, B., Elkan, C. (2002). Transforming classifier scores into accurate multiclass probability estimates. *KDD*.
- Niculescu-Mizil, A., Caruana, R. (2005). Predicting good probabilities with supervised learning. *ICML*.
- Kull, M., Silva Filho, T., Flach, P. (2017). Beta calibration: a well-founded and easily implemented improvement on logistic calibration for binary classifiers. *AISTATS*.
- Firth, D. (1993). Bias reduction of maximum likelihood estimates. *Biometrika* 80(1).
- Gelman, A., Jakulin, A., Pittau, M., Su, Y.-S. (2008). A weakly informative default prior distribution for logistic and other regression models. *Ann. Appl. Stat.* 2(4).
- Rose, R. C., Paul, D. B. (1990). A hidden Markov model based keyword recognition system. *ICASSP*.
- Rahim, M., Lee, C.-H., Juang, B.-H. (1997). Discriminative utterance verification for connected digits recognition. *IEEE Trans. Speech Audio Process.* 5(3).
- Sukkar, R., Lee, C.-H. (1996). Vocabulary independent discriminative utterance verification for nonkeyword rejection in subword based speech recognition. *IEEE Trans. Speech Audio Process.* 4(6).
- Lleida, E., Rose, R. C. (2000). Utterance verification in continuous speech recognition: decoding and training procedures. *IEEE Trans. Speech Audio Process.* 8(2).
- Wessel, F., Schlüter, R., Macherey, K., Ney, H. (2001). Confidence measures for large vocabulary continuous speech recognition. *IEEE Trans. Speech Audio Process.* 9(3).
- Fiscus, J., Ajot, J., Garofolo, J., Doddington, G. (2007). Results of the 2006 spoken term detection evaluation. *SSCS/SIGIR Workshop*.
- Miller, D. R. H., et al. (2007). Rapid and accurate spoken term detection. *Interspeech*.
- Karakos, D., et al. (2013). Score normalization and system combination for improved keyword spotting. *ASRU*.
- Auckenthaler, R., Carey, M., Lloyd-Thomas, H. (2000). Score normalization for text-independent speaker verification systems. *Digital Signal Processing* 10.
- Brümmer, N., du Preez, J. (2006). Application-independent evaluation of speaker detection. *Computer Speech & Language* 20.
- Mandasari, M. I., Saeidi, R., McLaren, M., van Leeuwen, D. (2013). Quality measure functions for calibration of speaker recognition systems in various duration conditions. *IEEE Trans. Audio Speech Lang. Process.* 21(11).
- Hanley, J. A., Lippman-Hand, A. (1983). If nothing goes wrong, is everything all right? Interpreting zero numerators. *JAMA* 249(13).
- Clopper, C. J., Pearson, E. S. (1934). The use of confidence or fiducial limits illustrated in the case of the binomial. *Biometrika* 26.
- Brown, L. D., Cai, T., DasGupta, A. (2001). Interval estimation for a binomial proportion. *Statistical Science* 16(2).
- Wald, A. (1945). Sequential tests of statistical hypotheses. *Ann. Math. Statist.* 16(2).
- Howard, S. R., Ramdas, A., McAuliffe, J., Sekhon, J. (2021). Time-uniform, nonparametric, nonasymptotic confidence sequences. *Ann. Statist.* 49(2).
- Waudby-Smith, I., Ramdas, A. (2023). Estimating means of bounded random variables by betting. *JRSS-B* 86(1).

(All sample-size figures — 59/93/124, 149, SPRT 72/+40, uniform 58, Jeffreys 38, Wilson 52 — verified by direct binomial computation, not quoted from approximation.)


## Truncation: what was tried, what was measured, what shipped

**The problem.** A landlord releases the record button early, clipping the final
syllable. «ενενήντα έξι» (96) then decodes as 90 — and confidence *rises* as more
audio is cut (measured p=0.9994 at a 400 ms cut on a real clip). Two earlier
guards were shipped and removed; the third is what is in the code now.

**Why it is not a scoring bug.** Every scorer in the pipeline requires a
candidate to explain ALL of its characters. Given the surviving audio, the
shorter numeral genuinely *is* the better answer. Measured on a synthetic
truncation ladder (46 clips × 0/40/80/120/200/300/400 ms = 313 decodes, harness
in `~/voice-asr-eval/`, outside the repo because the clips are real speech):

- the true value was **already in the widened candidate set for 34 of 36**
  value-changing truncations, and lost by 20–108 nats. No re-ranking, no wider
  shortlist and no threshold can recover it.
- **13 of 36** value-changing truncations clear the current advisory gate
  (p≥0.80, lr≥−150). That is the real exposure the human confirmation covers.
- the likelihood ratio is **inverted** on this failure: truncated decodes score
  *better* (median −37 nats) than intact ones (−59), because a shorter word
  aligns more cleanly to less audio.

**Five candidate signals, all refuted by that ladder** — recorded so nobody
re-proposes them:

| signal | why it fails |
|---|---|
| trailing-blank run after the last emission | median 0 frames on correct AND on truncated; silero pads spans to the buffer edge, so tight-but-complete looks identical |
| non-blank mass in the final K frames | ≈1.0 on both populations; CTC is peaky (arXiv:2105.14849), so the statistic is dominated by whether one spike lands in the window |
| prefix-extensibility alone | fires on 61% of correct decodes — **round numbers are exactly the extensible ones**, so it re-asks «350» every time |
| frames-per-character ("more audio than the word accounts for") | separates the *wrong way*: truncated median 4.40 vs correct 5.42 |
| offering the top-scoring extension as the alternative | top-1 recovers the truth 0/13 times; would offer a spurious second option on 25/40 correct decodes |

**What shipped: the truncation margin** (`pipeline._truncation_margin`,
`rescore.ctc_viterbi_prefix_batch`). The question that *can* see truncation lets
the longer word **end early**: score the best PREFIX alignment of an in-grammar
continuation against the winner's COMPLETE alignment. This is Kaldi's
`final_relative_cost = best_cost_with_final − best_cost`
(`lattice-faster-decoder.cc:576`), which its endpointer thresholds at 2.0 nats
(confident) / 8.0 (permissive) in `online-endpoint.h` rules 2/3 — a continuous
"how mid-word am I" measure evaluated at the last frame with no future frames,
which is why it transfers to an already-ended file when learned end-of-query
models (Shannon et al. 2017; Chang et al. 2019) cannot: those classify a *pause*,
and a truncated clip has none. flashlight's own `LexiconDecoder` computes the
same information and throws it away — `decodeEnd()` (`LexiconDecoder.cpp:231-247`)
drops every hypothesis sitting at a non-root trie node once any word completed,
which is precisely the partial `ΕΝΕΝΗΝΤΑΕΞ…` that is the evidence.

Measured, same ladder: at θ=4 nats it fired on **0 of 25** scoreable correct
decodes — 21 of them ending «…ΕΥΡΩ», the vowel-final class that made both earlier
guards unusable — while flagging 19% of value-changing truncations, and in the
cases it flagged, **the named alternative was the truth** (88 for a decoded 80;
255 for a decoded 250). Its structural blind spot is not fixable acoustically: if
the cut removed the whole continuation there are no frames to support it and the
margin collapses, so a cut exactly at a word boundary is undetectable.

It is therefore **advisory, exactly like p and lr** — returned raw as
`truncMargin`/`truncAlt`, never gating `accept`, and persisted per decode so θ can
be fitted from confirmed samples rather than from 25 clips. The human confirmation
remains the backstop, which is the correct design and not a concession.

**Implementation notes worth keeping.** Extensions must be indexed by the
**numeral**, not the full spelling: the winner's best-scoring form is usually the
«…ΕΥΡΩ» one (speakers do say «ευρώ»), nothing extends a string ending in ΕΥΡΩ, and
indexing it disabled the check on 5 of 13 dangerous decodes before the fix.
1123 of 9999 values have a value-changing extension, so ~89% of the lexicon — every
…ΕΞΙ/…ΕΝΑ/…ΤΡΙΑ compound — is exempt for free. Cost: 0.09 s once at startup,
k≤8 extra batched alignments per amount decode.

**Also settled, so nobody chases it:** Opus's end-trim is not the problem. RFC 7845
§4.4 has the decoder discard the encoder's pad, `libopusenc` writes ≤2.5 ms of
LPC-extrapolated tail (`opusenc.c` LPC_PADDING 120), and ffmpeg honours the trim —
so the real discontinuity survives into the PCM the VAD sees. Telegram's own
encoder was **not** verified.

## Accent variants in the trie: measured INERT, do not add

The trie is built from `greeknum.int_to_words`, which emits unaccented spellings
(ΤΡΙΑΚΟΣΙΑ), while `vocab.json` carries Ά Έ Ή Ί Ό Ύ Ώ and the model's own output is
accented on every real clip (ΠΕΝΉΝΤΑ, ΚΑΚΌΣΧΙΑ, ΕΒΡΏ). `greeknum.LEXICON` already
holds the accented surface forms and the trie builder never uses them, which looks
exactly like the off-trie failure the pipeline docstring blames for pyctcdecode
returning no hypothesis on 7/10 clips.

**Measured A/B on the 46-clip eval set: no difference whatsoever.** 40/46 correct
both ways, 35 accepted-and-correct both ways, and **zero clips changed value** — at
8× the trie (319,122 spellings vs 39,922). The reason is the difference the
docstring itself describes: flashlight's beam explores off-argmax paths, so a
one-character accent substitution is absorbed, whereas pyctcdecode's exact string
match died on it. Adding accent variants buys nothing here and costs memory on a
1.5 GiB container. Revisit only if a real clip is ever shown to fail *because* of
an accent.

## Currency and cents: the design, not yet built

Landlords may say «ογδόντα ευρώ και πενήντα λεπτά». The grammar today is bare
integers 1..9999 plus an optional trailing ΕΥΡΩ, so cents cannot be expressed.

**No Greek money/ITN grammar exists to port.** Enumerated, not assumed (fetched
2026-08-17): NeMo-text-processing has 18 ITN and 17 TN languages, no `el` (and
zero issues even asking); Google's TextNormalizationCoveringGrammars ships English
and Russian only; num2words has no `lang_EL`; Microsoft Recognizers-Text (behind
LUIS/CLU prebuilt `money`) has 15 languages, no Greek; Amazon Lex V2's
`AMAZON.Currency` lists 66 locales without `el_GR`. The three Greek repos that
exist (`geoph9/Numbers2Words-Greek`, `nmantzarea/ArithmoLex`,
`ekaragiannis/number-to-greek-words`) are all number→words only. `mastermunj/to-words`
`el-GR.ts` is useful only as a word inventory — and it independently confirms
cents are **λεπτά** and 1000 splits Χίλια/Χιλιάδες, while getting the gender wrong
(«τρία χιλιάδες»), so it is not a correctness oracle. `greeknum.py` appears to be
the only Greek spoken-money→value grammar in existence.

**The blocker is resolved, and it is not what it looked like.** flashlight cannot
express optional tokens inside one lexicon entry (`Trie::insert` takes an exact
index vector — no epsilon, no repeat flag), so a naive cents grammar means a
cross-product. But its `DecodeResult` already returns a **per-frame word vector**
(`Utils.h`), and `pipeline._amount` throws it away: it filters `x >= 0` and keeps
only `w[0]`. So «ΟΓΔΟΝΤΑ ΕΥΡΩ ΚΑΙ ΠΕΝΗΝΤΑ ΛΕΠΤΑ» can decode as the word sequence
[80][ΕΥΡΩ][ΚΑΙ][50][ΛΕΠΤΑ] and be assembled into 80,50 in post-processing —
optionality by Kleene closure over words (Mohri/Pereira/Riley CSL 2002 §3.1) with
`word_score` as the insertion penalty, which is how Kaldi and SRGS `repeat="0-1"`
both do it, and how Lex's own grammar-slot example assembles a value.

**Measured cost, which decides the design:**

| lexicon | entries | trie nodes |
|---|---|---|
| shipped (1..9999 × {spaced,fused} × {—,+ΕΥΡΩ}) | 39,922 | 176,156 |
| **word-level** (`greeknum.LEXICON` + ~9 function words) | **332** | **985** |
| cross-product euros×cents, extrapolated to 9999 | ~1.98 M | ~18.7 M → **1.9–4.7 GB, impossible in 1.5 GiB** |

Rescoring is linear in candidates and in target length, and `ctc_logp_batch`
materialises T×C×(2L+1)×8 bytes: additive widening (perturb the euro slot, then
the cent slot) stays at parity with what ships; multiplicative widening wants
362 MB and seconds per decode.

**Ambiguity policy** — «τριάντα πενήντα» is 3050, not 30,50: Lex's
`AMAZON.Currency` resolves a bare two-number sequence as concatenation
("five fifteen" → 515.00) and requires the unit words for the cents reading
("five dollars fifteen cents" → 5.15). Require the marker («λεπτά», «κόμμα», «και
μισό»); resolve anything else at the confirmation, which this dialogue already has.

**Why it is not built yet, and the precondition.** Any grammar change shifts both
the posterior and the LR null distributions, which invalidates the measured −86/−247
out-of-grammar separation, the advisory gates, the truncation-margin operating
point above, and every accept counter below. It must not be done on a hunch about
what landlords say. **Precondition: count cent/colloquial forms in real shadow
transcripts first**; the samples are being collected for exactly this. When the
data justifies it, the word-level lexicon is the design — it is also 178× smaller
than the shipped trie, so it is a simplification, not just a feature.

## Owed work (honest ledger)

- **Fit θ for the truncation margin** from confirmed samples. It ships advisory at
  a measured-safe bracket; 25 clips cannot set a money threshold. The gating study
  the literature calls for (≥200 real clips stratified by final character, FP
  measured at the 0 ms condition per character class) needs real voice notes.
- **Decide on cents** once the shadow transcripts say whether anyone speaks them.
  Design and cost table are above; the precondition is demand data, not effort.
- **Re-validate after ANY grammar change** — the out-of-grammar separation, the
  advisory gates, the truncation operating point and the accept counters all
  assume today's lexicon.
- **Review surface in the app** — a read-only «Φωνητικές εντολές (δοκιμαστική
  λειτουργία)» card so the landlord can see accumulated samples. The bell is the
  wrong home (it is action-oriented and its list query filters
  status∈{processing,pending}); the third-parties settings page (where Telegram
  is configured) is the proposed home. Mock pending approval.
- **Backup coverage**: both `inboxitems` AND `telegramoffsets` are in
  `COLLECTIONS_TO_BACKUP` (verified 2026-08-22), so voice samples and the poller
  cursor both survive a restore. The older note here said the offset was not
  backed up; that is stale.
