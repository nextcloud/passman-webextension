import PassmanClientService from "~/services/PassmanClientService";
import ServerConnectionDirectoryService from "~/services/ServerConnectionDirectoryService";
import SyncedVaultService from "~/services/SyncedVaultService";
import ExtensionSettingsService, { ExtensionSettingsOptions, type VaultScope } from "~/services/ExtensionSettingsService";
import { ExtensionBadgeService } from "~/services/backend/ExtensionBadgeService";
import ContentScriptService from "~/services/backend/ContentScriptService";
import { onMessage } from '../messaging';
import { i18n } from "~/lib/i18n";
import { logger } from "~/services/ConsoleLoggingService";

export type UpdateSyncedVaultsRequest =
    /** Add an additional vault, or update the stored password of an existing one. The password is verified before. */
    | { action: 'upsert', guid: string, password: string }
    /** Stop syncing an additional vault. */
    | { action: 'remove', guid: string }
    /** Make an additional vault the default vault, the previous default vault becomes an additional one. */
    | { action: 'promote', guid: string }
    | { action: 'setScope', scope: VaultScope };

export interface UpdateSyncedVaultsResponse {
    status: boolean;
    errorMessage: string | null;
}

/**
 * Verifies the password against a freshly fetched vault before it is stored.
 * @returns an error message, or null if the vault has been stored
 */
const upsertAdditionalVault = async (guid: string, password: string): Promise<string | null> => {
    const backendPassmanClient = await PassmanClientService.getBackendPassmanClient();
    const { connectionId } = await ServerConnectionDirectoryService.getActiveVaultConfiguration();
    if (!backendPassmanClient || !connectionId) {
        return i18n.getMessage('could_not_get_passman_client');
    }

    const loadResult = await SyncedVaultService.loadVault(
        backendPassmanClient,
        { connectionId, guid, name: '', password },
        { cached: false }
    );
    switch (loadResult.status) {
        case 'unlocked':
            await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection({
                guid,
                name: loadResult.vault.name,
                password
            });
            return null;
        case 'wrong_password':
            return i18n.getMessage('vault_decrypt_failed_with_password');
        default:
            return i18n.getMessage('could_not_get_selected_vault_by_guid');
    }
};

/**
 * Changes which vaults of the active connection are synced, and which of them are used by default.
 */
onMessage('updateSyncedVaults', async (message) => {
    const request = message.data;
    let errorMessage: string | null = null;

    try {
        switch (request.action) {
            case 'upsert':
                errorMessage = await upsertAdditionalVault(request.guid, request.password);
                break;
            case 'remove':
                await ServerConnectionDirectoryService.removeAdditionalVaultForActiveConnection(request.guid);
                break;
            case 'promote':
                await ServerConnectionDirectoryService.promoteAdditionalVaultForActiveConnection(request.guid);
                break;
            case 'setScope':
                await ExtensionSettingsService.updatePartialExtensionSettings(ExtensionSettingsOptions.vaultScope, request.scope);
                break;
        }
    } catch (exception) {
        logger.error('[updateSyncedVaults]', exception);
        errorMessage = i18n.getMessage('unknown_error');
    }

    if (errorMessage === null) {
        // the amount of matching credentials depends on the vaults in scope
        ExtensionBadgeService.updateAllTabsIcon();
        // and so do the credentials that are already loaded in open tabs
        void ContentScriptService.reloadCredentialsInAllTabs();
    }
    return { status: errorMessage === null, errorMessage };
});
