// Frozen copy of src/lib/redact.ts at v0.2.0, the rules a later version is compared with. Do not edit.
/** Secret redaction applied to all command output; see README.md Behavior. */
import { randomUUID } from "node:crypto";

export const REDACTED = "***redacted***";
/**
 * A vendor value the redactor hid is first written as this per-process mark.
 * finishRedaction turns each surviving mark into REDACTED, so an answer says
 * values are hidden only when one is still visible in what is printed.
 */
const HIDDEN_MARK = `***hidden-${randomUUID()}***`;
const MIN_ENCODED_SECRET = 8;
const exactSecrets = new Set<string>();
let sortedSecrets: string[] | undefined;
export const SHOW_SECRETS_HINT = "A human can set showSecrets: true in the profile, or AZ_AXI_SHOW_SECRETS=1 for an environment profile, to show them";
/**
 * How secret values Azure returns are printed. `hidden` hides them and says so,
 * `shown` passes them through outside previews, and `legacy`, for a hosted run
 * without a showSecrets setting, prints exactly what 0.1 printed.
 */
export type SecretMode = "hidden" | "shown" | "legacy";
let secretMode: SecretMode = "hidden";

/** Sets the mode for this command. Registered secrets, the tool's own tokens, are always replaced. */
export function setSecretMode(mode: SecretMode): void {
  secretMode = mode;
}

/** Test shorthand for the switch: on shows, off hides. */
export function showVendorSecrets(shown: boolean): void {
  secretMode = shown ? "shown" : "hidden";
}

