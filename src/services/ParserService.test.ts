import { describe, expect, test } from "bun:test";
import { ParserService } from "./ParserService";

// argument order: inputUrl, ignoreProtocol, ignoreSubdomain, ignorePath, ignorePort
const process = (inputUrl: unknown, { ignoreProtocol = false, ignoreSubdomain = false, ignorePath = false, ignorePort = false } = {}) =>
    ParserService.processURL(inputUrl, ignoreProtocol, ignoreSubdomain, ignorePath, ignorePort);

describe("ParserService.processURL", () => {
    describe("non-string and empty inputs", () => {
        // malformed decrypted credential data (#378), e.g. boolean false instead of a url string
        test.each([
            ["false", false],
            ["true", true],
            ["null", null],
            ["undefined", undefined],
            ["a number", 123],
            ["an object", { url: "https://example.com" }],
            ["an array", ["https://example.com"]],
        ])("returns an empty string for %s", (_name, input) => {
            expect(process(input)).toBe("");
        });

        test("returns an empty string for an empty string", () => {
            expect(process("")).toBe("");
        });
    });

    describe("invalid url strings", () => {
        test.each([
            ["not a url"],
            ["example.com"],
            ["https://exa mple.com"],
        ])("throws a TypeError for %p", (input) => {
            expect(() => process(input)).toThrow(TypeError);
        });

        test("returns a parseable url without hostname unchanged", () => {
            expect(process("about:debugging", { ignorePath: true })).toBe("about:debugging");
        });
    });

    describe("normalization options", () => {
        const url = "https://login.example.com:8443/path/to/page/";

        test("keeps every part, except a trailing slash", () => {
            expect(process(url)).toBe("https://login.example.com:8443/path/to/page");
            expect(process("https://example.com/")).toBe("https://example.com");
        });

        test("ignoreProtocol drops the protocol", () => {
            expect(process(url, { ignoreProtocol: true })).toBe("login.example.com:8443/path/to/page");
        });

        test("ignorePath drops the path", () => {
            expect(process(url, { ignorePath: true })).toBe("https://login.example.com:8443");
        });

        test("ignorePort drops the port", () => {
            expect(process(url, { ignorePort: true })).toBe("https://login.example.com/path/to/page");
        });

        test("ignoreSubdomain reduces the hostname to its registrable domain", () => {
            expect(process(url, { ignoreSubdomain: true, ignorePath: true })).toBe("https://example.com:8443");
        });

        // not done by processURL itself: the URL parser already normalizes the default port of the scheme to "no port"
        test("treats the explicit default port of the scheme like no port, even without ignorePort", () => {
            expect(process("https://example.com:443/")).toBe("https://example.com");
            expect(process("http://example.com:80/")).toBe("http://example.com");
        });

        test("keeps a port that is not the default port of the scheme", () => {
            expect(process("https://example.com:80/")).toBe("https://example.com:80");
            expect(process("http://example.com:443/")).toBe("http://example.com:443");
        });

        test("keeps an IPv4 address as host", () => {
            expect(process("http://192.168.1.10:8080/admin", { ignoreSubdomain: true, ignorePath: true })).toBe("http://192.168.1.10:8080");
        });

        test("lowercases the hostname", () => {
            expect(process("https://Login.Example.COM/", { ignorePath: true })).toBe("https://login.example.com");
        });
    });
});
