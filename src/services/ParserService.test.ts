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

        // previously cut down to the bare public suffix ("https://co.uk", "https://github.io"),
        // so all sites below it matched each other's credentials
        test("ignoreSubdomain strips the subdomain, but not the site's own label below a multi-label public suffix", () => {
            const options = { ignoreSubdomain: true, ignorePath: true };

            expect(process("https://shop.www.amazon.co.uk/x", options)).toBe("https://amazon.co.uk");
            expect(process("https://login.www.evil.co.uk/x", options)).toBe("https://evil.co.uk");
            expect(process("https://docs.www.alice.github.io/x", options)).toBe("https://alice.github.io");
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

        test("keeps an IPv4 address in another notation as normalized host", () => {
            expect(process("http://0x7f.1/", { ignoreSubdomain: true, ignorePath: true })).toBe("http://127.0.0.1");
        });

        test("keeps an IPv6 address as host", () => {
            expect(process("http://[2001:db8::1]:8080/admin", { ignoreSubdomain: true, ignorePath: true })).toBe("http://[2001:db8::1]:8080");
        });

        // previously every hostname with 4 labels was taken for an IPv4 address, so its subdomain was never ignored
        test.each([
            ["https://www.amazon.co.uk/x", "https://amazon.co.uk"],
            ["https://www.alice.github.io/x", "https://alice.github.io"],
            ["https://www.shop.example.com/x", "https://example.com"],
            ["https://1.2.example.com/x", "https://example.com"],
        ])("ignoreSubdomain strips the subdomain of a hostname with 4 labels (%p)", (input, expected) => {
            expect(process(input, { ignoreSubdomain: true, ignorePath: true })).toBe(expected);
        });

        // the URL parser converts internationalized hostnames to punycode, previously no IDN rule matched them,
        // so the IDN public suffix was taken as the registrable domain ("https://xn--lesund-hua.no")
        test("ignoreSubdomain strips the subdomain of an internationalized hostname below an IDN public suffix", () => {
            const options = { ignoreSubdomain: true, ignorePath: true };

            expect(process("https://www.example.ålesund.no/x", options)).toBe("https://example.xn--lesund-hua.no");
            expect(process("https://www.beispiel.公司.cn/x", options)).toBe("https://beispiel.xn--55qx5d.cn");
        });

        test("lowercases the hostname", () => {
            expect(process("https://Login.Example.COM/", { ignorePath: true })).toBe("https://login.example.com");
        });
    });
});

describe("ParserService.parseHost", () => {
    test.each([
        // hostname, public suffix (tld), registrable domain, subdomain
        ["www.example.com", "com", "example.com", "www"],
        ["shop.www.example.co.uk", "co.uk", "example.co.uk", "shop.www"],
        ["amazon.co.uk", "co.uk", "amazon.co.uk", ""],
        // private rule
        ["alice.github.io", "github.io", "alice.github.io", ""],
        ["www.alice.github.io", "github.io", "alice.github.io", "www"],
        // wildcard rule *.kawasaki.jp: every label below kawasaki.jp is a public suffix as well
        ["www.shop.foo.kawasaki.jp", "foo.kawasaki.jp", "shop.foo.kawasaki.jp", "www"],
        // exception rule !city.kawasaki.jp overrides the wildcard
        ["www.city.kawasaki.jp", "kawasaki.jp", "city.kawasaki.jp", "www"],
        // unknown tld: implicit 1st level public suffix
        ["www.example.unknowntld", "unknowntld", "example.unknowntld", "www"],
    ])("splits %p by the public suffix list", (hostname, tld, domain, sub) => {
        expect(ParserService.parseHost(hostname)).toEqual({ tld, domain, sub });
    });

    test.each([
        ["co.uk"],
        ["github.io"],
        ["foo.kawasaki.jp"],
        ["localhost"],
    ])("returns a hostname that is a public suffix itself as domain, without tld (%p)", (hostname) => {
        expect(ParserService.parseHost(hostname)).toEqual({ tld: null, domain: hostname });
    });
});

describe("ParserService.nameIsInTlds", () => {
    test("distinguishes icann and private rules", () => {
        expect(ParserService.nameIsInTlds("co.uk")).toBe(true);
        expect(ParserService.nameIsInTlds("co.uk", false)).toBe(true);
        expect(ParserService.nameIsInTlds("github.io")).toBe(true);
        expect(ParserService.nameIsInTlds("github.io", false)).toBe(false);
        expect(ParserService.nameIsInTlds("example.com")).toBe(false);
    });

    test("knows internationalized rules in their punycode form, like the URL parser reports hostnames", () => {
        expect(ParserService.nameIsInTlds("xn--lesund-hua.no")).toBe(true);
        expect(ParserService.nameIsInTlds("xn--55qx5d.cn", false)).toBe(true);
    });
});
