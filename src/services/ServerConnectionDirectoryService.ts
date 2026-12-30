import ExtensionSettingsService, {
    DefaultVaultInfo,
    ExtensionSettings,
    ExtensionSettingsOptions,
} from "./ExtensionSettingsService";
import type {
    NextcloudServerInfoInterface
} from "@binsky/passman-client-ts/lib/Interfaces/NextcloudServer/NextcloudServerInfoInterface";
import { PassmanServerConnection } from "@binsky/passman-client-ts/lib/Model/PassmanServerConnection";

export interface ConnectionDirectory {
    connections: NextcloudServerInfoInterface[];
    activeConnectionId: string | null;
}

export interface ActiveVaultConfiguration {
    connectionId: string | null;
    defaultVault: DefaultVaultInfo | null;
    /** Additional synced vaults, without the default vault. */
    additionalVaults: DefaultVaultInfo[];
}

/**
 * Persisted Nextcloud connection directory (auth roster, active id, per-connection default and additional vaults)
 * and the singular auth/vault mirrors used by legacy callers.
 *
 * Does not own in-memory {@link PassmanClient} instances. See PassmanClientService for the long-lived client instances.
 */
export default class ServerConnectionDirectoryService {
    /**
     * Seed nextcloudServerConnections from singular nextcloudServerAuthInfo when missing.
     * Persists once when a migration is applied.
     * @returns The migrated extension settings (whether the given or retrieved from the extension settings)
     */
    public static ensureMigrated = async (settings?: ExtensionSettings): Promise<ExtensionSettings> => {
        const extensionSettings = settings ?? await ExtensionSettingsService.getExtensionSettings();
        const authInfo = extensionSettings[ExtensionSettingsOptions.nextcloudServerAuthInfo];
        const connections = extensionSettings[ExtensionSettingsOptions.nextcloudServerConnections];
        if (!authInfo || (connections && connections.length > 0)) {
            return extensionSettings;
        }

        const connectionId = PassmanServerConnection.buildConnectionId(authInfo);
        extensionSettings[ExtensionSettingsOptions.nextcloudServerConnections] = [authInfo];
        extensionSettings[ExtensionSettingsOptions.activeConnectionId] = connectionId;

        const vaultInfoByConnection = extensionSettings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {};
        const defaultVaultInfo = extensionSettings[ExtensionSettingsOptions.defaultVaultInfo];
        if (defaultVaultInfo) {
            vaultInfoByConnection[connectionId] = defaultVaultInfo;
        }
        extensionSettings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = vaultInfoByConnection;

        await ExtensionSettingsService.updateExtensionSettings(extensionSettings);
        return extensionSettings;
    };

