#!/usr/bin/env bun
/**
 * Lint the English source strings (public/_locales/en/messages.json) and the
 * code that uses them.
 *
 * The English file is the Transifex source for all other languages, so its
 * quality decides how well the extension can be translated. The rules follow
 * the Nextcloud translation guidelines:
 * https://docs.nextcloud.com/server/latest/developer_manual/basics/translations.html
 * plus the rules of the browser i18n format (`chrome.i18n` / Transifex type CHROME),
 * which has no plural support.
 *
 * Usage:
 *   bun run lint:i18n                     # lint, exit 1 on errors
 *   bun run lint:i18n --strict            # also exit 1 on warnings
 *   bun run lint:i18n --update-baseline   # accept all current errors (avoid!)
 *
 * Known violations that need a larger refactoring are listed in
 * scripts/i18n/lint-baseline.json. A baseline entry that no longer matches
 * anything is reported as an error, so the list can only shrink.
 *
 * (Generated with the help of Claude Opus 5.5)
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export type Severity = "error" | "warning";

export interface Finding {
    rule: string;
    severity: Severity;
    message: string;
    file: string;
    line?: number;
    column?: number;
    /** The translation key the finding belongs to, if any. */
    key?: string;
}

export interface MessageEntry {
    message: string;
    description?: string;
    placeholders?: Record<string, { content: string; example?: string }>;
}

export type Messages = Record<string, MessageEntry>;

export interface BaselineEntry {
    rule: string;
    file: string;
    key?: string;
    reason?: string;
}

export const GUIDELINES_URL = "https://docs.nextcloud.com/server/latest/developer_manual/basics/translations.html";

const KEY_RE = /^[A-Za-z0-9_]+$/;
const PLACEHOLDER_TOKEN_RE = /\$([A-Za-z0-9_]+)\$/g;
/** Placeholder names whose numeric value is an identifier, not an amount. */
const NON_COUNT_PLACEHOLDER_RE = /(^|_)(code|id|port|year|version|status)(_|$)/i;
const ALLOWED_ENTRY_PROPS = new Set(["message", "description", "placeholders"]);

// --------------------------------------------------------------------------
// messages.json scanning
// --------------------------------------------------------------------------

interface KeyLocation {
    key: string;
    line: number;
    column: number;
}

/**
 * Find the top-level keys of a JSON object with their line numbers. JSON.parse
 * silently drops duplicate keys, so this is also how duplicates are found.
 */
export function scanTopLevelKeys(raw: string): KeyLocation[] {
    const keys: KeyLocation[] = [];
    let depth = 0;
    let line = 1;
    let lineStart = 0;
    let expectKey = false;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === "\n") {
            line++;
            lineStart = i + 1;
        } else if (ch === "{") {
            depth++;
            expectKey = depth === 1;
        } else if (ch === "}") {
            depth--;
        } else if (ch === "[") {
            depth++;
        } else if (ch === "]") {
            depth--;
        } else if (ch === ",") {
            expectKey = depth === 1;
        } else if (ch === '"') {
            const start = i;
            let value = "";
            i++;
            while (i < raw.length && raw[i] !== '"') {
                if (raw[i] === "\\") {
                    value += raw[i] + raw[i + 1];
                    i += 2;
                    continue;
                }
                value += raw[i];
                i++;
            }
            if (depth === 1 && expectKey) {
                keys.push({ key: JSON.parse(`"${value}"`), line, column: start - lineStart + 1 });
                expectKey = false;
            }
        }
    }
    return keys;
}

function stripPlaceholders(message: string): string {
    // Keep the length so that offsets stay meaningful, and use a neutral letter
    // so that word-boundary rules do not fire on placeholder names.
    return message.replace(PLACEHOLDER_TOKEN_RE, (m) => "X".repeat(m.length));
}

interface TextRule {
    rule: string;
    severity: Severity;
    re: RegExp;
    message: (match: RegExpExecArray, text: string) => string | null;
}

const CANONICAL_NAMES: Record<string, string> = {
    nextcloud: "Nextcloud",
    passman: "Passman",
    owncloud: "ownCloud",
};

