import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import type { NextcloudServerInfoInterface } from "@binsky/passman-client-ts/lib/Interfaces/NextcloudServer/NextcloudServerInfoInterface";
import { PassmanServerConnection } from "@binsky/passman-client-ts/lib/Model/PassmanServerConnection";
import type { PassmanClient } from "@binsky/passman-client-ts/lib/PassmanClient";
import type { DefaultVaultInfo } from "./ExtensionSettingsService";

const secureData = new Map<string, unknown>();

mock.module("~/services/CustomStorageService", () => ({
    default: {
        getSecureStorage: async () => ({
            async get<T>(key: string): Promise<T | undefined> {
                // the real storage serializes, so never hand out shared references
                return structuredClone(secureData.get(key)) as T | undefined;
            },
            async set(key: string, value: unknown): Promise<void> {
                secureData.set(key, structuredClone(value));
            },
        }),
        closeSecureStorage: () => {},
    },
}));

mock.module("~/services/ConsoleLoggingService", () => ({
    logger: {
        warn: () => {},
        info: () => {},
        error: () => {},
        debug: () => {},
        log: () => {},
    },
}));

const { default: ExtensionSettingsService, ExtensionSettingsOptions } = await import("./ExtensionSettingsService");
const { default: ServerConnectionDirectoryService } = await import("./ServerConnectionDirectoryService");
const { default: SyncedVaultService } = await import("./SyncedVaultService");

const server = (host: string) => ({
    baseUrl: `https://${host}`,
    user: "alice",
    token: "token",
    backendAppId: "passman",
}) as unknown as NextcloudServerInfoInterface;
const serverA = server("a.example.com");
const serverB = server("b.example.com");
const idA = PassmanServerConnection.buildConnectionId(serverA);
const idB = PassmanServerConnection.buildConnectionId(serverB);

const vaultInfo = (guid: string, password = `${guid}-password`): DefaultVaultInfo => ({ guid, name: guid, password });
const syncedVaultInfo = (guid: string, password?: string) => ({ ...vaultInfo(guid, password), connectionId: idA });
const guids = (infos: DefaultVaultInfo[]) => infos.map((info) => info.guid);

beforeEach(async () => {
    secureData.clear();
    await ServerConnectionDirectoryService.upsertServerConnection(serverA, true);
    await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection(vaultInfo("main"));
});

