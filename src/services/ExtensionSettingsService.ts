import CustomStorageService from "./CustomStorageService";
import type {
    NextcloudServerInfoInterface
} from "@binsky/passman-client-ts/lib/Interfaces/NextcloudServer/NextcloudServerInfoInterface";
import type { PasswordGeneratorConfigurationInterface } from "@binsky/passman-client-ts/lib/Interfaces/PasswordGeneratorService/PasswordGeneratorConfigurationInterface";
import { PasswordGeneratorService } from "@binsky/passman-client-ts/lib/Service/PasswordGeneratorService";
import { PageRulesStorageInterface } from "./PageRulesService";
import {
    DEFAULT_DOORHANGER_GRAVITY,
    DEFAULT_DOORHANGER_LAYOUT,
    type DoorhangerGravity,
    type DoorhangerLayout
} from "~/lib/doorhanger/doorhangerSettings";
import {
    DEFAULT_EXTENSION_LOG_LEVEL,
    type ExtensionLogLevel,
} from "~/lib/extensionLogLevel";
import type { OfflineCacheStorageBackend } from "~/services/OfflineCacheStorageService";
import { logger } from "~/services/ConsoleLoggingService";

export type DefaultVaultInfo = {
    guid: string,
    name: string,
    password: string
};

/**
 * Which synced vaults of the active connection are used by default (lists, picker, autofill).
 * Without any additional vault, both scopes are equivalent.
 */
export type VaultScope = 'default' | 'all';

/**
 * Do not change the order, once defined! Todo: needs migration for for string keys.
 */
export enum ExtensionSettingsOptions {
    nextcloudServerAuthInfo,
    defaultVaultInfo,
    offlineCacheEnabled,
    ignoreProtocol,
    ignoreSubdomain,
    ignorePath,
    ignorePort,
    autofillEnabled,
    passwordGeneratorConfiguration,
    enableEmailAsUsernameFallbackFilling,

    /**
     * Do not access this setting directly, use PageRulesService instead!
     */
    pageRules,

    /**
     * Use this as form detection default strategy since it should cover most cases by best performance ratio.
     */
    enableUserEventBasedFormDetection,
    enableFormDetectionOnUrlPopstateEvents,
    enableFormDetectionOnUrlChangesByInterval,
    enableFormDetectionByMutationObserver,

    /** Saved Nextcloud server connections (directory). */
    nextcloudServerConnections,
    /** connectionId of the active Nextcloud server connection. */
    activeConnectionId,
    /** Default vault info keyed by connectionId. */
    defaultVaultInfoByConnection,

    /** Doorhanger overlay layout: floating card or full-width top row. */
    doorhangerLayout,
    /** Doorhanger card corner / top-row content alignment. */
    doorhangerGravity,

    /** Minimum console log level for {@link ConsoleLoggingService}. */
    logLevel,

    /**
     * Offline model-store backend: native IndexedDB (persistent) or in-memory fake-indexeddb
     * (lost on service-worker restart; used when native IDB is blocked).
     */
    offlineCacheStorageBackend,

    /** Whether to enable the doorhanger overlay for collecting passwords. */
    enableDoorhanger,
    /** Whether to enable the password picker overlay for selecting passwords / filling forms. */
    enablePasswordPicker,

    /**
     * Additional synced vaults keyed by connectionId. Never contains the default vault of the connection.
     * Do not write this setting directly, use ServerConnectionDirectoryService instead!
     */
    additionalVaultInfosByConnection,
    /** Vaults used by default in lists, password picker and autofill. */
    vaultScope,
}

export interface ExtensionSettings {
    [ExtensionSettingsOptions.nextcloudServerAuthInfo]: NextcloudServerInfoInterface,
    [ExtensionSettingsOptions.defaultVaultInfo]: DefaultVaultInfo,
    [ExtensionSettingsOptions.offlineCacheEnabled]: boolean,
    [ExtensionSettingsOptions.ignoreProtocol]: boolean,
    [ExtensionSettingsOptions.ignoreSubdomain]: boolean,
    [ExtensionSettingsOptions.ignorePath]: boolean,
    [ExtensionSettingsOptions.ignorePort]: boolean,
    [ExtensionSettingsOptions.autofillEnabled]: boolean,
    [ExtensionSettingsOptions.enableEmailAsUsernameFallbackFilling]: boolean,
    [ExtensionSettingsOptions.passwordGeneratorConfiguration]: PasswordGeneratorConfigurationInterface,
    [ExtensionSettingsOptions.pageRules]: PageRulesStorageInterface,
    [ExtensionSettingsOptions.enableUserEventBasedFormDetection]: boolean,
    [ExtensionSettingsOptions.enableFormDetectionOnUrlPopstateEvents]: boolean,
    [ExtensionSettingsOptions.enableFormDetectionOnUrlChangesByInterval]: boolean,
    [ExtensionSettingsOptions.enableFormDetectionByMutationObserver]: boolean,
    [ExtensionSettingsOptions.nextcloudServerConnections]: NextcloudServerInfoInterface[],
    [ExtensionSettingsOptions.activeConnectionId]: string,
    [ExtensionSettingsOptions.defaultVaultInfoByConnection]: Record<string, DefaultVaultInfo>,
    [ExtensionSettingsOptions.doorhangerLayout]: DoorhangerLayout,
    [ExtensionSettingsOptions.doorhangerGravity]: DoorhangerGravity,
    [ExtensionSettingsOptions.logLevel]: ExtensionLogLevel,
    [ExtensionSettingsOptions.offlineCacheStorageBackend]: OfflineCacheStorageBackend,
    [ExtensionSettingsOptions.enableDoorhanger]: boolean,
    [ExtensionSettingsOptions.enablePasswordPicker]: boolean,
    [ExtensionSettingsOptions.additionalVaultInfosByConnection]: Record<string, DefaultVaultInfo[]>,
    [ExtensionSettingsOptions.vaultScope]: VaultScope,
}

