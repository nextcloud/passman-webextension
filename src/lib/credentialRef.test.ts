import { describe, expect, test } from "bun:test";
import { buildCredentialKey, parseCredentialKey } from "./credentialRef";

const ref = { connectionId: "https://cloud.example.com|alice|passman", vaultGuid: "vault-a", guid: "cred-1" };

describe("credentialRef", () => {
    test("round-trips a reference", () => {
        expect(parseCredentialKey(buildCredentialKey(ref))).toEqual(ref);
    });

    test("round-trips a connection id containing the separator (IPv6 host)", () => {
        const ipv6Ref = { ...ref, connectionId: "http://[::1]:8080|alice|passman" };
        expect(parseCredentialKey(buildCredentialKey(ipv6Ref))).toEqual(ipv6Ref);
    });

    test("distinguishes the same credential guid in different vaults", () => {
        expect(buildCredentialKey(ref)).not.toBe(buildCredentialKey({ ...ref, vaultGuid: "vault-b" }));
    });

    test("rejects incomplete keys", () => {
        for (const key of ["", "cred-1", "vault-a::cred-1", "connection::::cred-1", "connection::vault-a::"]) {
            expect(parseCredentialKey(key)).toBeNull();
        }
    });
});
