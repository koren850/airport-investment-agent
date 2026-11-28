/** The text of a caught value: an Error's message, or whatever else was thrown as a string. */
export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
