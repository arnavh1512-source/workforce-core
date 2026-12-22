/**
 * Which kinds of file the workspace accepts (ADR-0043), decided from the name's
 * ending and the content's signature together. Documents are not parsed: an
 * office file is only checked to be an archive.
 */
export const KINDS = ["pdf", "docx", "xlsx", "csv", "txt", "md", "png", "jpg"] as const;
export type Kind = (typeof KINDS)[number];

export class KindRefused extends Error {}

const startsWith = (data: Buffer, sig: number[]) => data.length >= sig.length && sig.every((b, i) => data[i] === b);
const SIGNATURE = {
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
  zip: [0x50, 0x4b, 0x03, 0x04],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpg: [0xff, 0xd8, 0xff],
};

/** UTF-8 with no control bytes but tab, line breaks and form feed, and not one of the binary kinds. */
function isText(data: Buffer): boolean {
  if (Object.values(SIGNATURE).some((s) => startsWith(data, s))) return false;
  for (const b of data) if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

export function fileKind(name: string, data: Buffer): Kind {
  const ending = /\.([A-Za-z]+)$/.exec(name.trim())?.[1]?.toLowerCase() ?? "";
  const kind = (ending === "jpeg" ? "jpg" : ending) as Kind;
  if (!KINDS.includes(kind)) throw new KindRefused("Only pdf, docx, xlsx, csv, txt, md, png or jpg files can be added, and the name must end with one of these.");
  if (data.length === 0) throw new KindRefused("That file is empty.");
  const matches =
    kind === "pdf" ? startsWith(data, SIGNATURE.pdf)
    : kind === "docx" || kind === "xlsx" ? startsWith(data, SIGNATURE.zip)
    : kind === "png" || kind === "jpg" ? startsWith(data, SIGNATURE[kind])
    : isText(data);
  if (!matches) {
    const hint = kind === "csv" || kind === "txt" || kind === "md" ? " A text file must be saved as UTF-8." : "";
    throw new KindRefused(`The content does not look like a ${kind} file, although the name ends in .${ending}. Nothing was added.${hint}`);
  }
  return kind;
}

/** The type to show an image as, only if its own signature is right. */
export function checkImage(kind: string, data: Buffer): "image/png" | "image/jpeg" | null {
  if (kind === "png" && startsWith(data, SIGNATURE.png)) return "image/png";
  if (kind === "jpg" && startsWith(data, SIGNATURE.jpg)) return "image/jpeg";
  return null;
}
