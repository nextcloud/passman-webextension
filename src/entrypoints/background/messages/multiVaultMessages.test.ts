import { beforeEach, describe, expect, mock, test } from "bun:test";
import Credential from "@binsky/passman-client-ts/lib/Model/Credential";
import { PassmanServerConnection } from "@binsky/passman-client-ts/lib/Model/PassmanServerConnection";
import { PassmanCrypto } from "@binsky/passman-client-ts/lib/Service/PassmanCrypto";
import { moveCredentialDraft } from "~/lib/credentialDraft";
import { buildCredentialKey, type VaultRef } from "~/lib/credentialRef";
import type { DefaultVaultInfo } from "~/services/ExtensionSettingsService";
import type { GetCredentialsForVaultMessagingResponse } from "./getCredentialsForVault";
import type { GetCredentialsListMessagingResponse } from "./getPartiallyDecryptedFilteredCredentialsList";
import type { RepairVaultRecoveryResponse } from "./repairVaultRecovery";
import type { UpdateCredentialForDoorhangerMessagingResponse } from "./updateCredentialForDoorhanger";
import type { UpdateSyncedVaultsRequest, UpdateSyncedVaultsResponse } from "./updateSyncedVaults";

/**
 * Runs the real message handlers with real client-ts vaults, against a mocked passman server.
 * Both vaults use different passwords and contain a credential with the same guid (like a shared credential can have).
 */
const silentLogger = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {}, log: () => {} };
const secureData = new Map<string, unknown>();
const handlers = new Map<string, (message: { data: unknown; sender?: unknown }) => Promise<unknown>>();
const menuItems = new Map<string, string>();
const menuClickListeners: ((info: { menuItemId: string }, tab?: unknown) => Promise<void>)[] = [];
const sentToContentScript = mock(async (_name: string, _data: any, _tabId?: number) => {});
const setBadgeText = mock(async (_details: { text: string }) => {});
let client: any = null;
let openTabs: { id?: number; url: string; active?: boolean }[] = [];

mock.module("webextension-polyfill", () => {
    const action = { setBadgeText, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} };
    return {
        default: {
            action,
            browserAction: action,
            i18n: { getMessage: (key: string) => key },
            tabs: { get: async (id: number) => ({ id, active: true, url: "https://x.test/login" }), query: async ({ active }: { active?: boolean }) => openTabs.filter((tab) => !active || tab.active) },
            contextMenus: {
                create: ({ id, title }: { id: string; title: string }) => menuItems.set(id, title),
                remove: (id: string) => menuItems.delete(id),
                removeAll: () => menuItems.clear(),
                onClicked: { addListener: (listener: (typeof menuClickListeners)[number]) => menuClickListeners.push(listener) },
            },
        },
    };
});
mock.module("~/lib/i18n", () => ({ i18n: { getMessage: (key: string) => key } }));
mock.module("~/entrypoints/background/messaging", () => ({
    onMessage: (name: string, handler: (message: { data: unknown }) => Promise<unknown>) => handlers.set(name, handler),
    sendMessage: sentToContentScript,
}));
mock.module("~/entrypoints/content/remoteCallableFunctions", () => ({
    RemoteCallableFunctions: { remoteFunctionCallMessageName: "remoteFunctionCall" },
    RemoteCallableFunctionNames: { copyText: "copyText", enterLoginDetails: "enterLoginDetails", reloadPicker: "reloadPicker", reloadCredentials: "reloadCredentials" },
}));
mock.module("~/services/ConsoleLoggingService", () => ({ default: { refreshLogLevel: async () => {} }, logger: silentLogger }));
mock.module("~/services/ExtensionAutoUnlockService", () => ({ default: { disable: async () => {} } }));
mock.module("~/lib/secure-storage", () => ({ SecureStorage: { exportStorageKeyBase64: async () => "key" } }));
mock.module("~/services/PassmanClientService", () => ({
    default: {
        getBackendPassmanClient: async () => client,
        getPopupPassmanClient: async () => client,
        invalidatePassmanClients: () => {},
    },
}));
mock.module("~/services/PageRulesService", () => ({
    default: { getCombinedSettingsResponse: async () => ({ mergedPageRules: {} }) },
}));
mock.module("~/services/CustomStorageService", () => ({
    default: {
        getSecureStorage: async () => ({
            get: async (key: string) => structuredClone(secureData.get(key)),
            set: async (key: string, value: unknown) => void secureData.set(key, structuredClone(value)),
        }),
        getSessionStorage: () => ({ get: async () => "unlocked", set: async () => {} }),
        clearSessionStorage: async () => {},
        closeSecureStorage: () => {},
    },
}));