    /**
     * Get the connection directory from the extension settings.
     * @returns The connection directory with the connections and the active connection id.
     */
    public static getDirectory = async (): Promise<ConnectionDirectory> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        return {
            connections: settings[ExtensionSettingsOptions.nextcloudServerConnections] ?? (
                settings[ExtensionSettingsOptions.nextcloudServerAuthInfo]
                    ? [settings[ExtensionSettingsOptions.nextcloudServerAuthInfo]]
                    : []
            ),
            activeConnectionId: settings[ExtensionSettingsOptions.activeConnectionId]
                ?? (settings[ExtensionSettingsOptions.nextcloudServerAuthInfo]
                    ? PassmanServerConnection.buildConnectionId(settings[ExtensionSettingsOptions.nextcloudServerAuthInfo])
                    : null)
        };
    };

    /**
     * Sync nextcloudServerAuthInfo and defaultVaultInfo mirrors from the active connection directory entry.
     * @param connectionId The id of the connection to sync the mirrors for.
     */
    public static syncActiveConnectionMirrors = async (connectionId: string): Promise<void> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const connections = settings[ExtensionSettingsOptions.nextcloudServerConnections] ?? [];
        const authInfo = connections.find(
            (c) => PassmanServerConnection.buildConnectionId(c) === connectionId
        );
        if (!authInfo) {
            throw new Error(`No connection with id ${connectionId} in the directory.`);
        }

        settings[ExtensionSettingsOptions.activeConnectionId] = connectionId;
        settings[ExtensionSettingsOptions.nextcloudServerAuthInfo] = authInfo;

        const vaultInfoByConnection = settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {};
        const vaultInfo = vaultInfoByConnection[connectionId];
        if (vaultInfo) {
            settings[ExtensionSettingsOptions.defaultVaultInfo] = vaultInfo;
        } else {
            delete (settings as Partial<ExtensionSettings>)[ExtensionSettingsOptions.defaultVaultInfo];
        }

        await ExtensionSettingsService.updateExtensionSettings(settings);
    };

    /**
     * Upsert a connection into the directory and optionally make it active (syncing mirrors).
     * @param serverData The server data to upsert. Will always be the active one if there is no active connection yet.
     * @param makeActive Whether to make the connection active.
     * @param replaceConnectionId When set (e.g. after http to https baseUrl upgrade), remove that old roster
     *   entry and migrate its default and additional vaults to the new connectionId before upserting.
     * @returns The id of the upserted connection.
     */
    public static upsertServerConnection = async (
        serverData: NextcloudServerInfoInterface,
        makeActive: boolean,
        replaceConnectionId?: string
    ): Promise<string> => {
        const connectionId = PassmanServerConnection.buildConnectionId(serverData);
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        let connections = [...(settings[ExtensionSettingsOptions.nextcloudServerConnections] ?? [])];
        const vaultInfoByConnection = { ...(settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {}) };

        if (replaceConnectionId && replaceConnectionId !== connectionId) {
            connections = connections.filter(
                (c) => PassmanServerConnection.buildConnectionId(c) !== replaceConnectionId
            );
            if (vaultInfoByConnection[replaceConnectionId]) {
                vaultInfoByConnection[connectionId] = vaultInfoByConnection[replaceConnectionId];
                delete vaultInfoByConnection[replaceConnectionId];
            }
            const additionalVaults = settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[replaceConnectionId];
            if (additionalVaults) {
                ServerConnectionDirectoryService.writeAdditionalVaults(settings, connectionId, additionalVaults);
                ServerConnectionDirectoryService.writeAdditionalVaults(settings, replaceConnectionId, []);
            }
            if (settings[ExtensionSettingsOptions.activeConnectionId] === replaceConnectionId) {
                settings[ExtensionSettingsOptions.activeConnectionId] = connectionId;
            }
        }

        const existingIndex = connections.findIndex(
            (c) => PassmanServerConnection.buildConnectionId(c) === connectionId
        );
        if (existingIndex >= 0) {
            connections[existingIndex] = serverData;
        } else {
            connections.push(serverData);
        }
        settings[ExtensionSettingsOptions.nextcloudServerConnections] = connections;
        settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = vaultInfoByConnection;

        if (makeActive || !settings[ExtensionSettingsOptions.activeConnectionId]) {
            settings[ExtensionSettingsOptions.activeConnectionId] = connectionId;
            settings[ExtensionSettingsOptions.nextcloudServerAuthInfo] = serverData;
            const vaultInfo = vaultInfoByConnection[connectionId];
            if (vaultInfo) {
                settings[ExtensionSettingsOptions.defaultVaultInfo] = vaultInfo;
            }
        }

        await ExtensionSettingsService.updateExtensionSettings(settings);
        return connectionId;
    };

    /**
     * Persist default vault for the active connection and update the singular mirror.
     * The new default vault is removed from the additional vaults. The previous default vault is not kept,
     * use {@link promoteAdditionalVaultForActiveConnection} to swap them.
     * @param vaultInfo The vault info to set as default.
     */
    public static setDefaultVaultForActiveConnection = async (vaultInfo: DefaultVaultInfo): Promise<void> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const activeConnectionId = settings[ExtensionSettingsOptions.activeConnectionId];
        if (!activeConnectionId) {
            const authInfo = settings[ExtensionSettingsOptions.nextcloudServerAuthInfo];
            if (!authInfo) {
                throw new Error('No active connection to attach default vault to.');
            }

            const connectionId = PassmanServerConnection.buildConnectionId(authInfo);
            settings[ExtensionSettingsOptions.activeConnectionId] = connectionId;

            const connections = settings[ExtensionSettingsOptions.nextcloudServerConnections] ?? [];
            if (connections.length === 0) {
                settings[ExtensionSettingsOptions.nextcloudServerConnections] = [authInfo];
            }

            const vaultInfoByConnection = settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {};
            vaultInfoByConnection[connectionId] = vaultInfo;
            ServerConnectionDirectoryService.excludeAdditionalVault(settings, connectionId, vaultInfo.guid);
            settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = vaultInfoByConnection;
            settings[ExtensionSettingsOptions.defaultVaultInfo] = vaultInfo;

            await ExtensionSettingsService.updateExtensionSettings(settings);
            return;
        }

        const vaultByConnection = settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {};
        vaultByConnection[activeConnectionId] = vaultInfo;
        ServerConnectionDirectoryService.excludeAdditionalVault(settings, activeConnectionId, vaultInfo.guid);
        settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = vaultByConnection;
        settings[ExtensionSettingsOptions.defaultVaultInfo] = vaultInfo;
        await ExtensionSettingsService.updateExtensionSettings(settings);
    };

    /**
     * Get the default and the additional vaults of the active connection.
     */
    public static getActiveVaultConfiguration = async (): Promise<ActiveVaultConfiguration> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const authInfo = settings[ExtensionSettingsOptions.nextcloudServerAuthInfo];
        const connectionId = settings[ExtensionSettingsOptions.activeConnectionId]
            ?? (authInfo ? PassmanServerConnection.buildConnectionId(authInfo) : null);
        // a legacy settings migration without a usable vault leaves an entry with an empty guid
        const storedDefaultVault = settings[ExtensionSettingsOptions.defaultVaultInfo];
        const defaultVault = storedDefaultVault?.guid ? storedDefaultVault : null;
        const additionalVaults = connectionId
            ? settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[connectionId] ?? []
            : [];
        return {
            connectionId,
            defaultVault,
            additionalVaults: additionalVaults.filter((vault) => vault.guid !== defaultVault?.guid)
        };
    };

    /**
     * Add an additional vault to the active connection, or update it if it is already configured.
     * The vault password should be verified before calling this.
     */
    public static upsertAdditionalVaultForActiveConnection = async (vaultInfo: DefaultVaultInfo): Promise<void> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const connectionId = settings[ExtensionSettingsOptions.activeConnectionId];
        if (!connectionId) {
            throw new Error('No active connection to attach an additional vault to.');
        }
        if (!settings[ExtensionSettingsOptions.defaultVaultInfo]?.guid) {
            throw new Error('A default vault is required before adding additional vaults.');
        }
        if (settings[ExtensionSettingsOptions.defaultVaultInfo].guid === vaultInfo.guid) {
            throw new Error('The default vault cannot be an additional vault.');
        }

        const additionalVaults = [...(settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[connectionId] ?? [])];
        const existingIndex = additionalVaults.findIndex((vault) => vault.guid === vaultInfo.guid);
        if (existingIndex >= 0) {
            additionalVaults[existingIndex] = vaultInfo;
        } else {
            additionalVaults.push(vaultInfo);
        }
        ServerConnectionDirectoryService.writeAdditionalVaults(settings, connectionId, additionalVaults);
        await ExtensionSettingsService.updateExtensionSettings(settings);
    };

    /**
     * Stop syncing an additional vault of the active connection. Does not touch the vault on the server.
     */
    public static removeAdditionalVaultForActiveConnection = async (vaultGuid: string): Promise<void> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const connectionId = settings[ExtensionSettingsOptions.activeConnectionId];
        if (!connectionId) {
            return;
        }
        ServerConnectionDirectoryService.excludeAdditionalVault(settings, connectionId, vaultGuid);
        await ExtensionSettingsService.updateExtensionSettings(settings);
    };

    /**
     * Make an additional vault the default vault of the active connection. The previous default vault becomes an additional one.
     */
    public static promoteAdditionalVaultForActiveConnection = async (vaultGuid: string): Promise<void> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const connectionId = settings[ExtensionSettingsOptions.activeConnectionId];
        const additionalVaults = connectionId
            ? settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[connectionId] ?? []
            : [];
        const nextDefaultVault = additionalVaults.find((vault) => vault.guid === vaultGuid);
        if (!connectionId || !nextDefaultVault) {
            throw new Error(`No additional vault with guid ${vaultGuid} for the active connection.`);
        }

        const previousDefaultVault = settings[ExtensionSettingsOptions.defaultVaultInfo];
        ServerConnectionDirectoryService.writeAdditionalVaults(
            settings,
            connectionId,
            additionalVaults.flatMap((vault) => {
                if (vault.guid !== vaultGuid) {
                    return [vault];
                }
                return previousDefaultVault ? [previousDefaultVault] : [];
            })
        );
        settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = {
            ...(settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {}),
            [connectionId]: nextDefaultVault
        };
        settings[ExtensionSettingsOptions.defaultVaultInfo] = nextDefaultVault;
        await ExtensionSettingsService.updateExtensionSettings(settings);
    };

    /**
     * Update the stored info (name, password) of an already configured vault, no matter if it is the default or an additional one.
     * The connection is explicit, since the active one can change during a long-running operation like the vault recovery.
     * @returns false if the vault is not configured (anymore) for that connection
     */
    public static updateConfiguredVault = async (connectionId: string, vaultInfo: DefaultVaultInfo): Promise<boolean> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const defaultVaults = settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {};
        const additionalVaults = settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[connectionId] ?? [];

        if (defaultVaults[connectionId]?.guid === vaultInfo.guid) {
            settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = { ...defaultVaults, [connectionId]: vaultInfo };
            if (settings[ExtensionSettingsOptions.activeConnectionId] === connectionId) {
                settings[ExtensionSettingsOptions.defaultVaultInfo] = vaultInfo;
            }
        } else if (additionalVaults.some((vault) => vault.guid === vaultInfo.guid)) {
            ServerConnectionDirectoryService.writeAdditionalVaults(
                settings,
                connectionId,
                additionalVaults.map((vault) => vault.guid === vaultInfo.guid ? vaultInfo : vault)
            );
        } else {
            return false;
        }

        await ExtensionSettingsService.updateExtensionSettings(settings);
        return true;
    };

    /** Replaces the additional vaults of a connection within the given settings, without persisting them. */
    private static writeAdditionalVaults = (
        settings: ExtensionSettings,
        connectionId: string,
        vaults: DefaultVaultInfo[]
    ): void => {
        const vaultsByConnection = { ...(settings[ExtensionSettingsOptions.additionalVaultInfosByConnection] ?? {}) };
        if (vaults.length > 0) {
            vaultsByConnection[connectionId] = vaults;
        } else {
            delete vaultsByConnection[connectionId];
        }
        settings[ExtensionSettingsOptions.additionalVaultInfosByConnection] = vaultsByConnection;
    };

    /** Drops a vault from the additional vaults of a connection within the given settings, without persisting them. */
    private static excludeAdditionalVault = (settings: ExtensionSettings, connectionId: string, vaultGuid: string): void => {
        const additionalVaults = settings[ExtensionSettingsOptions.additionalVaultInfosByConnection]?.[connectionId];
        if (additionalVaults) {
            ServerConnectionDirectoryService.writeAdditionalVaults(
                settings,
                connectionId,
                additionalVaults.filter((vault) => vault.guid !== vaultGuid)
            );
        }
    };

    /**
     * Remove a connection from the directory. Refuses to remove the last connection.
     * If the removed connection was active, another remaining connection becomes active.
     * @returns the new active connectionId
     */
    public static removeServerConnection = async (connectionId: string): Promise<string> => {
        const settings = await ServerConnectionDirectoryService.ensureMigrated();
        const connections = [...(settings[ExtensionSettingsOptions.nextcloudServerConnections] ?? [])];
        if (connections.length <= 1) {
            throw new Error('Cannot remove the last server connection.');
        }

        const filtered = connections.filter(
            (c) => PassmanServerConnection.buildConnectionId(c) !== connectionId
        );
        if (filtered.length === connections.length) {
            throw new Error(`No connection with id ${connectionId} in the directory.`);
        }

        settings[ExtensionSettingsOptions.nextcloudServerConnections] = filtered;

        const vaultInfoByConnection = { ...(settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] ?? {}) };
        delete vaultInfoByConnection[connectionId];
        ServerConnectionDirectoryService.writeAdditionalVaults(settings, connectionId, []);
        settings[ExtensionSettingsOptions.defaultVaultInfoByConnection] = vaultInfoByConnection;

        let activeConnectionId = settings[ExtensionSettingsOptions.activeConnectionId];
        if (activeConnectionId === connectionId) {
            const nextServerAuthInfo = filtered[0];
            if (!nextServerAuthInfo) {
                // Should never happen due to the previous connections.length check, but just in case.
                throw new Error('No connection left in the directory.');
            }

            activeConnectionId = PassmanServerConnection.buildConnectionId(nextServerAuthInfo);
            settings[ExtensionSettingsOptions.activeConnectionId] = activeConnectionId;
            settings[ExtensionSettingsOptions.nextcloudServerAuthInfo] = nextServerAuthInfo;
            const nextVaultInfo = vaultInfoByConnection[activeConnectionId];
            if (nextVaultInfo) {
                settings[ExtensionSettingsOptions.defaultVaultInfo] = nextVaultInfo;
            } else {
                delete (settings as Partial<ExtensionSettings>)[ExtensionSettingsOptions.defaultVaultInfo];
            }
        }

        await ExtensionSettingsService.updateExtensionSettings(settings);
        return activeConnectionId;
    };
}