const CANONICAL_ACRONYMS: Record<string, string> = {
    url: "URL",
    urls: "URLs",
    json: "JSON",
    csv: "CSV",
    otp: "OTP",
    totp: "TOTP",
    hotp: "HOTP",
    api: "API",
    http: "HTTP",
    https: "HTTPS",
    ssl: "SSL",
    tls: "TLS",
    pin: "PIN",
};

export const TEXT_RULES: TextRule[] = [
    {
        rule: "ellipsis",
        severity: "error",
        re: /(?<!\.)\.\.\.(?!\.)/g,
        message: () => 'Use the Unicode ellipsis "…" (U+2026) instead of three dots.',
    },
    {
        rule: "ellipsis-space",
        severity: "error",
        re: /[ \t]…/g,
        message: () => 'Use a non-breaking space (U+00A0) before "…", not a regular space.',
    },
    {
        rule: "ascii-quotes",
        severity: "error",
        re: /[‘’‚‛´`“”„]/g,
        message: (m) => `Use ASCII quotes (' or ") instead of "${m[0]}".`,
    },
    {
        rule: "contraction",
        severity: "error",
        re: /\b(?:[A-Za-z]+n't|(?:I|you|we|they|he|she)'(?:m|re|ve|ll|d)|(?:it|that|there|here|what|who|where|let)'s)\b/gi,
        message: (m) => `Spell out the contraction "${m[0]}", for example "do not" instead of "don't".`,
    },
    {
        rule: "cannot",
        severity: "error",
        re: /\bcan not\b/gi,
        message: () => 'Write "cannot" instead of "can not".',
    },
    {
        rule: "id-uppercase",
        severity: "error",
        re: /\b(?:id|Id|iD)(s?)\b/g,
        message: (m) => `Write "ID${m[1]}" in uppercase instead of "${m[0]}".`,
    },
    {
        rule: "plural-hack",
        severity: "error",
        re: /\((?:s|es|ies)\)|[A-Za-z]\/s\b/gi,
        message: (m) =>
            `"${m[0]}" only works in English. Use a wording where the noun does not depend on the number, ` +
            'for example "Imported items: $COUNT$".',
    },
    {
        rule: "whitespace",
        severity: "error",
        re: /^\s+|\s+$/g,
        message: () => "Leading or trailing whitespace usually means the string is concatenated. Translate the whole sentence.",
    },
    {
        rule: "whitespace",
        severity: "error",
        re: /(?<=\S)[ \t]{2,}(?=\S)|\t/g,
        message: () => "Use single spaces only.",
    },
    {
        rule: "space-before-punctuation",
        severity: "error",
        re: /[ \t]+[,.:;!?](?=\s|$)/g,
        message: (m) => `Remove the space before "${m[0].trim()}". Languages that need it add it in their translation.`,
    },
    {
        rule: "repeated-punctuation",
        severity: "error",
        re: /(?<!\.)\.\.(?!\.)|[,:;]{2,}|[!?]{2,}/g,
        message: (m) => `Repeated punctuation "${m[0]}".`,
    },
    {
        rule: "html",
        severity: "error",
        re: /<\/?[A-Za-z][^>]*>/g,
        message: (m) => `Keep markup out of translations ("${m[0]}"). Pass it in through placeholders.`,
    },
    {
        rule: "product-name",
        severity: "error",
        re: /\b(?:nextcloud|passman|owncloud)\b/gi,
        message: (m) => {
            const canonical = CANONICAL_NAMES[m[0].toLowerCase()];
            return m[0] === canonical ? null : `Write "${canonical}" instead of "${m[0]}".`;
        },
    },
    {
        rule: "acronym-case",
        severity: "error",
        re: /\b(?:urls?|json|csv|otp|totp|hotp|api|https?|ssl|tls|pin)\b(?!:\/\/)/gi,
        message: (m) => {
            const canonical = CANONICAL_ACRONYMS[m[0].toLowerCase()];
            return m[0] === canonical ? null : `Write "${canonical}" instead of "${m[0]}".`;
        },
    },
    {
        rule: "terminology",
        severity: "warning",
        re: /\busers?\b/gi,
        message: () =>
            'Nextcloud guidelines: say "account" when you mean a profile or entity, and "people" when you mean humans, instead of "user".',
    },
    {
        rule: "terminology",
        severity: "warning",
        re: /\badmin(?:istrator)?s?\b/gi,
        message: () =>
            'Nextcloud guidelines: refer to the "administration" as an organizational entity instead of an admin/administrator.',
    },
];

function lintText(key: string, text: string, push: (f: Omit<Finding, "file">) => void) {
    for (const rule of TEXT_RULES) {
        rule.re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = rule.re.exec(text)) !== null) {
            if (m[0].length === 0) {
                rule.re.lastIndex++;
                continue;
            }
            const message = rule.message(m, text);
            if (message) {
                push({ rule: rule.rule, severity: rule.severity, message, key });
            }
        }
    }
}

function lintPlaceholders(key: string, entry: MessageEntry, push: (f: Omit<Finding, "file">) => void) {
    const placeholders = entry.placeholders ?? {};
    if (typeof placeholders !== "object" || Array.isArray(placeholders)) {
        push({ rule: "placeholder-definition", severity: "error", message: '"placeholders" must be an object.', key });
        return;
    }
    const defined = new Map(Object.entries(placeholders).map(([name, def]) => [name.toLowerCase(), { name, def }]));
    const used = new Set<string>();
    const message = entry.message;

    // Tokens like $NAME$ and the escape $$ are fine, anything else with a $ is not.
    const withoutTokens = message.replace(/\$\$/g, "").replace(PLACEHOLDER_TOKEN_RE, (_m, name: string) => {
        used.add(name.toLowerCase());
        return "";
    });
    for (const m of withoutTokens.matchAll(/\$(\d)?/g)) {
        push(
            m[1]
                ? {
                      rule: "placeholder-positional",
                      severity: "error",
                      message: `Use a named placeholder like $COUNT$ instead of "$${m[1]}", so translators know what is inserted.`,
                      key,
                  }
                : {
                      rule: "placeholder-syntax",
                      severity: "error",
                      message: 'Stray "$". Write "$$" for a literal dollar sign.',
                      key,
                  },
        );
    }

    for (const name of used) {
        if (!defined.has(name)) {
            push({
                rule: "placeholder-undefined",
                severity: "error",
                message: `Placeholder $${name.toUpperCase()}$ is not defined in "placeholders".`,
                key,
            });
        }
    }

    const indexes: number[] = [];
    for (const [lower, { name, def }] of defined) {
        if (!used.has(lower)) {
            push({
                rule: "placeholder-unused",
                severity: "error",
                message: `Placeholder "${name}" is defined but not used in the message.`,
                key,
            });
        }
        if (!def || typeof def !== "object" || typeof def.content !== "string" || !/^\$[1-9]$/.test(def.content)) {
            push({
                rule: "placeholder-definition",
                severity: "error",
                message: `Placeholder "${name}" needs a "content" of "$1" to "$9".`,
                key,
            });
        } else {
            indexes.push(Number(def.content.slice(1)));
        }
        if (!def || typeof def.example !== "string" || def.example.trim() === "") {
            push({
                rule: "placeholder-definition",
                severity: "error",
                message: `Placeholder "${name}" needs an "example", translators see it as context.`,
                key,
            });
        }
    }
    const sorted = [...new Set(indexes)].sort((a, b) => a - b);
    if (sorted.length !== indexes.length || sorted.some((n, i) => n !== i + 1)) {
        push({
            rule: "placeholder-definition",
            severity: "error",
            message: `Placeholder contents must be $1, $2, … without gaps or duplicates (found ${indexes.map((n) => "$" + n).join(", ")}).`,
            key,
        });
    }

    // Plurals: the browser i18n format has no plural forms. A number next to an
    // inflected word ("$COUNT$ credentials") cannot be translated correctly in
    // languages with several plural forms. The label form "Credentials: $COUNT$"
    // works in every language.
    for (const m of message.matchAll(PLACEHOLDER_TOKEN_RE)) {
        const info = defined.get(m[1].toLowerCase());
        if (!info || !/^\d+$/.test(info.def?.example ?? "") || NON_COUNT_PLACEHOLDER_RE.test(info.name)) {
            continue;
        }
        const before = message.slice(0, m.index).replace(/[\s ]+$/, "");
        if (before === "" && message.trim() === m[0]) {
            continue;
        }
        if (/[:/]$/.test(before)) {
            continue;
        }
        push({
            rule: "plural-count",
            severity: "error",
            message:
                `The number ${m[0]} is part of the sentence, which needs plural forms that the browser i18n format does not support. ` +
                `Put it after a label instead, for example "Imported items: ${m[0]}" or "Selected: $SELECTED$/$TOTAL$".`,
            key,
        });
    }
}

/**
 * Whether substitution $index is appended as a detail at the end of the message,
 * like "Error: $ERROR$" or "Invalid response: [$CODE$] $TEXT$". Inserting a
 * translated error text there is fine, it does not build a sentence.
 */
export function isAppendedDetail(entry: MessageEntry, index: number): boolean {
    const name = Object.entries(entry.placeholders ?? {}).find(([, def]) => def?.content === `$${index}`)?.[0];
    if (!name) {
        return false;
    }
    const m = new RegExp(`\\$${name}\\$`, "i").exec(entry.message);
    if (!m) {
        return false;
    }
    const before = entry.message.slice(0, m.index).replace(/[\s ]+$/, "");
    const after = entry.message.slice(m.index + m[0].length);
    return /[:\])]$/.test(before) && /^[.!?]?$/.test(after.trim());
}