const { default: InMemoryModelStore } = await import("~/services/InMemoryModelStore");
const { default: ExtensionSettingsService, ExtensionSettingsOptions } = await import("~/services/ExtensionSettingsService");
const { default: ServerConnectionDirectoryService } = await import("~/services/ServerConnectionDirectoryService");
const { default: SyncedVaultService } = await import("~/services/SyncedVaultService");
const { default: ExtensionUnlockService } = await import("~/services/ExtensionUnlockService");
const { ExtensionBadgeService } = await import("~/services/backend/ExtensionBadgeService");
const { default: ContextMenuService } = await import("~/services/backend/ContextMenuService");
const { GetCredentialsListMessagingFilterType } = await import("./getPartiallyDecryptedFilteredCredentialsList");
await import("./getCredentialsForVault");
await import("./updateCredentialForDoorhanger");
await import("./repairVaultRecovery");
await import("./updateSyncedVaults");
await import("./setDefaultVault");
await import("./getSyncedVaults");

const serverInfo: any = { baseUrl: "https://nc.test", user: "u", token: "t", persistence: "", backendAppId: "passman" };
const connectionId = PassmanServerConnection.buildConnectionId(serverInfo);
const refA: VaultRef = { connectionId, vaultGuid: "vault-a" };
const refB: VaultRef = { connectionId, vaultGuid: "vault-b" };
const infoA: DefaultVaultInfo = { guid: "vault-a", name: "Main", password: "password-a" };
const infoB: DefaultVaultInfo = { guid: "vault-b", name: "Work", password: "password-b" };

const encryptedCredential = (id: number, vaultId: number, guid: string, password: string, label: string, hidden = 0) => {
    const encrypt = (value: unknown) => PassmanCrypto.encryptString(JSON.stringify(value), password);
    return {
        credential_id: id, guid, vault_id: vaultId, user_id: "u", label, hidden, delete_time: 0, shared_key: null,
        description: encrypt(""), username: encrypt(`${label}-user`), password: encrypt(`${label}-password`), email: encrypt(""),
        files: encrypt([]), custom_fields: encrypt([]), otp: encrypt({}), tags: encrypt([]), compromised: encrypt(false),
        url: encrypt("https://x.test"),
    };
};
const encryptedVault = (id: number, guid: string, name: string, password: string) => ({
    vault_id: id, guid, name,
    credentials: [
        encryptedCredential(id * 10, id, `test-${guid}`, password, `test-${name}`, 1),
        encryptedCredential(id * 10 + 1, id, "same-guid", password, name),
    ],
});
const vaultFixtures: Record<string, any> = {
    "vault-a": encryptedVault(1, "vault-a", "Main", "password-a"),
    "vault-b": encryptedVault(2, "vault-b", "Work", "password-b"),
};
let serverVaults: Record<string, any> = {};
let patchedCredentials: any[] = [];

const call = <T>(name: string, data: unknown) =>
    handlers.get(name)!({ data, sender: { tab: { id: 1 } } }) as Promise<T>;
