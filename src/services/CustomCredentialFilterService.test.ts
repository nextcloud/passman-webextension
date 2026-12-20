import { beforeEach, describe, expect, mock, test } from "bun:test";
import type Credential from "@binsky/passman-client-ts/lib/Model/Credential";

let mergedPageRules: Record<string, boolean | undefined> = {};
const debugLog = mock((..._args: unknown[]) => {});

mock.module("~/services/ConsoleLoggingService", () => ({
    logger: { debug: debugLog, log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
mock.module("~/services/ExtensionSettingsService", () => ({ default: {}, ExtensionSettingsOptions: {} }));
mock.module("~/services/PageRulesService", () => ({
    default: {
        getCombinedSettingsResponse: async () => ({ mergedPageRules }),
    },
}));

const { CustomCredentialFilterService } = await import("./CustomCredentialFilterService");

/** Minimal stand-in for the fields CredentialFilterService and the url filter callback read. */
const credential = (guid: string, url: unknown, overrides: Record<string, unknown> = {}) => ({
    guid,
    label: guid,
    description: null,
    url,
    hidden: false,
    delete_time: 0,
    hasUnspecifiedEncryptionError: () => false,
    ...overrides,
}) as unknown as Credential;

const guidsOf = (credentials: Credential[] | null) => credentials?.map((item) => item.guid) ?? null;

describe("CustomCredentialFilterService", () => {
    beforeEach(() => {
        mergedPageRules = {};
        debugLog.mockClear();
    });

    describe("getCredentialsByUrlFilterCallback", () => {
        const tabUrl = "https://example.com/login";

        test("matches credential urls with and without protocol, ignoring the path by default", async () => {
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback(tabUrl);

            expect(filter(credential("full", "https://example.com/account"))).toBe(true);
            expect(filter(credential("no-protocol", "example.com"))).toBe(true);
            expect(filter(credential("other-host", "https://example.org"))).toBe(false);
            expect(filter(credential("other-subdomain", "https://login.example.com"))).toBe(false);
        });

        test.each([
            ["null", null],
            ["undefined", undefined],
            ["an empty string", ""],
        ])("does not match a credential without url (%s) and does not log it", async (_name, url) => {
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback(tabUrl);

            expect(filter(credential("no-url", url))).toBe(false);
            expect(debugLog).not.toHaveBeenCalled();
        });

        // malformed decrypted credential data (#378) must never abort the url matching
        test.each([
            ["false", false],
            ["true", true],
            ["a number", 123],
            ["an object", { url: "https://example.com" }],
            ["an array", ["https://example.com"]],
        ])("skips a credential with a non-string url (%s) without throwing", async (_name, url) => {
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback(tabUrl);

            expect(() => filter(credential("malformed", url))).not.toThrow();
            expect(filter(credential("malformed", url))).toBe(false);
            expect(debugLog).toHaveBeenCalled();
        });

        test("skips a credential with an unparseable url string without throwing", async () => {
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback(tabUrl);

            expect(filter(credential("unparseable", "https://exa mple.com"))).toBe(false);
            expect(debugLog).toHaveBeenCalled();
        });

        test("applies the merged page rules", async () => {
            mergedPageRules = { ignoreSubdomain: true, ignoreProtocol: true };
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback("https://login.example.com/");

            expect(filter(credential("other-subdomain", "http://www.example.com"))).toBe(true);
            expect(filter(credential("other-host", "https://example.org"))).toBe(false);
        });

        test("does not match unrelated sites below the same multi-label public suffix with ignoreSubdomain", async () => {
            mergedPageRules = { ignoreSubdomain: true };
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback("https://evil.co.uk/login");

            expect(filter(credential("same-site", "https://evil.co.uk"))).toBe(true);
            expect(filter(credential("other-site", "https://amazon.co.uk"))).toBe(false);
            expect(filter(credential("other-pages-site", "https://alice.github.io"))).toBe(false);
        });

        test.each([
            ["an empty tab url", ""],
            ["an unparseable tab url", "not a url"],
        ])("returns a filter that never matches for %s", async (_name, url) => {
            const filter = await CustomCredentialFilterService.getCredentialsByUrlFilterCallback(url);

            expect(filter(credential("any", "https://example.com"))).toBe(false);
        });

        test("re-throws for an unparseable tab url, if requested", async () => {
            await expect(CustomCredentialFilterService.getCredentialsByUrlFilterCallback("not a url", false)).rejects.toThrow(TypeError);
        });
    });

    describe("getCredentialsByUrl", () => {
        test("returns the matching credentials and skips malformed ones instead of failing the whole vault", async () => {
            const credentials = [
                credential("match-1", "https://example.com"),
                credential("malformed-false", false),
                credential("unparseable", "https://exa mple.com"),
                credential("no-url", null),
                credential("other-host", "https://example.org"),
                credential("match-2", "example.com/login"),
            ];

            const result = await CustomCredentialFilterService.getCredentialsByUrl("https://example.com/", credentials);

            expect(guidsOf(result)).toEqual(["match-1", "match-2"]);
        });

        test("leaves out hidden, deleted and broken credentials and reports the broken ones", async () => {
            const skipped: string[] = [];
            const credentials = [
                credential("match", "https://example.com"),
                credential("hidden", "https://example.com", { hidden: true }),
                credential("deleted", "https://example.com", { delete_time: 1700000000 }),
                credential("broken", "https://example.com", { hasUnspecifiedEncryptionError: () => true }),
            ];

            const result = await CustomCredentialFilterService.getCredentialsByUrl(
                "https://example.com/",
                credentials,
                (item) => skipped.push(item.guid)
            );

            expect(guidsOf(result)).toEqual(["match"]);
            expect(skipped).toContain("broken");
        });

        test("returns null for an unparseable tab url", async () => {
            const result = await CustomCredentialFilterService.getCredentialsByUrl("not a url", [credential("any", "https://example.com")]);

            expect(result).toBeNull();
        });
    });
});
