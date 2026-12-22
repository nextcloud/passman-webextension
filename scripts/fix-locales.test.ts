import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";

const require = createRequire(import.meta.url);
const { dropEntriesWithUndefinedPlaceholders, patchPublicLocaleAssets } = require("./fix-locales.cjs");

type Entry = { message: string; description?: string; placeholders?: Record<string, { content: string }> };
type Messages = Record<string, Entry>;
type PublicFile = { relativeDest: string; contents: string };

function localeFile(locale: string, messages: Messages): PublicFile {
    return { relativeDest: `_locales/${locale}/messages.json`, contents: JSON.stringify(messages) };
}

describe("dropEntriesWithUndefinedPlaceholders", () => {
    test("drops only entries with undefined placeholders", () => {
        const messages: Messages = {
            vault: { message: "Passman meldet dich als $USERNAME$ an" },
            text: { message: "Text" },
        };

        expect(dropEntriesWithUndefinedPlaceholders(messages)).toEqual(["vault"]);
        expect(messages).toEqual({ text: { message: "Text" } });
    });

    test("drops an entry if only some of its placeholders are defined", () => {
        const messages: Messages = {
            upload: { message: "$START$Upload$END$", placeholders: { start: { content: "$1" } } },
        };

        expect(dropEntriesWithUndefinedPlaceholders(messages)).toEqual(["upload"]);
    });

    test("matches placeholder names case-insensitively", () => {
        const messages: Messages = {
            copy: { message: "Copy $FieldName$", placeholders: { FIELDNAME: { content: "$1" } } },
        };

        expect(dropEntriesWithUndefinedPlaceholders(messages)).toEqual([]);
        expect(messages).toHaveProperty("copy");
    });

    test.each(["Costs 5$", "$1 of $2", "$ not a token $", "$$"])("keeps %p, which has no placeholder token", (message) => {
        expect(dropEntriesWithUndefinedPlaceholders({ key: { message } })).toEqual([]);
    });
});

describe("patchPublicLocaleAssets", () => {
    const en: Messages = {
        vault: { message: "Vault" },
        copy: { message: "Copy $FIELDNAME$", placeholders: { fieldname: { content: "$1" } } },
    };
    let warn: Mock<typeof console.warn>;
    let log: Mock<typeof console.log>;

    beforeEach(() => {
        warn = spyOn(console, "warn").mockImplementation(() => {});
        log = spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        warn.mockRestore();
        log.mockRestore();
    });

    test("restores English placeholders before dropping broken entries", () => {
        const files = [
            localeFile("en", en),
            localeFile("de", { vault: { message: "Hallo $USERNAME$" }, copy: { message: "$FIELDNAME$ kopieren" } }),
        ];

        expect(patchPublicLocaleAssets(files, { quiet: true })).toEqual({ filesFixed: 1, keysFixed: 1, keysDropped: 1 });
        expect(JSON.parse(files[1].contents)).toEqual({
            copy: { message: "$FIELDNAME$ kopieren", placeholders: en.copy.placeholders },
        });
    });

    test("writes and reports a locale that only has dropped entries", () => {
        const files = [localeFile("en", en), localeFile("de", { vault: { message: "Hallo $USERNAME$" } })];

        patchPublicLocaleAssets(files, { quiet: true });

        expect(JSON.parse(files[1].contents)).toEqual({});
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('"de"');
        expect(warn.mock.calls[0][0]).toContain("vault");
    });

    test("leaves valid locales untouched", () => {
        const files = [localeFile("en", en), localeFile("de", { vault: { message: "Tresor" } })];
        const original = files[1];

        patchPublicLocaleAssets(files, { quiet: true });

        expect(files[1]).toBe(original);
        expect(warn).not.toHaveBeenCalled();
    });
});