const list = (overrides: Record<string, unknown> = {}) =>
    call<GetCredentialsListMessagingResponse>("getPartiallyDecryptedFilteredCredentialsList", {
        filterText: "",
        filterType: GetCredentialsListMessagingFilterType.DEFAULT_SEARCH_FULL_TEXT_LABEL,
        getCachedIfPossible: true,
        ...overrides,
    });
const tabsCalledWith = (method: string) =>
    sentToContentScript.mock.calls.filter(([, data]) => data.method === method).map(([, , tabId]) => tabId);
const labels = (response: GetCredentialsListMessagingResponse) =>
    response.decryptedPartialCredentialData.map((item) => `${item.vaultName}: ${item.username}`);

beforeEach(async () => {
    secureData.clear();
    menuItems.clear();
    openTabs = [];
    sentToContentScript.mockClear();
    setBadgeText.mockClear();
    patchedCredentials = [];
    serverVaults = structuredClone(vaultFixtures);

    const store = new InMemoryModelStore();
    const server: any = {
        persistence: {
            getModelStore: () => store,
            getRequestCacheHandler: () => undefined,
            getDecryptedDataCacheHandler: () => undefined,
            autoRestoreOnReconstruction: () => true,
        },
        logger: new Proxy({}, { get: () => () => {} }),
        getConnectionId: () => connectionId,
        getJson: async (path: string) => {
            if (path === "/vaults") {
                return Object.values(serverVaults).map(({ vault_id, guid, name }) => ({ vault_id, guid, name }));
            }
            if (path.startsWith("/sharing")) {
                return [];
            }
            return structuredClone(serverVaults[path.split("/").pop()!]);
        },
        patchJson: async (_path: string, data: any) => {
            patchedCredentials.push(data);
            return data;
        },
    };
    server.postJson = server.patchJson;
    const connection = new PassmanServerConnection(serverInfo, server, server.logger, server.persistence);
    client = {
        server,
        activeConnection: connection,
        getFullVaultByGuid: (guid: string, cached: boolean) => connection.getFullVaultByGuid(guid, cached),
        preloadVaults: () => connection.preloadVaults(),
    };

    await ServerConnectionDirectoryService.upsertServerConnection(serverInfo, true);
    await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection(infoA);
    await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(infoB);
});