describe("additional vault settings", () => {
    test("defaults to all vaults, which is only the default vault without additional ones", async () => {
        expect(await ExtensionSettingsService.getPartialExtensionSettings(ExtensionSettingsOptions.vaultScope, true)).toBe("all");
        expect(guids(await SyncedVaultService.getVaultInfos("all"))).toEqual(["main"]);
    });

    test("adds, updates and removes additional vaults, default vault first", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("family"));
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work", "changed"));

        const all = await SyncedVaultService.getVaultInfos("all");
        expect(guids(all)).toEqual(["main", "work", "family"]);
        expect(all[1].password).toBe("changed");
        expect(guids(await SyncedVaultService.getVaultInfos("default"))).toEqual(["main"]);

        await ServerConnectionDirectoryService.removeAdditionalVaultForActiveConnection("work");
        expect(guids(await SyncedVaultService.getVaultInfos("all"))).toEqual(["main", "family"]);
    });

    test("refuses the default vault as additional vault", async () => {
        expect(ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("main"))).rejects.toThrow();
    });

    test("promoting swaps the default vault and keeps both synced", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        await ServerConnectionDirectoryService.promoteAdditionalVaultForActiveConnection("work");

        expect(await SyncedVaultService.getDefaultVaultInfo()).toEqual(syncedVaultInfo("work"));
        expect(await SyncedVaultService.getVaultInfos("all")).toEqual([syncedVaultInfo("work"), syncedVaultInfo("main")]);

        // the per-connection entry has to match the mirror, otherwise switching servers would revert it
        await ServerConnectionDirectoryService.syncActiveConnectionMirrors(idA);
        expect((await SyncedVaultService.getDefaultVaultInfo())?.guid).toBe("work");

        expect(ServerConnectionDirectoryService.promoteAdditionalVaultForActiveConnection("unknown")).rejects.toThrow();
    });

    test("setting an additional vault as default does not leave it in both places", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection(vaultInfo("work"));
        expect(guids(await SyncedVaultService.getVaultInfos("all"))).toEqual(["work"]);

        const settings = await ExtensionSettingsService.getExtensionSettings();
        expect(settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]).toEqual({});
    });

    test("keeps the vaults of different connections separate and drops them with the connection", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        await ServerConnectionDirectoryService.upsertServerConnection(serverB, true);
        await ServerConnectionDirectoryService.syncActiveConnectionMirrors(idB);
        expect(await SyncedVaultService.getVaultInfos("all")).toEqual([]);

        await ServerConnectionDirectoryService.syncActiveConnectionMirrors(idA);
        expect(guids(await SyncedVaultService.getVaultInfos("all"))).toEqual(["main", "work"]);

        await ServerConnectionDirectoryService.removeServerConnection(idA);
        const settings = await ExtensionSettingsService.getExtensionSettings();
        expect(settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]).toEqual({});
    });

    test("moves additional vaults when the connection id changes", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        await ServerConnectionDirectoryService.upsertServerConnection(serverB, true, idA);
        const settings = await ExtensionSettingsService.getExtensionSettings();
        expect(settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]).toEqual({ [idB]: [vaultInfo("work")] });
        expect(guids(await SyncedVaultService.getVaultInfos("all"))).toEqual(["main", "work"]);
    });

    test("resolves references to configured vaults of the active connection only", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        expect(await SyncedVaultService.getVaultInfoByRef({ connectionId: idA, vaultGuid: "work" })).toEqual(syncedVaultInfo("work"));
        expect(await SyncedVaultService.getVaultInfoByRef({ connectionId: idA, vaultGuid: "main" })).toEqual(syncedVaultInfo("main"));
        expect(await SyncedVaultService.getVaultInfoByRef({ connectionId: idA, vaultGuid: "unknown" })).toBeNull();
        expect(await SyncedVaultService.getVaultInfoByRef({ connectionId: idB, vaultGuid: "work" })).toBeNull();
    });

    test("resolves a selection, using the vault scope setting by default", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));
        expect(guids(await SyncedVaultService.resolveVaultInfos())).toEqual(["main", "work"]);

        await ExtensionSettingsService.updatePartialExtensionSettings(ExtensionSettingsOptions.vaultScope, "default");
        expect(guids(await SyncedVaultService.resolveVaultInfos())).toEqual(["main"]);
        expect(guids(await SyncedVaultService.resolveVaultInfos("all"))).toEqual(["main", "work"]);
        expect(guids(await SyncedVaultService.resolveVaultInfos({ connectionId: idA, vaultGuid: "work" }))).toEqual(["work"]);
        expect(await SyncedVaultService.resolveVaultInfos({ connectionId: idA, vaultGuid: "unknown" })).toEqual([]);
    });

    test("ignores the empty default vault entry of a legacy migration", async () => {
        await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection({ guid: "", name: "", password: "" });
        expect(await SyncedVaultService.getDefaultVaultInfo()).toBeNull();
    });

    test("updates the stored password of exactly the given vault", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo("work"));

        expect(await ServerConnectionDirectoryService.updateConfiguredVault(idA, vaultInfo("work", "new-work"))).toBe(true);
        expect(await SyncedVaultService.getVaultInfos("all")).toEqual([syncedVaultInfo("main"), syncedVaultInfo("work", "new-work")]);

        expect(await ServerConnectionDirectoryService.updateConfiguredVault(idA, vaultInfo("main", "new-main"))).toBe(true);
        expect(await SyncedVaultService.getVaultInfos("all")).toEqual([syncedVaultInfo("main", "new-main"), syncedVaultInfo("work", "new-work")]);

        expect(await ServerConnectionDirectoryService.updateConfiguredVault(idA, vaultInfo("unknown"))).toBe(false);
    });

    test("updates a vault of a connection that is no longer active without touching the active one", async () => {
        await ServerConnectionDirectoryService.upsertServerConnection(serverB, true);
        await ServerConnectionDirectoryService.syncActiveConnectionMirrors(idB);
        await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection(vaultInfo("other"));

        expect(await ServerConnectionDirectoryService.updateConfiguredVault(idA, vaultInfo("main", "new-main"))).toBe(true);
        expect((await SyncedVaultService.getDefaultVaultInfo())?.guid).toBe("other");
        await ServerConnectionDirectoryService.syncActiveConnectionMirrors(idA);
        expect(await SyncedVaultService.getDefaultVaultInfo()).toEqual(syncedVaultInfo("main", "new-main"));
    });
});

