/** Turns what the user types into a safe agent name: "Relecteur de code" becomes "relecteur-de-code". */
export function slug(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/œ/gi, "oe")
    .replace(/æ/gi, "ae")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64)
    .replace(/[-_]+$/, "")
}
export const NAME = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/