describe("credential list", () => {
    test("joins all vaults, keeping credentials with the same guid apart", async () => {
        const response = await list();
        expect(response.status).toBe(true);
        expect(labels(response)).toEqual(["Main: Main-user", "Work: Work-user"]);
        expect(response.decryptedPartialCredentialData.map((item) => item.key)).toEqual([
            buildCredentialKey({ ...refA, guid: "same-guid" }),
            buildCredentialKey({ ...refB, guid: "same-guid" }),
        ]);
    });

    test("follows the vault scope setting, unless vaults are requested explicitly", async () => {
        await ExtensionSettingsService.updatePartialExtensionSettings(ExtensionSettingsOptions.vaultScope, "default");
        expect(labels(await list())).toEqual(["Main: Main-user"]);
        expect(labels(await list({ vaults: "all" }))).toEqual(["Main: Main-user", "Work: Work-user"]);
        expect(labels(await list({ vaults: refB }))).toEqual(["Work: Work-user"]);
    });

    test("filters by url and text across the vaults", async () => {
        const filterType = GetCredentialsListMessagingFilterType.SEARCH_BY_URL;
        expect(labels(await list({ filterType, filterText: "https://x.test/login" }))).toHaveLength(2);
        expect(labels(await list({ filterType, filterText: "https://other.test" }))).toEqual([]);
        expect((await list({ filterType, filterText: "not a url" })).invalidUrlProvided).toBe(true);
        expect(labels(await list({ filterText: "work" }))).toEqual(["Work: Work-user"]);
    });

    test("a vault with a wrong password is reported and does not hide the others", async () => {
        await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection({ ...infoB, password: "wrong" });
        const response = await list();
        expect(response.status).toBe(true);
        expect(response.errorMessage).toBeNull();
        expect(labels(response)).toEqual(["Main: Main-user"]);
        expect(response.failedVaults).toEqual([{ ...refB, vaultName: "Work", reason: "wrong_password" }]);

        const onlyBroken = await list({ vaults: refB });
        expect(onlyBroken.status).toBe(false);
        expect(onlyBroken.errorMessage).toBe("could_not_decrypt_vault");
    });

    test("an empty additional vault does not delay the list while the server is unreachable", async () => {
        serverVaults["vault-b"].credentials.pop();
        await SyncedVaultService.loadVaults(client, await SyncedVaultService.getVaultInfos("all"), { cached: false });

        const requestedPaths: string[] = [];
        client.server.getJson = (path: string) => {
            requestedPaths.push(path);
            return new Promise(() => {});
        };
        expect(labels(await list())).toEqual(["Main: Main-user"]);
        expect(labels(await list({ filterText: "main" }))).toEqual(["Main: Main-user"]);
        expect(requestedPaths).toEqual(["/vaults/vault-b"]);
    });

    test("rejects vaults that are not configured", async () => {
        const response = await list({ vaults: { connectionId, vaultGuid: "vault-c" } });
        expect(response.status).toBe(false);
        expect(response.errorMessage).toBe("could_not_get_selected_vault_by_guid");
    });

    test("a full refresh picks up server changes of every vault", async () => {
        await list();
        for (const [guid, label] of [["vault-a", "New main"], ["vault-b", "New work"]]) {
            const password = guid === "vault-a" ? "password-a" : "password-b";
            serverVaults[guid].credentials.push(encryptedCredential(99, serverVaults[guid].vault_id, `new-${guid}`, password, label));
        }
        expect(labels(await list())).toHaveLength(2);
        expect(labels(await list({ getCachedIfPossible: false }))).toHaveLength(4);
    });
});

describe("single credential messages", () => {
    test("reads the credential from the referenced vault, or from the default vault", async () => {
        const vaultIdOf = async (vaultRef?: VaultRef) => {
            const response = await call<GetCredentialsForVaultMessagingResponse>("getCredentialsForVault", {
                getCachedIfPossible: true, guid: "same-guid", vaultRef,
            });
            return JSON.stringify(response.serializedCredentials).includes('"label":"Work"') ? "Work" : "Main";
        };
        expect(await vaultIdOf()).toBe("Main");
        expect(await vaultIdOf(refA)).toBe("Main");
        expect(await vaultIdOf(refB)).toBe("Work");
    });

    test("the doorhanger updates the credential of the referenced vault only, with the key of that vault", async () => {
        const response = await call<UpdateCredentialForDoorhangerMessagingResponse>("updateCredentialForDoorhanger", {
            guid: "same-guid", vaultRef: refB, password: "changed",
        });
        expect(response.status).toBe(true);
        expect(response.decryptedPartialCredentialData?.vaultGuid).toBe("vault-b");

        const patched = patchedCredentials.find((credential) => credential.guid === "same-guid");
        expect(patched.vault_id).toBe(2);
        expect(PassmanCrypto.decryptString(patched.password, "password-b")).toContain("changed");

        const passwords = (await list()).decryptedPartialCredentialData.map((item) => item.password);
        expect(passwords).toEqual(["Main-password", "changed"]);
    });
});

