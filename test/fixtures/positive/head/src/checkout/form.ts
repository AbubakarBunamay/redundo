export function cleanEmail(input: string): string {
  // The changed helper duplicates the shared implementation.
  return input.trim().toLowerCase();
}

export function validateEmail(input: string): boolean {
  return input.includes("@");
}
