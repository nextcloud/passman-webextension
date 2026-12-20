import { describe, expect, test } from "bun:test";

import {
    applyBaseline,
    expectedSubstitutions,
    formatFinding,
    lintMessages,
    lintSources,
    scanTopLevelKeys,
    type Finding,
    type MessageEntry,
    type Messages,
} from "./lint-source-strings";

const FILE = "public/_locales/en/messages.json";

function lintEntries(entries: Record<string, unknown>): Finding[] {
    return lintMessages(JSON.stringify(entries, null, 2), FILE).findings;
}

function lintOne(message: string, extra: Partial<MessageEntry> = {}): Finding[] {
    return lintEntries({ some_key: { message, description: "Context for translators", ...extra } });
}

function rules(findings: Finding[]): string[] {
    return findings.map((f) => f.rule);
}

describe("text rules", () => {
    const cases: [rule: string, bad: string, good: string][] = [
        ["ellipsis", "Loading...", "Loading…"],
        ["ellipsis-space", "Loading page …", "Loading page …"],
        ["ascii-quotes", "Firefox with “Never remember history”", 'Firefox with "Never remember history"'],
        ["ascii-quotes", "The vault’s name", "The vault's name"],
        ["contraction", "Passwords don't match", "Passwords do not match"],
        ["contraction", "Let's begin", "Get started"],
        ["contraction", "We've found it", "Found it"],
        ["cannot", "Can not connect", "Cannot connect"],
        ["id-uppercase", "Connection id", "Connection ID"],
        ["plural-hack", "Imported 2 connection(s)", "Imported connections"],
        ["plural-hack", "Delete item/s", "Delete items"],
        ["whitespace", " Leading space", "No leading space"],
        ["whitespace", "Trailing space ", "No trailing space"],
        ["whitespace", "Double  space", "Single space"],
        ["space-before-punctuation", "Are you sure ?", "Are you sure?"],
        ["space-before-punctuation", "Server :", "Server:"],
        ["repeated-punctuation", "Really?!", "Really?"],
        ["repeated-punctuation", "Done..", "Done."],
        ["html", "Click <b>here</b>", "Click here"],
        ["product-name", "Could not get passman client", "Could not get Passman client"],
        ["product-name", "Your NextCloud server", "Your Nextcloud server"],
        ["acronym-case", "Invalid url", "Invalid URL"],
        ["acronym-case", "Export as json", "Export as JSON"],
        ["terminology", "Shared with other users", "Shared with other people"],
        ["terminology", "Ask your administrator", "Ask your administration"],
    ];

    for (const [rule, bad, good] of cases) {
        test(`${rule}: flags ${JSON.stringify(bad)}`, () => {
            expect(rules(lintOne(bad))).toContain(rule);
        });
        test(`${rule}: accepts ${JSON.stringify(good)}`, () => {
            expect(rules(lintOne(good))).not.toContain(rule);
        });
    }

    test("does not treat a URL scheme as an acronym", () => {
        expect(rules(lintOne("Open https://example.com"))).not.toContain("acronym-case");
    });

    test("does not apply rules to placeholder names", () => {
        const findings = lintOne("No connection with ID $CONNECTION_ID$", {
            placeholders: { connection_id: { content: "$1", example: "abc-123" } },
        });
        expect(findings).toEqual([]);
    });

    test("terminology is a warning, the others are errors", () => {
        expect(lintOne("Other users")[0].severity).toBe("warning");
        expect(lintOne("Loading...")[0].severity).toBe("error");
    });
});

describe("entry shape", () => {
    test("requires a description", () => {
        expect(rules(lintEntries({ a: { message: "Save" } }))).toEqual(["description"]);
        expect(rules(lintEntries({ a: { message: "Save", description: " " } }))).toEqual(["description"]);
    });

    test("requires a non-empty message", () => {
        expect(rules(lintEntries({ a: { message: "", description: "x" } }))).toEqual(["entry-shape"]);
    });

    test("rejects unknown properties and bad keys", () => {
        expect(rules(lintEntries({ a: { message: "Save", description: "x", hint: "y" } }))).toEqual(["entry-shape"]);
        expect(rules(lintEntries({ "a-b": { message: "Save", description: "x" } }))).toEqual(["key-format"]);
    });

    test("reports invalid JSON", () => {
        expect(rules(lintMessages("{", FILE).findings)).toEqual(["json"]);
    });

    test("reports duplicate keys, case-insensitive, with line numbers", () => {
        const raw = '{\n  "save": { "message": "Save", "description": "x" },\n  "Save": { "message": "Save", "description": "x" }\n}\n';
        const findings = lintMessages(raw, FILE).findings;
        expect(rules(findings)).toEqual(["duplicate-key"]);
        expect(findings[0].line).toBe(3);
    });
});