describe("badge and context menu", () => {
    const tab: any = { id: 1, active: true, url: "https://x.test/login" };

    test("count and list the credentials of all vaults in scope", async () => {
        await ExtensionBadgeService.createIconForTab(tab);
        expect(setBadgeText.mock.calls.at(-1)?.[0].text).toBe("2");
        const keyB = buildCredentialKey({ ...refB, guid: "same-guid" });
        expect(menuItems.get(`COPY_USERNAME:${keyB}`)).toBe("Work (Work)");

        await ExtensionSettingsService.updatePartialExtensionSettings(ExtensionSettingsOptions.vaultScope, "default");
        await ExtensionBadgeService.createIconForTab(tab);
        expect(setBadgeText.mock.calls.at(-1)?.[0].text).toBe("1");
        const keyA = buildCredentialKey({ ...refA, guid: "same-guid" });
        expect(menuItems.get(`COPY_USERNAME:${keyA}`)).toBe("Main");
        expect(menuItems.has(`COPY_USERNAME:${keyB}`)).toBe(false);
    });

    test("a menu click uses the credential of its own vault", async () => {
        ContextMenuService.reInit();
        const click = menuClickListeners.at(-1)!;
        await click({ menuItemId: `COPY_PASSWORD:${buildCredentialKey({ ...refB, guid: "same-guid" })}` }, tab);
        expect(sentToContentScript.mock.calls.at(-1)?.[1]).toEqual({ method: "copyText", args: "Work-password" });

        sentToContentScript.mockClear();
        await click({ menuItemId: "COPY_PASSWORD" }, tab);
        expect(sentToContentScript).not.toHaveBeenCalled();
    });
});

describe("vault recovery", () => {
    test("repairing an additional vault updates its own stored password and leaves the default vault alone", async () => {
        // the vault got a new password, but one credential is still encrypted with the old one
        serverVaults["vault-b"].credentials = [
            encryptedCredential(20, 2, "test-vault-b", "new-password-b", "test", 1),
            encryptedCredential(21, 2, "old", "password-b", "Old"),
        ];
        const response = await call<RepairVaultRecoveryResponse>("repairVaultRecovery", {
            vaultRef: refB,
            preferredKeyId: "new",
            candidates: [
                { id: "new", password: "new-password-b", preferred: true },
                { id: "old", password: "password-b" },
            ],
            dryRun: false,
            destination: "in_place",
        });
        expect(response.status).toBe(true);
        expect(response.result?.succeeded).toBe(1);
        expect(response.vaultPasswordUpdated).toBe(true);
        expect((await SyncedVaultService.getVaultInfos("all")).map(({ guid, password }) => [guid, password])).toEqual([
            ["vault-a", "password-a"],
            ["vault-b", "new-password-b"],
        ]);
    });
});

