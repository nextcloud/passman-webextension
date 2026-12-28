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

/** Stored info of a configured vault, including the connection it belongs to. */
export type SyncedVaultInfo = DefaultVaultInfo & { connectionId: string };

/** Either all vaults of a scope, or a single vault. */
export type VaultSelection = VaultScope | VaultRef;

export type LoadVaultOptions = {
    /** Prefer the in-memory vault or the model store. False always fetches from the server. */
    cached: boolean;
    /**
     * Refresh a cached vault without custom credentials (it may only contain the internal test credential).
     * "cached" allows cached responses for that refresh, "network" does not. Omit to skip it.
     * See {@link SyncedVaultService.loadVaults} for the behavior with multiple vaults.
     */
    refreshIfEmpty?: "cached" | "network";
};

export type UnlockedVault = { status: "unlocked"; vaultInfo: SyncedVaultInfo; vault: Vault };

export type LoadVaultFailure = { status: "wrong_password" | "not_found" | "failed"; vaultInfo: SyncedVaultInfo };

export type LoadVaultResult = UnlockedVault | LoadVaultFailure;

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

    /** Minimum time between two background refreshes of the same empty vault. */
    private static readonly BACKGROUND_REFRESH_INTERVAL_MS = 60_000;

    /** Last refresh of each empty vault, "running" is null as soon as it is finished. */
    private static readonly emptyVaultRefreshes = new WeakMap<
        Vault,
        { startedAt: number; running: Promise<void> | null }
    >();

    public static async getDefaultVaultInfo(): Promise<SyncedVaultInfo | null> {
        return (await SyncedVaultService.getVaultInfos("default"))[0] ?? null;
    }

    /**
     * Vaults of the active connection for the given scope, default vault first.
     */
    public static async getVaultInfos(scope: VaultScope): Promise<SyncedVaultInfo[]> {
        const { connectionId, defaultVault, additionalVaults } =
            await ServerConnectionDirectoryService.getActiveVaultConfiguration();
        if (!connectionId) {
            return [];
        }
        return [
            ...(defaultVault ? [defaultVault] : []),
            ...(scope === "all" ? additionalVaults : []),
        ].map((vault) => ({ ...vault, connectionId }));
    }

    /**
     * Returns the stored vault info for a reference, or null if it does not point to a configured vault of the active connection.
     * References from the UI or content scripts have to be resolved with this method before they are used.
     */
    public static async getVaultInfoByRef(ref: VaultRef): Promise<SyncedVaultInfo | null> {
        const vaultInfos = await SyncedVaultService.getVaultInfos("all");
        return (
            vaultInfos.find((info) => info.connectionId === ref.connectionId && info.guid === ref.vaultGuid) ?? null
        );
    }

    /**
     * Vaults for the given selection. Without a selection, the vault scope of the extension settings is used.
     * Empty if no vault is configured, or if the selected vault is not a configured one.
     */
    public static async resolveVaultInfos(selection?: VaultSelection): Promise<SyncedVaultInfo[]> {
        if (typeof selection === "object") {
            const vaultInfo = await SyncedVaultService.getVaultInfoByRef(selection);
            return vaultInfo ? [vaultInfo] : [];
        }
        return SyncedVaultService.getVaultInfos(
            selection ??
                (await ExtensionSettingsService.getPartialExtensionSettings(
                    ExtensionSettingsOptions.vaultScope,
                    true,
                )) ??
                "all",
        );
    }

    /** The referenced vault, or the default vault without a reference. */
    public static getVaultInfoByRefOrDefault(ref?: VaultRef): Promise<SyncedVaultInfo | null> {
        return ref ? SyncedVaultService.getVaultInfoByRef(ref) : SyncedVaultService.getDefaultVaultInfo();
    }

    /**
     * Load a vault from the active connection and unlock it with its stored password. Never rejects.
     * Waits for the refresh of an empty vault, if requested.
     */
    public static async loadVault(
        client: PassmanClient,
        vaultInfo: SyncedVaultInfo,
        options: LoadVaultOptions,
    ): Promise<LoadVaultResult> {
        const [loadResult] = await SyncedVaultService.loadVaults(client, [vaultInfo], options);
        return loadResult;
    }

    /**
     * Load multiple vaults in parallel. The results keep the given order and are independent,
     * so a vault that cannot be loaded does not affect the others.
     *
     * Empty vaults are refreshed in the background if another vault has credentials, so that they never hold back
     * credentials that are already available. The refreshed credentials are part of the next load.
     * If there is nothing else to return, the refresh is awaited.
     */
    public static async loadVaults(
        client: PassmanClient,
        vaultInfos: SyncedVaultInfo[],
        options: LoadVaultOptions,
    ): Promise<LoadVaultResult[]> {
        const loadResults = await Promise.all(
            vaultInfos.map((vaultInfo) => SyncedVaultService.loadAndUnlockVault(client, vaultInfo, options.cached)),
        );

        // a vault that has just been fetched from the server does not need another refresh
        if (options.refreshIfEmpty && options.cached) {
            const allowCachedResponse = options.refreshIfEmpty === "cached";
            const vaults = loadResults.flatMap((result) => (result.status === "unlocked" ? [result.vault] : []));
            const emptyVaults = vaults.filter((vault) => vault.credentials.length <= 1);

            if (emptyVaults.length === vaults.length) {
                await Promise.all(
                    emptyVaults.map((vault) => SyncedVaultService.refreshEmptyVault(vault, allowCachedResponse)),
                );
            } else {
                for (const vault of emptyVaults) {
                    SyncedVaultService.refreshEmptyVaultInBackground(vault, allowCachedResponse);
                }
            }
        }
        return loadResults;
    }

    private static async loadAndUnlockVault(
        client: PassmanClient,
        vaultInfo: SyncedVaultInfo,
        cached: boolean,
    ): Promise<LoadVaultResult> {
        try {
            const connection = client.activeConnection;
            const vault = cached
                ? await SyncedVaultService.getCachedVault(connection, vaultInfo.guid)
                : await connection.getFullVaultByGuid(vaultInfo.guid, false);

            if (!vault) {
                return { status: "not_found", vaultInfo };
            }
            if (!vault.testVaultKey(vaultInfo.password)) {
                return { status: "wrong_password", vaultInfo };
            }
            vault.vaultKey = vaultInfo.password;
            return { status: "unlocked", vaultInfo, vault };
        } catch (exception) {
            logger.error(`[SyncedVaultService] failed to load vault ${vaultInfo.guid}`, exception);
            return { status: "failed", vaultInfo };
        }
    }

    /** Joins an already running refresh of the vault. Never rejects, a vault that cannot be refreshed stays usable. */
    private static refreshEmptyVault(vault: Vault, allowCachedResponse: boolean): Promise<void> {
        const running = SyncedVaultService.emptyVaultRefreshes.get(vault)?.running;
        if (running) {
            return running;
        }

        const state = { startedAt: Date.now(), running: null as Promise<void> | null };
        SyncedVaultService.emptyVaultRefreshes.set(vault, state);
        state.running = (async () => {
            try {
                await vault.refresh(allowCachedResponse);
            } catch (exception) {
                logger.error(`[SyncedVaultService] failed to refresh empty vault ${vault.guid}`, exception);
            } finally {
                state.running = null;
            }
        })();
        return state.running;
    }

    private static refreshEmptyVaultInBackground(vault: Vault, allowCachedResponse: boolean): void {
        const lastStartedAt = SyncedVaultService.emptyVaultRefreshes.get(vault)?.startedAt;
        if (
            lastStartedAt === undefined ||
            Date.now() - lastStartedAt >= SyncedVaultService.BACKGROUND_REFRESH_INTERVAL_MS
        ) {
            void SyncedVaultService.refreshEmptyVault(vault, allowCachedResponse);
        }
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