/** Placeholder index count a getMessage() call must provide for this entry. */
export function expectedSubstitutions(entry: MessageEntry): number {
    let max = 0;
    for (const def of Object.values(entry.placeholders ?? {})) {
        const m = /^\$([1-9])$/.exec(def?.content ?? "");
        if (m) {
            max = Math.max(max, Number(m[1]));
        }
    }
    for (const m of entry.message.replace(/\$\$/g, "").matchAll(/\$([1-9])(?![A-Za-z0-9_]*\$)/g)) {
        max = Math.max(max, Number(m[1]));
    }
    return max;
}

/** Lint the raw text of the English messages.json. */
export function lintMessages(raw: string, file: string): { findings: Finding[]; messages: Messages } {
    const findings: Finding[] = [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        findings.push({
            rule: "json",
            severity: "error",
            message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
            file,
        });
        return { findings, messages: {} };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        findings.push({ rule: "json", severity: "error", message: "The file must contain a JSON object.", file });
        return { findings, messages: {} };
    }

    const locations = scanTopLevelKeys(raw);
    const lineOf = new Map<string, KeyLocation>();
    const seen = new Map<string, string>();
    for (const loc of locations) {
        const lower = loc.key.toLowerCase();
        if (seen.has(lower)) {
            findings.push({
                rule: "duplicate-key",
                severity: "error",
                message: `Duplicate key (keys are case-insensitive), first defined as "${seen.get(lower)}".`,
                file,
                line: loc.line,
                column: loc.column,
                key: loc.key,
            });
        } else {
            seen.set(lower, loc.key);
            lineOf.set(loc.key, loc);
        }
    }

    const messages = parsed as Messages;
    for (const [key, entry] of Object.entries(messages)) {
        const loc = lineOf.get(key);
        const push = (f: Omit<Finding, "file">) => findings.push({ ...f, file, line: loc?.line, column: loc?.column });

        if (!KEY_RE.test(key) || key.startsWith("@@")) {
            push({
                rule: "key-format",
                severity: "error",
                message: "Keys may only contain ASCII letters, digits and underscores.",
                key,
            });
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            push({ rule: "entry-shape", severity: "error", message: "Each entry must be an object.", key });
            continue;
        }
        for (const prop of Object.keys(entry)) {
            if (!ALLOWED_ENTRY_PROPS.has(prop)) {
                push({ rule: "entry-shape", severity: "error", message: `Unknown property "${prop}".`, key });
            }
        }
        if (typeof entry.message !== "string" || entry.message.trim() === "") {
            push({ rule: "entry-shape", severity: "error", message: '"message" must be a non-empty string.', key });
            continue;
        }
        if (typeof entry.description !== "string" || entry.description.trim() === "") {
            push({
                rule: "description",
                severity: "error",
                message: 'Add a "description". Transifex shows it to translators as context.',
                key,
            });
        }

        lintText(key, stripPlaceholders(entry.message), push);
        lintPlaceholders(key, entry, push);
    }

    return { findings, messages };
}

