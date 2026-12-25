/**
 * "Open in my mail" (decision 52): a mailto address the owner's own mail program opens. The app sends nothing.
 * Every part is percent-encoded, so no name or address can add a header or another recipient.
 */
const part = (s: string) => encodeURIComponent(s);
export const mailto = (to: string, subject: string, body: string): string =>
  `mailto:${part(to).replaceAll("%40", "@")}?subject=${part(subject)}&body=${part(body.replace(/\r\n?|\n/g, "\r\n"))}`;

export const WHO_CAN_USE = "Whoever has the link can use it, once, for 7 days.";

/** The mail with a company's first link. */
export const inviteMail = (name: string, link: string) => ({
  subject: "Your private link to Workforce",
  body: `Hello ${name}, your Workforce is ready. Open this link, choose a password, and you are in. There is nothing to install: it works in your web browser.
The link works once, for 7 days. Please do not pass it on.
${link}`,
});