/**
 * Encrypted extension settings storage.
 *
 * Partial previous functionality now in dedicated services:
 * Connection directory mutations: {@link ServerConnectionDirectoryService}.
 * In-memory PassmanClient lifecycle: {@link PassmanClientService}.
 */
export default class ExtensionSettingsService {
    private static readonly EXTENSION_SETTINGS_ACCESS_KEY: string = 'ExtensionSettings';

    public static updateExtensionSettings = async (extensionSettings: ExtensionSettings) => {
        return await CustomStorageService.getSecureStorage().then(async (myStorage) => {
            return await myStorage.set(ExtensionSettingsService.EXTENSION_SETTINGS_ACCESS_KEY, extensionSettings)
        })
    };

    /**
     * @param key
     * @param value
     * @throws DOMException
     */
    public static updatePartialExtensionSettings = async <K extends ExtensionSettingsOptions>(key: K, value: ExtensionSettings[K]) => {
        try {
            const extensionSettings = await ExtensionSettingsService.getExtensionSettings();
            extensionSettings[key] = value;
            return ExtensionSettingsService.updateExtensionSettings(extensionSettings);
        } catch (e) {
            CustomStorageService.closeSecureStorage();
            logger.error('Tried to access and update SecureStorage without a password set.');
            throw e;
        }
    };

    /**
     * @throws DOMException OperationError from SecureStorage.get(...) when trying to decrypt with an invalid key
     */
    public static getExtensionSettings = async () => {
        return await CustomStorageService.getSecureStorage().then(async (myStorage) => {
            return ((await myStorage.get(ExtensionSettingsService.EXTENSION_SETTINGS_ACCESS_KEY)) ?? {}) as ExtensionSettings;
        })
    };

    /**
     * Get the default value for an extension setting if provided, otherwise return null
     * @param key The key of the extension setting
     */
    protected static getDefaultForExtensionSetting = async <K extends ExtensionSettingsOptions>(key: K): Promise<ExtensionSettings[K] | null> => {
        let returnValue: ExtensionSettings[K] | null = null;
        switch (key) {
            case ExtensionSettingsOptions.ignoreProtocol:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.ignoreSubdomain:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.ignorePath:
                returnValue = true as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.ignorePort:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.autofillEnabled:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableEmailAsUsernameFallbackFilling:
                returnValue = true as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.passwordGeneratorConfiguration:
                returnValue = PasswordGeneratorService.getDefaultConfig() as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableUserEventBasedFormDetection:
                returnValue = true as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableFormDetectionOnUrlPopstateEvents:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableFormDetectionOnUrlChangesByInterval:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableFormDetectionByMutationObserver:
                returnValue = false as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.nextcloudServerConnections:
                returnValue = ([] as NextcloudServerInfoInterface[]) as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.defaultVaultInfoByConnection:
                returnValue = ({} as Record<string, DefaultVaultInfo>) as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.doorhangerLayout:
                returnValue = DEFAULT_DOORHANGER_LAYOUT as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.doorhangerGravity:
                returnValue = DEFAULT_DOORHANGER_GRAVITY as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.logLevel:
                returnValue = DEFAULT_EXTENSION_LOG_LEVEL as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.offlineCacheStorageBackend:
                returnValue = "indexeddb" as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enableDoorhanger:
                returnValue = true as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.enablePasswordPicker:
                returnValue = true as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.additionalVaultInfosByConnection:
                returnValue = ({} as Record<string, DefaultVaultInfo[]>) as ExtensionSettings[K];
                break;
            case ExtensionSettingsOptions.vaultScope:
                returnValue = "all" as ExtensionSettings[K];
                break;
            default:
                returnValue = null;
                break;
        }
        return returnValue;
    }

    public static getPartialExtensionSettings = async <K extends ExtensionSettingsOptions>(key: K, tryDefault: boolean = false): Promise<ExtensionSettings[K] | null> => {
        let extensionSettings = null;
        try {
            extensionSettings = await ExtensionSettingsService.getExtensionSettings();
        } catch (e) {
            // we may get a SecureStorage access without password, this is expected for some edge-cases
            // usually no need to log or to inform the user
        }
        return extensionSettings?.[key] ?? (tryDefault ? await ExtensionSettingsService.getDefaultForExtensionSetting(key) : null);
    };
}