// --------------------------------------------------------------------------
// Source code scanning
// --------------------------------------------------------------------------

export interface SourceFile {
    path: string;
    content: string;
}

interface Call {
    start: number;
    end: number;
    args: string[];
}

/** Parse the arguments of a call whose "(" is at `open`. */
function parseCallArgs(src: string, open: number): { args: string[]; end: number } | null {
    const args: string[] = [];
    let depth = 0;
    let current = "";
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === "'" || ch === '"' || ch === "`") {
            const quoteStart = i;
            i++;
            while (i < src.length && src[i] !== ch) {
                if (src[i] === "\\") {
                    i++;
                } else if (ch === "`" && src[i] === "$" && src[i + 1] === "{") {
                    // Skip ${...} in template literals, tracking nested braces.
                    let braces = 0;
                    for (; i < src.length; i++) {
                        if (src[i] === "{") braces++;
                        else if (src[i] === "}" && --braces === 0) break;
                    }
                }
                i++;
            }
            current += src.slice(quoteStart, i + 1);
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{") {
            depth++;
            if (depth === 1) continue;
        } else if (ch === ")" || ch === "]" || ch === "}") {
            depth--;
            if (depth === 0) {
                if (current.trim() !== "") args.push(current.trim());
                return { args, end: i + 1 };
            }
        } else if (ch === "," && depth === 1) {
            args.push(current.trim());
            current = "";
            continue;
        }
        current += ch;
    }
    return null;
}