describe("placeholders", () => {
    test("accepts well-formed placeholders", () => {
        expect(
            lintOne("Save to $VAULT_NAME$", { placeholders: { vault_name: { content: "$1", example: "Main vault" } } }),
        ).toEqual([]);
    });

    test("flags undefined and unused placeholders", () => {
        expect(rules(lintOne("Save to $VAULT$"))).toEqual(["placeholder-undefined"]);
        expect(rules(lintOne("Save", { placeholders: { vault: { content: "$1", example: "Main" } } }))).toEqual([
            "placeholder-unused",
        ]);
    });

    test("flags positional substitutions and stray dollar signs", () => {
        expect(rules(lintOne("Size: $1"))).toEqual(["placeholder-positional"]);
        expect(rules(lintOne("Costs 5 $"))).toEqual(["placeholder-syntax"]);
        expect(rules(lintOne("Costs 5 $$"))).toEqual([]);
    });

    test("requires content $1..$9 without gaps and an example", () => {
        expect(rules(lintOne("A: $A$", { placeholders: { a: { content: "$2", example: "x" } } }))).toEqual([
            "placeholder-definition",
        ]);
        expect(rules(lintOne("A: $A$", { placeholders: { a: { content: "x", example: "x" } } }))).toContain(
            "placeholder-definition",
        );
        expect(rules(lintOne("A: $A$", { placeholders: { a: { content: "$1" } } }))).toEqual(["placeholder-definition"]);
    });
});

describe("plural-count", () => {
    const count = { content: "$1", example: "3" };

    test("flags a number that is part of the sentence", () => {
        expect(rules(lintOne("$COUNT$ credentials in the database", { placeholders: { count } }))).toEqual([
            "plural-count",
        ]);
        expect(rules(lintOne("Imported $COUNT$ connections", { placeholders: { count } }))).toEqual(["plural-count"]);
    });

    test("accepts the label form", () => {
        expect(lintOne("Credentials in the database: $COUNT$", { placeholders: { count } })).toEqual([]);
        expect(
            lintOne("Selected: $SELECTED$/$TOTAL$", {
                placeholders: { selected: count, total: { content: "$2", example: "5" } },
            }),
        ).toEqual([]);
    });

    test("ignores identifiers and non-numeric examples", () => {
        expect(
            lintOne("Invalid response from server [$STATUS_CODE$]", {
                placeholders: { status_code: { content: "$1", example: "404" } },
            }),
        ).toEqual([]);
        expect(lintOne("Save to $VAULT$", { placeholders: { vault: { content: "$1", example: "Main" } } })).toEqual([]);
    });
});

describe("expectedSubstitutions", () => {
    test("counts placeholder indexes and positional substitutions", () => {
        expect(expectedSubstitutions({ message: "Save" })).toBe(0);
        expect(
            expectedSubstitutions({
                message: "$A$ $B$",
                placeholders: { a: { content: "$1" }, b: { content: "$2" } },
            }),
        ).toBe(2);
        expect(expectedSubstitutions({ message: "Size: $1 ($2)" })).toBe(2);
    });
});

describe("scanTopLevelKeys", () => {
    test("returns top-level keys with lines, ignoring nested keys and string contents", () => {
        const raw = '{\n  "a": {\n    "message": "x, \\"y\\": {z}",\n    "placeholders": { "p": {} }\n  },\n  "b": {}\n}';
        expect(scanTopLevelKeys(raw).map((k) => [k.key, k.line])).toEqual([
            ["a", 2],
            ["b", 6],
        ]);
    });
});