describe("loading vaults", () => {
    const fakeVault = (password: string, credentialCount = 2) => ({
        vaultKey: undefined as string | undefined,
        credentials: Array.from({ length: credentialCount }),
        testVaultKey: (key: string) => key === password,
        refresh: mock(async (_cached?: boolean) => {}),
    });
    const fakeClient = (getFullVaultByGuid: (guid: string, cached: boolean) => Promise<unknown>) => {
        const get = mock(getFullVaultByGuid);
        return {
            client: { activeConnection: { getFullVaultByGuid: get } } as unknown as PassmanClient,
            get,
        };
    };

    test("unlocks with the stored password", async () => {
        const vault = fakeVault("main-password");
        const { client, get } = fakeClient(async () => vault);
        const result = await SyncedVaultService.loadVault(client, syncedVaultInfo("main"), { cached: false });
        expect(result.status).toBe("unlocked");
        expect(vault.vaultKey).toBe("main-password");
        expect(vault.refresh).not.toHaveBeenCalled();
        expect(get).toHaveBeenCalledWith("main", false);
    });

    test("reports each vault on its own, in the requested order", async () => {
        const locked = fakeVault("other-password");
        const { client } = fakeClient(async (guid) => {
            switch (guid) {
                case "good":
                    return fakeVault("good-password");
                case "locked":
                    return locked;
                case "broken":
                    throw new Error("offline");
            }
        });
        const results = await SyncedVaultService.loadVaults(
            client,
            ["broken", "locked", "missing", "good"].map((guid) => syncedVaultInfo(guid)),
            { cached: true },
        );
        expect(results.map((result) => result.status)).toEqual(["failed", "wrong_password", "not_found", "unlocked"]);
        expect(locked.vaultKey).toBeUndefined();
    });

    test("refreshes only empty vaults, with the requested cache mode", async () => {
        const empty = fakeVault("main-password", 1);
        const filled = fakeVault("main-password", 2);
        await SyncedVaultService.loadVault(fakeClient(async () => empty).client, syncedVaultInfo("main"), { cached: true, refreshIfEmpty: "cached" });
        await SyncedVaultService.loadVault(fakeClient(async () => empty).client, syncedVaultInfo("main"), { cached: true, refreshIfEmpty: "network" });
        await SyncedVaultService.loadVault(fakeClient(async () => filled).client, syncedVaultInfo("main"), { cached: true, refreshIfEmpty: "network" });
        expect(empty.refresh.mock.calls).toEqual([[true], [false]]);
        expect(filled.refresh).not.toHaveBeenCalled();
    });

    describe("if the stored password does not unlock the cached vault", () => {
        const outdated = () => fakeVault("old-password");
        const load = (client: PassmanClient, refetchIfLocked?: boolean) =>
            SyncedVaultService.loadVault(client, syncedVaultInfo("main", "new-password"), { cached: true, refetchIfLocked });

        test("fetches it from the server only on request", async () => {
            const current = fakeVault("new-password");
            const { client, get } = fakeClient(async (_guid, cached) => (cached ? outdated() : current));
            expect((await load(client)).status).toBe("wrong_password");
            expect(get).toHaveBeenCalledTimes(1);

            const result = await load(client, true);
            expect(result).toMatchObject({ status: "unlocked", vault: current });
            expect(current.vaultKey).toBe("new-password");
        });

        test("does not fetch it if the cached vault can be unlocked", async () => {
            const { client, get } = fakeClient(async () => fakeVault("new-password"));
            expect((await load(client, true)).status).toBe("unlocked");
            expect(get.mock.calls).toEqual([["main", true]]);
        });

        test("still reports a wrong password if the server does not help", async () => {
            const wrong = fakeClient(async () => outdated());
            expect((await load(wrong.client, true)).status).toBe("wrong_password");
            expect(wrong.get).toHaveBeenCalledTimes(2);

            const offline = fakeClient(async (_guid, cached) => (cached ? outdated() : undefined));
            expect((await load(offline.client, true)).status).toBe("wrong_password");
        });

        describe("with multiple loads", () => {
            /** Like the real connection, a fetched vault replaces the cached one. */
            const connectionTo = (serverPassword: string) => {
                const state = { serverPassword, online: true, requests: 0 };
                let cachedVault = outdated();
                const { client } = fakeClient(async (_guid, cached) => {
                    if (cached) {
                        return cachedVault;
                    }
                    state.requests++;
                    await Bun.sleep(1);
                    return state.online ? (cachedVault = fakeVault(state.serverPassword)) : undefined;
                });
                const loadWith = async (password: string) =>
                    (await SyncedVaultService.loadVault(client, syncedVaultInfo("main", password), { cached: true, refetchIfLocked: true })).status;
                return { state, loadWith };
            };

            afterEach(() => {
                setSystemTime();
            });

            test("fetches the vault only once, no matter if they are parallel or not", async () => {
                const { state, loadWith } = connectionTo("new-password");
                const parallel = await Promise.all(Array.from({ length: 10 }, () => loadWith("new-password")));
                expect(new Set(parallel)).toEqual(new Set(["unlocked"]));
                expect(await loadWith("new-password")).toBe("unlocked");
                expect(state.requests).toBe(1);
            });

            test("does not repeat an unsuccessful fetch until the interval is over", async () => {
                const start = Date.now();
                setSystemTime(start);
                const { state, loadWith } = connectionTo("other-password");
                for (let i = 0; i < 10; i++) {
                    expect(await loadWith("wrong-password")).toBe("wrong_password");
                }
                expect(state.requests).toBe(1);

                state.serverPassword = "wrong-password";
                setSystemTime(start + 61_000);
                expect(await loadWith("wrong-password")).toBe("unlocked");
                expect(state.requests).toBe(2);
            });

            test("checks a changed password immediately", async () => {
                const { state, loadWith } = connectionTo("other-password");
                expect(await loadWith("wrong-password")).toBe("wrong_password");
                state.serverPassword = "new-password";
                expect(await loadWith("new-password")).toBe("unlocked");
                expect(state.requests).toBe(2);
            });

            test("retries immediately if the server did not return a vault", async () => {
                const { state, loadWith } = connectionTo("new-password");
                state.online = false;
                expect(await loadWith("new-password")).toBe("wrong_password");
                state.online = true;
                expect(await loadWith("new-password")).toBe("unlocked");
                expect(state.requests).toBe(2);
            });
        });
    });

    test("does not refresh a vault that has just been fetched from the server", async () => {
        const empty = fakeVault("main-password", 1);
        await SyncedVaultService.loadVault(fakeClient(async () => empty).client, syncedVaultInfo("main"), { cached: false, refreshIfEmpty: "network" });
        expect(empty.refresh).not.toHaveBeenCalled();
    });

    describe("with an empty vault next to others", () => {
        const options = { cached: true, refreshIfEmpty: "network" } as const;
        const load = (vaults: Record<string, unknown>) =>
            SyncedVaultService.loadVaults(
                fakeClient(async (guid) => vaults[guid]).client,
                Object.keys(vaults).map((guid) => syncedVaultInfo(guid, "pw")),
                options,
            );
        /** Vault whose refresh only finishes when "finish" is called, like with an unreachable server. */
        const hangingVault = () => {
            let finish = () => {};
            const vault = fakeVault("pw", 1);
            vault.refresh.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
            return { vault, finish: () => finish() };
        };

        afterEach(() => {
            setSystemTime();
        });

        test("does not hold back the vaults that have credentials", async () => {
            const { vault } = hangingVault();
            const results = await load({ main: fakeVault("pw"), work: vault });
            expect(results.map((result) => result.status)).toEqual(["unlocked", "unlocked"]);
            expect(vault.refresh).toHaveBeenCalledTimes(1);
        });

        test("refreshes it in the background once per interval, but never twice in parallel", async () => {
            const { vault, finish } = hangingVault();
            const vaults = { main: fakeVault("pw"), work: vault };
            const start = Date.now();
            setSystemTime(start);
            await load(vaults);
            setSystemTime(start + 61_000);
            await load(vaults);
            expect(vault.refresh).toHaveBeenCalledTimes(1);

            finish();
            await Bun.sleep(1);
            setSystemTime(start + 30_000);
            await load(vaults);
            expect(vault.refresh).toHaveBeenCalledTimes(1);
            setSystemTime(start + 61_000);
            await load(vaults);
            expect(vault.refresh).toHaveBeenCalledTimes(2);
        });

        test("waits for the refresh if no vault has credentials, and shares it between parallel loads", async () => {
            const { vault, finish } = hangingVault();
            let finished = 0;
            const loads = [load({ work: vault }), load({ work: vault })].map((promise) => promise.then(() => finished++));
            await Bun.sleep(5);
            expect(finished).toBe(0);
            expect(vault.refresh).toHaveBeenCalledTimes(1);

            finish();
            await Promise.all(loads);
            expect(finished).toBe(2);
        });

        test("stays usable if the refresh fails", async () => {
            const vault = fakeVault("pw", 1);
            vault.refresh.mockImplementation(async () => { throw new Error("offline"); });
            expect((await load({ work: vault }))[0].status).toBe("unlocked");
        });
    });

    test("shares parallel cached loads, but never an explicit refresh or a finished load", async () => {
        const { client, get } = fakeClient(async () => fakeVault("main-password"));
        const load = (cached: boolean) => SyncedVaultService.loadVault(client, syncedVaultInfo("main"), { cached });

        await Promise.all([load(true), load(true)]);
        expect(get).toHaveBeenCalledTimes(1);
        await load(true);
        expect(get).toHaveBeenCalledTimes(2);
        await Promise.all([load(false), load(false)]);
        expect(get).toHaveBeenCalledTimes(4);
    });

    test("a failed shared load can be retried", async () => {
        let attempts = 0;
        const { client } = fakeClient(async () => {
            if (++attempts === 1) {
                throw new Error("offline");
            }
            return fakeVault("main-password");
        });
        const load = () => SyncedVaultService.loadVault(client, syncedVaultInfo("main"), { cached: true });
        expect((await load()).status).toBe("failed");
        expect((await load()).status).toBe("unlocked");
    });
});