/** Split an array literal "[a, b]" into its top-level elements, or null if it is not one. */
function arrayLiteralElements(expr: string): string[] | null {
    if (!expr.startsWith("[") || !expr.endsWith("]")) {
        return null;
    }
    const parsed = parseCallArgs(expr, 0);
    if (!parsed || parsed.end !== expr.length) {
        return null;
    }
    return parsed.args.filter((a) => a !== "");
}

function findCalls(src: string): Call[] {
    const calls: Call[] = [];
    const re = /(?:\b(?:browser\.|chrome\.)?i18n\.)?\bgetMessage\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
        // Skip the definition of the wrapper in src/lib/i18n.ts: "getMessage = (".
        const parsed = parseCallArgs(src, m.index + m[0].length - 1);
        if (parsed) {
            calls.push({ start: m.index, end: parsed.end, args: parsed.args });
        }
    }
    return calls;
}

/** Blank out <script> and <style> blocks of a Svelte file, keeping offsets. */
function svelteMarkupOnly(src: string): string {
    return src.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, (block) => block.replace(/[^\n]/g, " "));
}

function lineCol(src: string, index: number): { line: number; column: number } {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < index; i++) {
        if (src[i] === "\n") {
            line++;
            lineStart = i + 1;
        }
    }
    return { line, column: index - lineStart + 1 };
}