/** Registers one of the tool's own secrets in every form output could carry it, base64 included. */
export function registerSecret(value: string): void {
  if (!value) return;
  // JSON may write each `/` as `\\/`, also beside other escapes.
  for (const form of [value, JSON.stringify(value).slice(1, -1)]) {
    exactSecrets.add(form);
    exactSecrets.add(form.replaceAll("/", "\\/"));
  }
  // A lone surrogate has no URI form: encodeURIComponent throws on it.
  if (!/\p{Surrogate}/u.test(value)) {
    exactSecrets.add(encodeURIComponent(value));
    // RFC 3986 escapes the characters encodeURIComponent leaves alone.
    exactSecrets.add(encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`));
    exactSecrets.add(new URLSearchParams({ value }).toString().slice("value=".length));
  }
  if (Buffer.byteLength(value) >= MIN_ENCODED_SECRET) {
    const bytes = Buffer.from(value);
    // Each of the three byte alignments gives a stable core inside longer base64 text.
    for (const offset of [0, 1, 2]) {
      const core = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
        .slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
      exactSecrets.add(core);
      exactSecrets.add(core.replaceAll("+", "-").replaceAll("/", "_"));
      exactSecrets.add(encodeURIComponent(core));
      exactSecrets.add(core.replaceAll("/", "\\/"));
    }
  }
  sortedSecrets = undefined;
}

function redactRegistered(value: string): string {
  sortedSecrets ??= [...exactSecrets].sort((a, b) => b.length - a.length);
  for (const secret of sortedSecrets) value = replaceForm(value, secret, REDACTED);
  return value;
}

// A form to find in text. Its percent escapes match with their hex digits in
// any case, every other character exactly. The search looks for the longest
// part without such digits, so the text itself is never rewritten to match.
type Form = { text: string; anyCase: Set<number>; anchor: string; offset: number };
const compiled = new Map<string, Form>();
function compileForm(text: string): Form {
  const known = compiled.get(text);
  if (known) return known;
  const anyCase = new Set<number>();
  for (const { index } of text.matchAll(/%[0-9a-f]{2}/gi)) {
    for (const at of [index + 1, index + 2]) if (/[a-f]/i.test(text[at]!)) anyCase.add(at);
  }
  let offset = 0, length = 0;
  for (let start = 0, at = 0; at <= text.length; at++) {
    if (at < text.length && !anyCase.has(at)) continue;
    if (at - start > length) { offset = start; length = at - start; }
    start = at + 1;
  }
  const form = { text, anyCase, anchor: text.slice(offset, offset + length), offset };
  compiled.set(text, form);
  return form;
}
function formAt(text: string, at: number, form: Form): boolean {
  const size = form.text.length;
  if (at < 0 || at + size > text.length) return false;
  for (let index = 0; index < size; index++) {
    const found = text[at + index]!, wanted = form.text[index]!;
    if (found !== wanted && !(form.anyCase.has(index) && found.toLowerCase() === wanted.toLowerCase())) return false;
  }
  return true;
}
function indexOfForm(text: string, form: Form, from: number): number {
  for (let at = text.indexOf(form.anchor, from + form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) {
    if (formAt(text, at - form.offset, form)) return at - form.offset;
  }
  return -1;
}
// Replaces one form, left to right. A random credential fails the comparison
// within a few characters, so only a form that repeats itself costs more time.
function replaceForm(text: string, form: string, replacement: string): string {
  if (!form.includes("%")) return text.split(form).join(replacement);
  const wanted = compileForm(form);
  let result = "", from = 0;
  for (let at = indexOfForm(text, wanted, 0); at !== -1; at = indexOfForm(text, wanted, from)) {
    result += text.slice(from, at) + replacement;
    from = at + form.length;
  }
  return result + text.slice(from);
}

/** Text redaction for anything printed or journaled: the tool's own secrets, and any unfinished mark. */
export function redactText(value: string): string {
  return redactRegistered(value).replaceAll(HIDDEN_MARK, REDACTED);
}

/**
 * The caller's own secrets in a write: values the caller sent under a secret name. Azure may echo
 * one, so it is hidden where a value equals it whole and as a whole word in that write's error,
 * never inside other text, never in object keys and without the notice. A hosted run keeps 0.1 output.
 */
export function callerSecrets(sent: Record<string, unknown>): string[] {
  if (secretMode === "legacy") return [];
  return Object.entries(sent).filter(([key, value]) => typeof value === "string" && value.trim() && !isPlaceholder(value) && isSecretKeyName(key))
    .map(([, value]) => value as string).sort((a, b) => b.length - a.length);
}
export function hideCallerValues<T>(value: T, secrets: readonly string[]): T {
  if (!secrets.length) return value;
  if (typeof value === "string") return (secrets.includes(value) ? REDACTED : value) as T;
  if (Array.isArray(value)) return value.map((item) => hideCallerValues(item, secrets)) as T;
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, hideCallerValues(child, secrets)])) as T;
  return value;
}
export function hideCallerWords(text: string, secrets: readonly string[]): string {
  for (const secret of secrets) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"), REDACTED);
  return text;
}

/** Replaces every surviving mark with REDACTED and reports whether there was one. */
export function finishRedaction<T>(value: T): { value: T; hidden: boolean } {
  let hidden = false;
  const finish = (node: unknown): unknown => {
    if (typeof node === "string") {
      if (!node.includes(HIDDEN_MARK)) return node;
      hidden = true;
      return node.replaceAll(HIDDEN_MARK, REDACTED);
    }
    if (Array.isArray(node)) return node.map(finish);
    if (!isPlainObject(node)) return node;
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, finish(child)]));
  };
  return { value: finish(value) as T, hidden };
}

export const SECRETS_HIDDEN_NOTICE = `Secret values in this answer are hidden as ${REDACTED}. ${SHOW_SECRETS_HINT}`;

/**
 * Adds the hidden-values notice once when a hidden value is still visible in
 * `output`. With secrets shown only a preview or the caller's input can hide
 * one, and the notice's setting would not show it, so there is none.
 */
export function withSecretsNotice(output: Record<string, unknown>): Record<string, unknown> {
  const finished = finishRedaction(output);
  if (!finished.hidden) return finished.value;
  return secretMode === "hidden" ? { ...finished.value, secretsHidden: SECRETS_HIDDEN_NOTICE } : finished.value;
}

/** The length `value` has in print, where every mark reads REDACTED. */
export function printedLength(value: string): number {
  return value.replaceAll(HIDDEN_MARK, REDACTED).length;
}

/** Where to cut `value` so that `limit` characters are printed at most and no mark is split. */
export function cutBeforeMark(value: string, limit: number): number {
  let end = limit;
  let from = 0;
  for (let at = value.indexOf(HIDDEN_MARK); at !== -1 && at < end; at = value.indexOf(HIDDEN_MARK, from)) {
    if (at + REDACTED.length > end) return at;
    end += HIDDEN_MARK.length - REDACTED.length;
    from = at + HIDDEN_MARK.length;
  }
  for (let at = Math.max(from, end - REDACTED.length + 1); at < end; at++) if (value.startsWith(REDACTED, at)) return at;
  return end;
}

/**
 * Text that is about to be cut. Its secrets are hidden as they are in the uncut text, so none is
 * left in part at the edge. A run that does not hide what Azure returns hides only the tool's own.
 */
export function hideBeforeCut(value: string): string {
  return secretMode === "hidden" ? redact(value) : redactRegistered(value);
}

/** Like hideBeforeCut, for a reason that stays readable around what is hidden in it. */
export function hideReasonBeforeCut(text: string): string {
  return secretMode === "legacy" ? redactRegistered(text) : hideVendorReason(text);
}

const SECRET_KEY_PARTS = ["password", "secret", "token", "connectionstring", "credential", "sasuri", "sasurl"];
/** `primaryKey`, `accountKey` ...: a name ending in "key"/"keys" with a prefix (a bare `key` is not secret). */
const KEY_SUFFIX = /[a-z0-9](key|keys)$/i;
const SECRET_WORD = "(password|secret|token|connectionstring|credential|sasuri|sasurl)";
const ENDS_IN_SECRET_WORD = new RegExp(`${SECRET_WORD}s?$`);
const ENDS_IN_SINGULAR_SECRET_WORD = new RegExp(`${SECRET_WORD}$`);
/** First words of a name that states a fact about a secret and holds none, as in hasSecrets or requireClientSecret. */
const STATES_A_FACT = new Set(["is", "has", "use", "uses", "require", "requires", "allow", "enable", "disable"]);
/**
 * Which names hide which values: text under a name that contains a secret word, as in 0.1, an
 * object or list under one that ends in a secret word, and a number or flag under one that ends in
 * a singular secret word. A name that starts with a word such as has or disable hides no object,
 * number or flag, so hasSecrets, disablePasswordAuthentication, secretPermissions and maxTokens stay visible.
 */
const NAME_RULES = {
  text: (name: string) => SECRET_KEY_PARTS.some((part) => name.includes(part)) || KEY_SUFFIX.test(name),
  whole: (name: string) => ENDS_IN_SECRET_WORD.test(name) || KEY_SUFFIX.test(name),
  scalar: (name: string) => ENDS_IN_SINGULAR_SECRET_WORD.test(name) || /[a-z0-9]key$/.test(name),
  never: () => false,
} as const;
type NameRule = keyof typeof NAME_RULES;

/** A flag or null is never a secret. */
function nameRuleFor(value: unknown): NameRule {
  return typeof value === "string" ? "text" : typeof value === "number" ? "scalar" : typeof value === "boolean" || value === null ? "never" : "whole";
}

/** A word right before a secret word that says it is a cursor or a fact about one, as in nextToken, sync_token or has_password. */
const DESCRIBING_WORDS = new Set(["next", "prev", "previous", "sync", "skip", "delta", "continuation", "page", "has", "is", "no", "use", "uses", "require", "requires", "allow", "enable", "disable"]);
const STARTS_WITH_SECRET_WORD = new RegExp(`^${SECRET_WORD}s?`);

function nameWords(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** The name as one lower-case word, without the secret words a describing word stands right before. */
function undescribedName(words: string[]): string {
  let name = "";
  for (let at = 0; at < words.length; at++) {
    const secretWord = DESCRIBING_WORDS.has(words[at]!) ? STARTS_WITH_SECRET_WORD.exec(words.slice(at + 1).join(""))?.[0] : undefined;
    let covered = 0, next = at + 1;
    while (secretWord !== undefined && next < words.length && covered < secretWord.length) covered += words[next++]!.length;
    if (secretWord !== undefined && covered === secretWord.length) at = next - 1;
    else name += words[at];
  }
  return name;
}

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /AccountKey=/i,
  /SharedAccessKey=/i,
  /SharedAccessSignature/i,
  /[?&]sig=/i,
  /-----BEGIN/,
];
/**
 * Outside a legacy run, text holding `name=value` for a secret name is hidden too, bare `sig=` and
 * `token=` and connection string passwords included. A value that is exactly a placeholder,
 * optionally quoted, is left alone, and any other value is hidden.
 */
const SECRET_ASSIGNMENTS = /(?<![A-Za-z0-9_$])(?:sig|(?:access_|id_|refresh_|auth_|bearer_)?token|password|pwd|accountkey|sharedaccesskey|sharedaccesssignature)=([^&;\s#,]*)/gi;

// A placeholder may sit in quotes, or before the closing quote of a quoted flag such as 'password=<placeholder>'.
function isPlaceholder(value: string): boolean {
  const bare = value.replace(/^["']/, "").replace(/["']$/, "");
  return bare === REDACTED || bare === HIDDEN_MARK;
}

/**
 * A JWT-shaped run: `eyJ` and two dot-separated parts. Each run is matched
 * once and its dots are optional, so no input makes the scan quadratic.
 */
function hasJwt(value: string): boolean {
  for (const match of value.matchAll(/\beyJ[\w-]+(\.[\w-]+\.[\w-]*)?/g)) if (match[1] !== undefined) return true;
  return false;
}

function isSecretKeyName(key: string, rule: NameRule = "text"): boolean {
  const words = nameWords(key);
  if (rule !== "text" && STATES_A_FACT.has(words[0] ?? "")) return false;
  const name = secretMode === "legacy" ? key.toLowerCase().replace(/[-_]/g, "") : undescribedName(words);
  return name === "sas" || name === "authorization" || NAME_RULES[rule](name);
}

function isSecretString(value: string): boolean {
  if (secretMode === "legacy") return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value)) || hasJwt(value);
  if (value.includes("-----BEGIN") || hasJwt(value)) return true;
  for (const [, assigned] of value.matchAll(SECRET_ASSIGNMENTS)) if (assigned !== "" && !isPlaceholder(assigned!)) return true;
  return false;
}

function isSecureParameter(value: unknown): boolean {
  return !!value && typeof value === "object" && "type" in value &&
    typeof value.type === "string" && /^(secureString|secureObject)$/i.test(value.type);
}

/**
 * Returns a deep copy with secrets hidden, following the profile's showSecrets.
 * Input is not mutated. Pass the result through finishRedaction before printing.
 */
export function redact<T>(value: T): T {
  return (secretMode === "shown" ? registeredOnly(value) : walk(value, undefined)) as T;
}

/** Like redact, but hides secret values whatever showSecrets says: for previews and the caller's own input. */
export function hideSecrets<T>(value: T): T {
  return walk(value, undefined) as T;
}

/**
 * Raw answer text, before any cut. The tool's own secrets are always hidden. With vendor secrets
 * hidden, text that parses as JSON, or as one JSON value per line, hides by field, and any other
 * text hides its secrets by text patterns. No text is withheld.
 */
export function hideRawText(text: string): string {
  const own = redactRegistered(text);
  if (secretMode !== "hidden") return own;
  const body = own.replace(/^\uFEFF/, "");
  const byField = (json: string): string => JSON.stringify(walk(JSON.parse(json), undefined));
  try {
    return byField(body);
  } catch {
    try {
      return body.split(/\r?\n/).map((line) => (line.trim() ? byField(line) : line)).join("\n");
    } catch {
      return hideSecretText(own);
    }
  }
}

/**
 * A vendor reason placed inside a message of the tool's own: its secrets are hidden in place, and
 * when a 0.1 pattern still matches, the whole reason is hidden, so the rest of the message stays.
 */
export function hideVendorReason(text: string): string {
  const own = redactRegistered(text);
  if (secretMode === "shown") return own;
  const hidden = hideSecretText(own);
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(hidden)) || hasJwt(hidden) ? HIDDEN_MARK : hidden;
}

const AUTHORIZATION_HEADER = /\b((?:proxy-)?authorization[ \t]{0,8}[:=][ \t]{0,8})((?:bearer|basic|negotiate|ntlm|digest|token)[ \t]{1,8})?([^\s,;"'<>]+)/gi;
const QUOTED_FIELD = /"([^"\\\n]{1,80})"([ \t]{0,8}:[ \t]{0,8})"((?:[^"\\\n]|\\.)*)"/g;
const ASSIGNMENT = /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.$-]{1,80})([ \t]{0,8}=[ \t]{0,8})([^\s"'&;,<>]+)/g;
const XML_ATTRIBUTE = /(?<![A-Za-z0-9_.-])([A-Za-z_][\w.-]{0,80})=(["'])([^"'<>]*)\2/g;
const XML_ELEMENT = /<([A-Za-z_][\w.-]{0,80})>([^<]*)<\/\1>/g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{1,40}-----/g;
const PEM_END = /-----END [A-Z0-9 ]{1,40}-----/g;
const TEXT_SECRET_NAMES = new Set(["sig", "pwd", "sharedaccesssignature"]);

function secretTextName(name: string): boolean {
  if (/^\$?(?:skip|delta|continuation)token$/i.test(name)) return false;
  return TEXT_SECRET_NAMES.has(name.toLowerCase()) || isSecretKeyName(name.replace(/^\$/, ""));
}

/** Vendor text that is not JSON, such as an error page or a log: each secret is replaced by a mark, the rest is kept. */
function hideSecretText(text: string): string {
  const hide = (value: string): string => (isPlaceholder(value) ? value : HIDDEN_MARK);
  return hidePemBlocks(text)
    .replace(/\beyJ[\w-]+(\.[\w-]+\.[\w-]*)?/g, (match, rest: string | undefined) => (rest === undefined ? match : HIDDEN_MARK))
    .replace(AUTHORIZATION_HEADER, (_match, head: string, scheme: string | undefined, value: string) => `${head}${scheme ?? ""}${hide(value)}`)
    .replace(QUOTED_FIELD, (match, name: string, colon: string, value: string) => (secretTextName(name) ? `"${name}"${colon}"${hide(value)}"` : match))
    .replace(XML_ATTRIBUTE, (match, name: string, quote: string, value: string) => (secretTextName(name) && value !== "" ? `${name}=${quote}${hide(value)}${quote}` : match))
    .replace(XML_ELEMENT, (match, name: string, value: string) => (secretTextName(name) && value !== "" ? `<${name}>${hide(value)}</${name}>` : match))
    .replace(ASSIGNMENT, (match, name: string, separator: string, value: string) => (secretTextName(name) ? `${name}${separator}${hide(value)}` : match));
}

/** Key and certificate blocks: a BEGIN without an END hides the rest of the text. */
function hidePemBlocks(text: string): string {
  if (!text.includes("-----BEGIN ")) return text;
  let out = "";
  let last = 0;
  PEM_BEGIN.lastIndex = 0;
  for (let match = PEM_BEGIN.exec(text); match !== null; match = PEM_BEGIN.exec(text)) {
    PEM_END.lastIndex = match.index + match[0].length;
    const end = PEM_END.exec(text);
    out += text.slice(last, match.index) + HIDDEN_MARK;
    if (!end) return out;
    last = PEM_BEGIN.lastIndex = end.index + end[0].length;
  }
  return out + text.slice(last);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function registeredOnly(value: unknown): unknown {
  if (typeof value === "string") return redactRegistered(value);
  if (Array.isArray(value)) return value.map(registeredOnly);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, registeredOnly(child)]));
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "" ||
    (Array.isArray(value) && value.length === 0) || (isPlainObject(value) && Object.keys(value).length === 0);
}

const CONNECTION_STRING_TYPES = new Set(["apihub", "custom", "docdb", "eventhub", "mysql", "notificationhub", "postgresql", "rediscache", "servicebus", "sqlazure", "sqlserver"]);

/**
 * Records whose `value` is a secret by shape: a Key Vault secret (an id with `/secrets/`), a
 * kubeconfig, an encrypted automation variable and an App Service connection string. An ordinary
 * `{name, value}` pair is not one.
 */
function holdsSecretValue(record: Record<string, unknown>, parentKey: string | undefined): boolean {
  return (typeof record.id === "string" && /\/secrets\//i.test(record.id)) ||
    parentKey?.toLowerCase() === "kubeconfigs" ||
    record.isEncrypted === true ||
    (typeof record.type === "string" && CONNECTION_STRING_TYPES.has(record.type.toLowerCase()));
}

function walk(value: unknown, parentKey: string | undefined, secureParameter = false, secretList = false): unknown {
  if (secretList && !isEmpty(value) && typeof value !== "object" && typeof value !== "boolean") return value === REDACTED || value === HIDDEN_MARK ? value : HIDDEN_MARK;
  if (typeof value === "string") {
    if (isSecretString(value)) return HIDDEN_MARK;
    if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(value)) {
      const uri = URL.parse(value);
      if (uri?.username || uri?.password) return HIDDEN_MARK;
    }
    return redactRegistered(value);
  }
  if (Array.isArray(value)) return value.map((item) => walk(item, parentKey, secureParameter, secretList));
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;

  const record = value as Record<string, unknown>;
  const isSecretParameter =
    (parentKey !== undefined && isSecretKeyName(parentKey)) ||
    secureParameter || isSecureParameter(record);
  const template = record.template;
  const declarations = template && typeof template === "object" && "parameters" in template ? template.parameters : undefined;
  // Pair objects and values nested under secret-named parameters, and outside a legacy run the
  // records whose value is a secret by shape.
  const isSecretPair =
    "value" in record &&
    ("keyName" in record ||
      isSecretParameter ||
      ("name" in record && (parentKey === "passwords" || parentKey === "keys")) ||
      (secretMode !== "legacy" && holdsSecretValue(record, parentKey)));

  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => {
      if (key === "parameters" && child && typeof child === "object" && !Array.isArray(child) &&
          declarations && typeof declarations === "object" && !Array.isArray(declarations)) {
        return [key, Object.fromEntries(Object.entries(child).map(([name, parameter]) =>
          [name, walk(parameter, name, isSecureParameter((declarations as Record<string, unknown>)[name]))]))];
      }
      const redactChild =
        (key === "value" && isSecretPair) ||
        ((key === "defaultValue" || key === "allowedValues") && isSecretParameter) ||
        (isSecretKeyName(key, nameRuleFor(child)) && (secretMode === "legacy" ? typeof child === "string" : !isEmpty(child) && !Array.isArray(child)));
      // In a list under a secret name, scalars are hidden and records keep their own field rules.
      if (!redactChild) return [key, walk(child, key, false, secretMode !== "legacy" && Array.isArray(child) && isSecretKeyName(key, "whole"))];
      return [key, child === REDACTED || child === HIDDEN_MARK ? child : HIDDEN_MARK];
    }),
  );
}
