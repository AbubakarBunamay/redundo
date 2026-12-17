export function cleanEmail(input: string): string {
  return input.trim().toLowerCase().replace("+", "");
}