const STRING_LITERAL_KEY_RE = /(['"`])([A-Za-z0-9_]+)\1/g;

/** Lint how the source files use the translation keys. */
export function lintSources(files: SourceFile[], messages: Messages, messagesFile: string): Finding[] {
    const findings: Finding[] = [];
    const referenced = new Set<string>();

    for (const file of files) {
        const src = file.content;
        for (const m of src.matchAll(STRING_LITERAL_KEY_RE)) referenced.add(m[2]);
        for (const m of src.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
            referenced.add(m[1]);
            if (!(m[1] in messages)) {
                findings.push({
                    rule: "unknown-key",
                    severity: "error",
                    message: `"${m[1]}" is not defined in ${messagesFile}.`,
                    file: file.path,
                    ...lineCol(src, m.index),
                    key: m[1],
                });
            }
        }

        const markup = file.path.endsWith(".svelte") ? svelteMarkupOnly(src) : null;

        for (const call of findCalls(src)) {
            const [keyArg, subsArg] = call.args;
            const literal = keyArg ? /^(['"`])([A-Za-z0-9_]+)\1$/.exec(keyArg) : null;
            if (!literal) {
                // Dynamic key. Check the keys of a ternary like `cond ? "a" : "b"` at least.
                for (const m of (keyArg ?? "").matchAll(STRING_LITERAL_KEY_RE)) {
                    if (!(m[2] in messages)) {
                        findings.push({
                            rule: "unknown-key",
                            severity: "error",
                            message: `"${m[2]}" is not defined in ${messagesFile}.`,
                            file: file.path,
                            ...lineCol(src, call.start),
                            key: m[2],
                        });
                    }
                }
                continue;
            }
            const key = literal[2];
            const pos = lineCol(src, call.start);
            const push = (rule: string, message: string) =>
                findings.push({ rule, severity: "error", message, file: file.path, ...pos, key });

            const entry = messages[key];
            if (!entry) {
                push("unknown-key", `"${key}" is not defined in ${messagesFile}.`);
                continue;
            }

            const elements = subsArg === undefined ? [] : (arrayLiteralElements(subsArg) ?? [subsArg]);

            elements.forEach((element, index) => {
                if (/\bgetMessage\s*\(/.test(element) && !isAppendedDetail(entry, index + 1)) {
                    push(
                        "nested-translation",
                        "A translation is inserted into the middle of another translation. Never concatenate translations, " +
                            "use one string for the whole sentence instead.",
                    );
                }
            });

            if (!elements.some((e) => e.startsWith("..."))) {
                const expected = expectedSubstitutions(entry);
                if (elements.length !== expected) {
                    push(
                        "substitution-count",
                        `"${key}" has ${expected} placeholder(s), but ${elements.length} substitution(s) are passed.`,
                    );
                }
            }

            const before = src.slice(0, call.start).replace(/\s+$/, "");
            const after = src.slice(call.end).replace(/^\s+/, "");
            const plusConcat =
                (before.endsWith("+") && !before.endsWith("++")) || (after.startsWith("+") && !after.startsWith("++"));
            // `${getMessage("a")} more text` inside a template literal (but not a bare `${getMessage("a")}`).
            const inTemplate = before.endsWith("${") && after.startsWith("}");
            const templateConcat = inTemplate && !(before.endsWith("`${") && after.startsWith("}`"));
            if (plusConcat || templateConcat) {
                push("concatenation", "Do not concatenate translations with other text. Use placeholders instead.");
            }

            if (markup && markup[call.start] !== " ") {
                const tail = /^\s*\}([ \t]*)([:;,.!?])/.exec(markup.slice(call.end));
                if (tail) {
                    push(
                        "punctuation-outside",
                        `"${tail[2]}" is added after the translation. Put it into the translated string, ` +
                            "some languages need a space or other changes before it.",
                    );
                }
            }
        }
    }

    for (const key of Object.keys(messages)) {
        if (!referenced.has(key)) {
            findings.push({
                rule: "unused-key",
                severity: "error",
                message: "The key is not used in the source code. Remove it, translators should not spend time on it.",
                file: messagesFile,
                key,
            });
        }
    }
    return findings;
}

// --------------------------------------------------------------------------
// Baseline
// --------------------------------------------------------------------------

export function baselineId(f: { rule: string; file: string; key?: string }): string {
    return `${f.rule}|${f.file}|${f.key ?? ""}`;
}

export function applyBaseline(
    findings: Finding[],
    baseline: BaselineEntry[],
    baselineFile: string,
): { remaining: Finding[]; suppressed: number } {
    const ids = new Set(baseline.map(baselineId));
    const matched = new Set<string>();
    const remaining: Finding[] = [];
    let suppressed = 0;
    for (const f of findings) {
        const id = baselineId(f);
        if (ids.has(id)) {
            matched.add(id);
            suppressed++;
        } else {
            remaining.push(f);
        }
    }
    for (const entry of baseline) {
        if (!matched.has(baselineId(entry))) {
            remaining.push({
                rule: "stale-baseline",
                severity: "error",
                message: `Baseline entry ${baselineId(entry)} no longer matches anything. Remove it from the baseline.`,
                file: baselineFile,
                key: entry.key,
            });
        }
    }
    return { remaining, suppressed };
}

// --------------------------------------------------------------------------
// CLI
// --------------------------------------------------------------------------

function escapeAnnotation(value: string): string {
    return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeAnnotationProperty(value: string): string {
    return escapeAnnotation(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function formatFinding(f: Finding, githubActions: boolean): string {
    const keyInfo = f.key ? ` [${f.key}]` : "";
    if (githubActions) {
        const props = [`file=${escapeAnnotationProperty(f.file)}`];
        if (f.line) props.push(`line=${f.line}`);
        if (f.column) props.push(`col=${f.column}`);
        props.push(`title=${escapeAnnotationProperty(`i18n/${f.rule}${keyInfo}`)}`);
        return `::${f.severity} ${props.join(",")}::${escapeAnnotation(f.message)}`;
    }
    const where = [f.file, f.line, f.column].filter((v) => v !== undefined).join(":");
    return `${where}  ${f.severity}  ${f.rule}${keyInfo}  ${f.message}`;
}

function main(argv: string[]): number {
    const root = resolve(import.meta.dir, "..", "..");
    const strict = argv.includes("--strict");
    const updateBaseline = argv.includes("--update-baseline");
    const messagesFile = "public/_locales/en/messages.json";
    const baselineFile = "scripts/i18n/lint-baseline.json";

    const { findings: messageFindings, messages } = lintMessages(readFileSync(join(root, messagesFile), "utf8"), messagesFile);

    const sources: SourceFile[] = [];
    for (const pattern of ["src/**/*.{ts,js,svelte}", "wxt.config.ts"]) {
        for (const path of new Bun.Glob(pattern).scanSync({ cwd: root })) {
            if (/\.test\.[tj]s$/.test(path)) continue;
            sources.push({ path: relative(root, join(root, path)), content: readFileSync(join(root, path), "utf8") });
        }
    }
    const findings = [...messageFindings, ...lintSources(sources, messages, messagesFile)];

    const baselinePath = join(root, baselineFile);
    const baselineData = JSON.parse(readFileSync(baselinePath, "utf8")) as { entries: BaselineEntry[] };

    if (updateBaseline) {
        const reasons = new Map(baselineData.entries.map((e) => [baselineId(e), e.reason]));
        const entries = [
            ...new Map(
                findings.map((f) => [baselineId(f), { rule: f.rule, file: f.file, key: f.key, reason: reasons.get(baselineId(f)) }]),
            ).values(),
        ].sort((a, b) => baselineId(a).localeCompare(baselineId(b)));
        writeFileSync(baselinePath, `${JSON.stringify({ ...baselineData, entries }, null, 4)}\n`);
        console.log(`Wrote ${entries.length} entries to ${baselineFile}.`);
        return 0;
    }

    const { remaining, suppressed } = applyBaseline(findings, baselineData.entries, baselineFile);
    const githubActions = process.env.GITHUB_ACTIONS === "true";
    remaining.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
    for (const f of remaining) {
        console.log(formatFinding(f, githubActions));
    }

    const errors = remaining.filter((f) => f.severity === "error").length;
    const warnings = remaining.length - errors;
    console.log(
        `\ni18n lint: ${Object.keys(messages).length} strings, ${sources.length} source files checked. ` +
            `${errors} error(s), ${warnings} warning(s), ${suppressed} known issue(s) in ${baselineFile}.`,
    );
    if (errors > 0 || (strict && warnings > 0)) {
        console.log(`See ${GUIDELINES_URL}`);
        return 1;
    }
    return 0;
}

if (import.meta.main) {
    process.exit(main(process.argv.slice(2)));
}
