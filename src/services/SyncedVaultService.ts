import type { PassmanServerConnection } from "@binsky/passman-client-ts/lib/Model/PassmanServerConnection";
import type Vault from "@binsky/passman-client-ts/lib/Model/Vault";
import type { PassmanClient } from "@binsky/passman-client-ts/lib/PassmanClient";
import type { VaultRef } from "~/lib/credentialRef";
import { logger } from "~/services/ConsoleLoggingService";
import ExtensionSettingsService, {
    type DefaultVaultInfo,
    ExtensionSettingsOptions,
    type VaultScope,
} from "~/services/ExtensionSettingsService";
import ServerConnectionDirectoryService from "~/services/ServerConnectionDirectoryService";

export type LoadVaultOptions = {
    /** Prefer the in-memory vault or the model store. False always fetches from the server. */
    cached: boolean;
    /**
     * Refresh an unlocked vault without custom credentials (it may only contain the internal test credential).
     * "cached" allows cached responses for that refresh, "network" does not. Omit to skip it.
     */
    refreshIfEmpty?: "cached" | "network";
};

export type LoadVaultResult =
    | { status: "unlocked"; vaultInfo: DefaultVaultInfo; vault: Vault }
    | { status: "wrong_password" | "not_found" | "failed"; vaultInfo: DefaultVaultInfo };

/**
 * Single place to resolve, load and unlock the vaults configured for the active connection.
 * Usable from the background and the popup realm, the caller provides the client of its own realm.
 */
export default class SyncedVaultService {
    /** Running cached loads, to not reconstruct the same vault multiple times in parallel. */
    private static readonly pendingCachedLoads = new WeakMap<
        PassmanServerConnection,
        Map<string, Promise<Vault | void>>
    >();

    public static getDefaultVaultInfo(): Promise<DefaultVaultInfo | null> {
        return ExtensionSettingsService.getPartialExtensionSettings(ExtensionSettingsOptions.defaultVaultInfo);
    }

    /**
     * Vaults of the active connection for the given scope, default vault first.
     */
    public static async getVaultInfos(scope: VaultScope): Promise<DefaultVaultInfo[]> {
        const { defaultVault, additionalVaults } = await ServerConnectionDirectoryService.getActiveVaultConfiguration();
        return [
            ...(defaultVault ? [defaultVault] : []),
            ...(scope === "all" ? additionalVaults : []),
        ];
    }

    /**
     * Returns the stored vault info for a reference, or null if it does not point to a configured vault of the active connection.
     * References from the UI or content scripts have to be resolved with this method before they are used.
     */
    public static async getVaultInfoByRef(ref: VaultRef): Promise<DefaultVaultInfo | null> {
        const { connectionId, defaultVault, additionalVaults } =
            await ServerConnectionDirectoryService.getActiveVaultConfiguration();
        if (!connectionId || ref.connectionId !== connectionId) {
            return null;
        }
        return [defaultVault, ...additionalVaults].find((vault) => vault?.guid === ref.vaultGuid) ?? null;
    }

    /**
     * Load a vault from the active connection and unlock it with its stored password. Never rejects.
     */
    public static async loadVault(
        client: PassmanClient,
        vaultInfo: DefaultVaultInfo,
        options: LoadVaultOptions,
    ): Promise<LoadVaultResult> {
        try {
            const connection = client.activeConnection;
            const vault = options.cached
                ? await SyncedVaultService.getCachedVault(connection, vaultInfo.guid)
                : await connection.getFullVaultByGuid(vaultInfo.guid, false);

            if (!vault) {
                return { status: "not_found", vaultInfo };
            }
            if (!vault.testVaultKey(vaultInfo.password)) {
                return { status: "wrong_password", vaultInfo };
            }
            vault.vaultKey = vaultInfo.password;

            if (options.refreshIfEmpty && vault.credentials.length <= 1) {
                await vault.refresh(options.refreshIfEmpty === "cached");
            }
            return { status: "unlocked", vaultInfo, vault };
        } catch (exception) {
            logger.error(`[SyncedVaultService] failed to load vault ${vaultInfo.guid}`, exception);
            return { status: "failed", vaultInfo };
        }
    }

    /**
     * Load multiple vaults in parallel. The results keep the given order and are independent,
     * so a vault that cannot be loaded does not affect the others.
     */
    public static loadVaults(
        client: PassmanClient,
        vaultInfos: DefaultVaultInfo[],
        options: LoadVaultOptions,
    ): Promise<LoadVaultResult[]> {
        return Promise.all(vaultInfos.map((vaultInfo) => SyncedVaultService.loadVault(client, vaultInfo, options)));
    }

    private static getCachedVault(connection: PassmanServerConnection, guid: string): Promise<Vault | void> {
        let pendingLoads = SyncedVaultService.pendingCachedLoads.get(connection);
        if (!pendingLoads) {
            pendingLoads = new Map();
            SyncedVaultService.pendingCachedLoads.set(connection, pendingLoads);
        }

        const pendingLoad = pendingLoads.get(guid);
        if (pendingLoad) {
            return pendingLoad;
        }

        const load = connection
            .getFullVaultByGuid(guid, true)
            .finally(() => pendingLoads.delete(guid));
        pendingLoads.set(guid, load);
        return load;
    }
}
