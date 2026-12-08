export const GATE_PATTERNS: RegExp[] = [
  /\.no-mistakes\.yaml/i,
  /no-mistakes gate/i,
  /no-mistakes pipeline/i,
  /no-mistakes check/i,
  /no-mistakes review/i,
  /no-mistakes validat/i,
  /no_ci/i,
];

export function isGateLine(line: string): boolean {
  return GATE_PATTERNS.some((pattern) => pattern.test(line));
}
