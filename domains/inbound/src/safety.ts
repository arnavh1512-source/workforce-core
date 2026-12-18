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

/** Opt-out words: honoured at once, in code; nothing more is sent. */
const OPT_OUT = /^\s*(stop|unsubscribe|opt[ -]?out|stop messages|don'?t message me|do not message me|band karo|bandh karo|message band)\s*[.!]*\s*$/i;
export function isOptOut(text: string): boolean {
  return OPT_OUT.test(text);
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

/** Masks phone numbers and emails in anything shown or logged. */
export function maskContact(text: string): string {
  return text
    .replace(/(\+?\d[\d\s-]{7,}\d)/g, (m) => (m.replace(/\D/g, "").length >= 8 ? `${m.slice(0, 3)}…${m.replace(/\D/g, "").slice(-2)}` : m))
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "…@…");
}