describe("lintSources", () => {
    const messages: Messages = {
        save: { message: "Save", description: "x" },
        save_to: { message: "Save to $VAULT$", description: "x", placeholders: { vault: { content: "$1", example: "Main" } } },
        copy_field: {
            message: "Copy $FIELD$ to clipboard",
            description: "x",
            placeholders: { field: { content: "$1", example: "Password" } },
        },
        error_detail: {
            message: "Request failed: $ERROR$",
            description: "x",
            placeholders: { error: { content: "$1", example: "Timeout" } },
        },
        pair: {
            message: "$A$ and $B$",
            description: "x",
            placeholders: { a: { content: "$1", example: "x" }, b: { content: "$2", example: "y" } },
        },
        password: { message: "Password", description: "x" },
        server: { message: "Server", description: "x" },
        extName: { message: "Passman", description: "x" },
    };
    const allUsed = `__MSG_extName__ 'save' 'save_to' 'copy_field' 'error_detail' 'pair' 'password' 'server'`;

    function lint(path: string, content: string): Finding[] {
        return lintSources(
            [
                { path, content },
                { path: "src/all.ts", content: allUsed },
            ],
            messages,
            FILE,
        );
    }

    test("accepts correct usage", () => {
        const src = `
            i18n.getMessage('save');
            getMessage("save_to", [vault.name]);
            browser.i18n.getMessage('save_to', vaultName);
            i18n.getMessage('pair', [
                a,
                fn(b, c),
            ]);
            i18n.getMessage('error_detail', [e.message ?? i18n.getMessage('save')]);
            const msg = \`\${i18n.getMessage('save')}\`;
        `;
        expect(lint("src/a.ts", src)).toEqual([]);
    });

    test("flags unknown keys, also in __MSG_ and ternaries", () => {
        const src = `getMessage('nope'); "__MSG_gone__"; getMessage(ok ? 'save' : 'missing');`;
        expect(lint("src/a.ts", src).map((f) => [f.rule, f.key])).toEqual([
            ["unknown-key", "gone"],
            ["unknown-key", "nope"],
            ["unknown-key", "missing"],
        ]);
    });

    test("flags unused keys", () => {
        const findings = lintSources([{ path: "src/a.ts", content: "getMessage('save')" }], messages, FILE);
        expect(findings.filter((f) => f.rule === "unused-key").map((f) => f.key)).toContain("server");
        expect(findings.filter((f) => f.rule === "unused-key").map((f) => f.key)).not.toContain("save");
    });

    test("flags a wrong number of substitutions", () => {
        expect(rules(lint("src/a.ts", "getMessage('save_to')"))).toEqual(["substitution-count"]);
        expect(rules(lint("src/a.ts", "getMessage('save', [x])"))).toEqual(["substitution-count"]);
        expect(rules(lint("src/a.ts", "getMessage('pair', [x])"))).toEqual(["substitution-count"]);
        expect(rules(lint("src/a.ts", "getMessage('pair', [...xs])"))).toEqual([]);
    });

    test("flags a translation inserted into the middle of another one", () => {
        expect(rules(lint("src/a.ts", "getMessage('copy_field', getMessage('password'))"))).toEqual([
            "nested-translation",
        ]);
        expect(rules(lint("src/a.ts", "getMessage('error_detail', [getMessage('password')])"))).toEqual([]);
    });

    test("flags concatenation with + and in template literals", () => {
        expect(rules(lint("src/a.ts", "getMessage('save') + ': ' + x"))).toEqual(["concatenation"]);
        expect(rules(lint("src/a.ts", "'Hello ' + i18n.getMessage('save')"))).toEqual(["concatenation"]);
        expect(rules(lint("src/a.ts", "`${i18n.getMessage('save')} (401)`"))).toEqual(["concatenation"]);
    });

    test("flags punctuation added after a translation in Svelte markup only", () => {
        const svelte = `<script>
    const label = { a: getMessage('server')}, b = 1;
</script>
<span>{i18n.getMessage('server')}:</span>
<span title={i18n.getMessage('password')}>{i18n.getMessage('save')}</span>`;
        const findings = lint("src/A.svelte", svelte);
        expect(findings.map((f) => [f.rule, f.key, f.line])).toEqual([["punctuation-outside", "server", 4]]);
    });
});

describe("applyBaseline", () => {
    const finding: Finding = { rule: "unused-key", severity: "error", message: "m", file: FILE, key: "old" };

    test("suppresses matching findings and reports stale entries", () => {
        const { remaining, suppressed } = applyBaseline(
            [finding, { ...finding, key: "new" }],
            [
                { rule: "unused-key", file: FILE, key: "old" },
                { rule: "unused-key", file: FILE, key: "fixed" },
            ],
            "baseline.json",
        );
        expect(suppressed).toBe(1);
        expect(remaining.map((f) => [f.rule, f.key])).toEqual([
            ["unused-key", "new"],
            ["stale-baseline", "fixed"],
        ]);
    });
});

describe("formatFinding", () => {
    const finding: Finding = {
        rule: "ellipsis",
        severity: "error",
        message: "Use 100% \"…\"\nnow",
        file: FILE,
        line: 3,
        column: 5,
        key: "a",
    };

    test("plain text output", () => {
        expect(formatFinding(finding, false)).toBe(`${FILE}:3:5  error  ellipsis [a]  Use 100% "…"\nnow`);
    });

    test("GitHub Actions annotation with escaping", () => {
        expect(formatFinding(finding, true)).toBe(
            `::error file=${FILE},line=3,col=5,title=i18n/ellipsis [a]::Use 100%25 "…"%0Anow`,
        );
    });
});
