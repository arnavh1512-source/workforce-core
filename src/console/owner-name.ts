/**
 * What companies call the person who runs this app, from one setting
 * (WF_OWNER_NAME, at most 40 characters, default "AK"). The owner's own console
 * says "you" and "Owner". Pages put it through html`` like any other text.
 */
export const ownerName = (): string => [...(process.env.WF_OWNER_NAME ?? "").replace(/\p{Cc}/gu, "").trim()].slice(0, 40).join("").trim() || "AK";

/** For where a person may not know who that is. */
export const ownerWhoRuns = (): string => `${ownerName()}, who runs this app`;

/**
 * A sentence a database function stored says "The app's owner" (0045: "The maker
 * of the app"). Only the start of the sentence is replaced, so nothing a person
 * typed into it is touched, and what is stored stays as it was.
 */
export const namedOwner = (sentence: string, called: string = ownerName()): string => sentence.replace(/^The (app's owner|maker of the app)\b/, () => called);