describe("synced vault settings", () => {
    const update = (request: UpdateSyncedVaultsRequest) => call<UpdateSyncedVaultsResponse>("updateSyncedVaults", request);
    const stored = async () => (await SyncedVaultService.getVaultInfos("all")).map(({ guid, name, password }) => ({ guid, name, password }));

    test("adds a vault only with the correct password, and takes the name from the server", async () => {
        expect(await update({ action: "remove", guid: "vault-b" })).toEqual({ status: true, errorMessage: null });
        expect(await stored()).toEqual([infoA]);

        expect((await update({ action: "upsert", guid: "vault-b", password: "wrong" })).errorMessage).toBe("vault_decrypt_failed_with_password");
        expect((await update({ action: "upsert", guid: "unknown", password: "x" })).errorMessage).toBe("could_not_get_selected_vault_by_guid");
        expect((await update({ action: "upsert", guid: "vault-a", password: "password-a" })).status).toBe(false);
        expect(await stored()).toEqual([infoA]);

        expect((await update({ action: "upsert", guid: "vault-b", password: "password-b" })).status).toBe(true);
        expect(await stored()).toEqual([infoA, infoB]);
    });

    test("changes the default vault and the scope", async () => {
        expect((await update({ action: "promote", guid: "vault-b" })).status).toBe(true);
        expect(await stored()).toEqual([infoB, infoA]);

        expect((await update({ action: "setScope", scope: "default" })).status).toBe(true);
        expect(labels(await list())).toEqual(["Work: Work-user"]);
    });

    test("a successful change reloads the credentials in all tabs, even if some of them have no content script", async () => {
        openTabs = [{ id: 1, url: "chrome://extensions" }, { url: "about:blank" }, { id: 2, url: "https://x.test/login" }];
        sentToContentScript.mockImplementationOnce(async () => { throw new Error("no receiver"); });

        await update({ action: "upsert", guid: "vault-b", password: "wrong" });
        await Bun.sleep(5);
        expect(tabsCalledWith("reloadCredentials")).toEqual([]);

        await update({ action: "remove", guid: "vault-b" });
        await Bun.sleep(5);
        expect(tabsCalledWith("reloadCredentials")).toEqual([1, 2]);
    });

    test("selecting an additional vault in the default vault form keeps the previous default vault synced", async () => {
        const response = await call<{ status: boolean }>("setDefaultVault", { guid: "vault-b", password: "password-b" });
        expect(response.status).toBe(true);
        expect(await stored()).toEqual([infoB, infoA]);
    });

    test("changing the default vault updates the badge and the credentials in all tabs, but only if it succeeds", async () => {
        await update({ action: "setScope", scope: "default" });
        await update({ action: "remove", guid: "vault-b" });
        await Bun.sleep(5);
        openTabs = [{ id: 1, url: "https://x.test/login", active: true }, { id: 2, url: "https://x.test/other" }];
        setBadgeText.mockClear();

        await call("setDefaultVault", { guid: "vault-b", password: "wrong" });
        await Bun.sleep(20);
        expect(tabsCalledWith("reloadCredentials")).toEqual([]);
        expect(setBadgeText).not.toHaveBeenCalled();

        await call("setDefaultVault", { guid: "vault-b", password: "password-b" });
        await Bun.sleep(20);
        expect(tabsCalledWith("reloadCredentials")).toEqual([1, 2]);
        expect(setBadgeText).toHaveBeenCalledTimes(2);
    });
});

describe("lock state", () => {
    beforeEach(() => {
        openTabs = [
            { id: 1, url: "https://x.test/login", active: true },
            { id: 2, url: "https://x.test/other" },
            { id: 3, url: "https://x.test/other-window", active: true },
        ];
    });

    test("locking reloads the picker in all tabs, so that none keeps decrypted credentials", async () => {
        await ExtensionUnlockService.lock();
        await Bun.sleep(5);
        expect(tabsCalledWith("reloadPicker")).toEqual([1, 2, 3]);
    });

    test("unlocking reloads the picker in the active tab of every window", async () => {
        await ExtensionUnlockService.applyUnlockedStorageKey({} as CryptoKey);
        await Bun.sleep(5);
        expect(tabsCalledWith("reloadPicker")).toEqual([1, 3]);
    });
});

test("the vault list for content scripts ignores the scope and never contains passwords", async () => {
    await ExtensionSettingsService.updatePartialExtensionSettings(ExtensionSettingsOptions.vaultScope, "default");
    expect(await call<unknown>("getSyncedVaults", undefined)).toEqual({
        vaults: [
            { connectionId, guid: "vault-a", name: "Main" },
            { connectionId, guid: "vault-b", name: "Work" },
        ],
    });
});

describe("credential draft", () => {
    test("moved to another vault, it is saved with the vault id and the key of that vault", async () => {
        const [vaultA, vaultB] = await SyncedVaultService.loadVaults(client, await SyncedVaultService.getVaultInfos("all"), { cached: true });
        if (vaultA.status !== "unlocked" || vaultB.status !== "unlocked") {
            throw new Error("vaults not unlocked");
        }
        const draft = { ...new Credential(vaultA.vault, client.server).exportData(), label: "Draft", password: "typed" };
        const credential = new Credential(vaultB.vault, client.server);
        credential.updateData(moveCredentialDraft(draft, credential));

        expect(credential.getEncrypted().vault_id).toBe(2);
        expect(credential.label).toBe("Draft");
        expect(PassmanCrypto.decryptString(credential.getEncrypted().password as string, "password-b")).toContain("typed");
    });
});
