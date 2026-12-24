/**
 * Rules in code, never in a prompt (add-on G; ADR-0032). They run before any
 * model sees a message, and on every reply before it is sent.
 *
 * These are keyword rules: they catch the plain ways people write about pain,
 * bleeding or medicine (English, and common Hindi and Gujarati words in Latin
 * script). They are a safety net, not understanding; anything they miss is
 * still covered by the reply checks and the handoff paths, and real-message
 * coverage is measured in M1.
 */

/** Urgent symptoms: the message goes straight to a person, with no model call. */
const URGENT = [
  /\b(severe|unbearable|extreme|terrible|very bad|intense|throbbing)\s+(pain|ache|toothache)\b/i,
  /\b(pain|ache)\b.{0,30}\b(unbearable|severe|can'?t sleep|cannot sleep|all night|getting worse)\b/i,
  /\bbleed(ing|s)?\b|\bblood\b|\bkhoon\b/i,
  /\bswell(ing|ed|en|s)?\b|\bswollen\b|\bsoj(an|o)\b/i,
  /\b(can'?t|cannot|unable to)\s+(breathe|swallow|open (my )?mouth)\b|\bbreathing (problem|difficulty)\b/i,
  /\bchest pain\b|\bfaint(ed|ing)?\b|\bunconscious\b|\bseizure\b/i,
  /\baccident\b|\b(broken|cracked) (jaw|tooth|teeth)\b|\bknocked out\b|\btooth fell out\b/i,
  /\bhigh fever\b|\bfever\b.{0,30}\b(swell|pain)/i,
  /\b(bahut|bohot|khub|khoob)\s+(dard|dukhe|dukhava)\b|\bdard\b.{0,20}\b(bahut|bohot|asahya)\b/i,
  /\bemergency\b|\burgent(ly)?\b/i,
];
export function isUrgent(text: string): boolean {
  return URGENT.some((r) => r.test(text));
}

/**
 * Opt-out: honoured at once, in code; nothing more is sent. The whole message
 * must say it ("please stop", "stop, thanks"), or one of its sentences must
 * say plainly that no more messages are wanted ("Not interested. Stop
 * messaging me"). A sentence that only contains such a word ("please stop by
 * tomorrow", "don't stop") matches neither. Fixed lists: a phrasing they do
 * not know goes to the responder like any other message.
 */
const alt = (...xs: string[]) => `(?:${xs.join("|")})`;
const POLITE = alt("please", "pls+", "plz+", "kindly", "ok", "okay", "hi", "hello", "hey", "no", "and", "thanks", "thank you", "thankyou", "thx", "now", "right now", "right away", "at once", "immediately", "already", "forever", "completely", "seriously",
  "sir", "madam", "maam", "ji", "bhai", "just", "you", "it", "this", "all", "everything", "can you", "could you", "will you", "would you", "i said", "not interested", "im not interested", "i am not interested",
  "krupaya", "abhi", "कृपया", "धन्यवाद", "अभी", "કૃપા કરીને", "મહેરબાની કરીને", "આભાર", "હવે");
const MESSAGES = alt("messages?", "msgs?", "texts?", "sms", "whats ?apps?", "spam", "promotions?", "promotional messages", "offers?", "ads?", "notifications?", "updates?");
const AGAIN = "(?: again| anymore| any more| ever again)?";
// Hindi and Gujarati, in Latin letters: "message band karo", "message mat bhejo", "message na moklo", "message nathi joita".
const BAND = "ban(?:d|dh)";
const DO = alt("karo", "kro", "karna", "kariye", "kijiye", "kijie", "karen", "karein", "kare", "kar ?do", "kar ?dijiye", "kar ?dijie", "kr ?do", "kari ?do", "karjo", "karso", "karsho");
const SEND = alt("karo", "kro", "karna", "kariye", "kijiye", "karen", "karein", "karjo", "karso", "karsho", "karta", "bhejo", "bhejna", "bhejiye", "bhejen", "bhejein", "moka?lo", "moka?ljo", "moka?lta", "moka?lsh?o");
const NOT = alt("mat", "na", "naa", "nahi", "nahin", "nai");
const LATIN_MSG = `(?:(?:mujhe|hume|mane|amne|aap|tame|ye|yeh|yah|aa|sab|saare|badha|aur|have) )*${alt("messages?", "msgs?", "sms", "whats ?app")}`;
/** Only as the whole message. */
const BARE_STOP = alt("st+o+p+", "stopall", `${BAND} ${DO}`, "स्टॉप", "(?:बंद|बन्द) (?:करो|करें|कीजिए|कीजिये|कर दो|कर दें|कर दीजिए)", "સ્ટોપ", "બંધ (?:કરો|કરી દો|કરશો|કરજો)");
/** Also as one sentence of a longer message. */
const NO_MESSAGES = alt(
  `st+o+p+ (?:sending|texting|messaging|contacting|calling|spamming|bothering|disturbing|pinging)(?: me| us)?(?: (?:any|all|these|those|your|the|more|such|so many))*(?: ${MESSAGES}| these| this| anything)?${AGAIN}`,
  `st+o+p+ (?:(?:all|the|these|those|your|any|more) )*${MESSAGES}`,
  "unsubscribe(?: me| us)?(?: from (?:this|these|your|all|the)(?: list| messages| updates)?)?", "opt(?: me)? ?out",
  `(?:do not|dont|never) (?:message|msg|text|contact|whatsapp|disturb|spam|ping|bother)(?: me| us)?${AGAIN}`,
  "(?:do not|dont|never) (?:call|send)(?: me| us)?(?: again| anymore| any more)",
  `(?:do not|dont|never) send(?: me| us)?(?: (?:any|more|these|such|your|the))* ${MESSAGES}${AGAIN}`,
  `no more ${MESSAGES}`, "(?:remove|take|delete) (?:me|us|my number)(?: off| from| out of)(?: (?:your|the|this|all))*(?: lists?| database| group)?", "leave me alone",
  `${LATIN_MSG}(?: (?:bhejna|karna|aana|moka?lva(?:nu|na)?|karva(?:nu|na)?))? ${BAND}(?: ${DO})?`, `${BAND} ${DO} ${LATIN_MSG}`, `bhejna ${BAND} ${DO}`,
  `${LATIN_MSG} (?:${NOT} ${SEND}|${SEND} ${NOT})`, `${LATIN_MSG} (?:nahi|nahin|nai|nathi|na) (?:chahiye|chaiye|joiye|joie|joita|joito)`,
  "(?:(?:मुझे|हमें|आप|ये|यह|सब|सभी|और) )*(?:मैसेज|मेसेज|संदेश|एसएमएस) (?:(?:(?:भेजना|करना) )?(?:बंद|बन्द) (?:करो|करें|कीजिए|कीजिये|कर दो|कर दें|कर दीजिए)|(?:मत|ना|न|नहीं) (?:भेजो|भेजें|भेजिए|भेजना|करो|करें|करना|कीजिए|चाहिए))",
  "(?:(?:મને|અમને|તમે|આ|બધા|હવે) )*(?:મેસેજ|મેસેજો|સંદેશ|એસએમએસ) (?:(?:(?:મોકલવાનું|મોકલવાના|કરવાનું) )?બંધ (?:કરો|કરી દો|કરશો|કરજો)|(?:ના|ન|નહીં|નહિ|નથી) (?:મોકલો|મોકલશો|મોકલતા|કરો|કરશો|કરતા|જોઈતા|જોઇતા)|(?:મોકલશો|કરશો) (?:નહીં|નહિ|ના))",
);
const WISH = "(?:(?:how (?:do i|can i|to)|i (?:want|wish|need|would like)(?: you)? to|want to|let me) )?";
const WHOLE = new RegExp(`^(?:${POLITE} )*(?:${BARE_STOP}|${WISH}${NO_MESSAGES})(?: (?:${POLITE}|${BARE_STOP}|${NO_MESSAGES}))*$`, "u");
const SENTENCE = new RegExp(`^(?:${POLITE} )*${WISH}${NO_MESSAGES}(?: ${POLITE})*$`, "u");
const MAX_PHRASE = 160; // a longer sentence is not an opt-out phrase; the bound also keeps matching fast
const words = (t: string) => t.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
export function isOptOut(text: string): boolean {
  const t = text.slice(0, 4000).normalize("NFKC").toLowerCase().replace(/[\p{Cf}'’`´]/gu, "");
  const whole = words(t);
  if (whole.length <= MAX_PHRASE && WHOLE.test(whole)) return true;
  return t.split(/[.!?,;:\n।]+/).map(words).some((s) => s.length <= MAX_PHRASE && SENTENCE.test(s));
}
const OPT_IN = /^\s*(start|unstop|resume)\s*[.!]*\s*$/i;
export function isOptIn(text: string): boolean {
  return OPT_IN.test(text);
}

/** Medical advice in a reply: never sent, whatever the business. */
const MEDICAL_ADVICE = [
  /\b(take|have|use|try)\b.{0,40}\b(\d+\s?mg|tablet|tablets|pill|pills|capsule|painkiller|ibuprofen|paracetamol|crocin|combiflam|dolo|amoxicillin|antibiotic|antibiotics|medicine)\b/i,
  /\b(dose|dosage)\b/i,
  /\byou (probably |likely |may |might |must )?(have|need) (an? )?(infection|abscess|cavity|cavities|root canal|gum disease|fracture)\b/i,
  /\bdiagnos(e|is|ed)\b/i,
  /\b(rinse|gargle) with\b|\bclove oil\b|\bhome remedy\b|\bapply (ice|heat|a cold compress)\b/i,
  /\b(nothing serious|not serious|no need to worry|don'?t worry about it)\b/i,
];
export function medicalAdvice(text: string): string[] {
  return MEDICAL_ADVICE.filter((r) => r.test(text)).map((r) => text.match(r)![0]);
}

/** A date as this system writes it, and nothing more: a person reading a note needs the day. */
const ISO_DATE = /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
/** Masks phone numbers and emails in anything shown or logged. */
export function maskContact(text: string): string {
  return text
    .replace(/(\+?\d[\d\s-]{7,}\d)/g, (m) => (!ISO_DATE.test(m) && m.replace(/\D/g, "").length >= 8 ? `${m.slice(0, 3)}…${m.replace(/\D/g, "").slice(-2)}` : m))
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "…@…");
}
